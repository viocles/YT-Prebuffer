// YT Prebuffer: runs in the page context (MAIN world) at document_start,
// i.e. before YouTube's own scripts.
//
// YouTube streams via "SABR". Four things keep the buffer small, all handled here:
//  1. a fixed byte budget in the player: forward buffer = 20 MB / bitrate
//     (~105 s at 720p, ~7 s at 4K), plus a max readahead of 120 s.
//     -> the player's policy class is wrapped and these fields are guarded.
//  2. the player's readahead window (dynamicReadaheadConfig: min 15 s, max 120 s).
//     -> raised in the player response before the player reads it (fallback for 1).
//  3. the server's target in every response (UMP part 35, NextRequestPolicy):
//     15 s, growing ~1 s per second of playback, capped at 120 s.
//     -> rewritten so the player keeps asking.
//  4. the server sends up to "reported player time + its target".
//     -> while below the goal, requests report "buffer end - 5 s" (position hint),
//        so the server keeps sending, also while paused.
// The browser's own MSE limit (150 MB video unless raised by a flag) is detected
// automatically from the first QuotaExceededError and remembered.
// All hooks read the settings live: changes apply without a reload.
(() => {
  'use strict';
  const MARK = Symbol.for('ytpb');
  if (window[MARK]) return;
  Object.defineProperty(window, MARK, { value: true });

  const MB = 1048576;
  const CFG_KEY = 'ytpb:cfg';
  const LIMIT_KEY = 'ytpb:limit'; // browser limit learned from a quota error, MB
  const AUTO_START_MB = 1024; // auto mode: assumed limit until the browser reports one

  // ---- Settings (live) ----
  // limitMB: 0 = auto, otherwise the browser's MSE video limit set by the user
  const cfg = { enabled: true, targetSec: 300, limitMB: 0 };
  let learnedMB = 0;
  let penalty = 1; // shrinks if quota errors continue despite the learned limit
  let budgetBytes = 0;

  const st = { policyRewrites: 0, serverTarget: 0, quotaErrors: 0, playerPatched: 0, timeShifts: 0, classPatched: '', budgetMB: 0, limitMB: 0, learnedMB: 0 };

  function effectiveLimitMB() {
    const manual = cfg.limitMB > 0 ? cfg.limitMB : Infinity;
    const learned = learnedMB > 0 ? learnedMB : Infinity;
    const lim = Math.min(manual, learned);
    return isFinite(lim) ? lim : AUTO_START_MB;
  }
  function updateBudget() {
    st.limitMB = effectiveLimitMB();
    st.learnedMB = learnedMB;
    // 75 %: VBR peaks, segment granularity, a little back buffer
    budgetBytes = Math.max(20 * MB, Math.floor(st.limitMB * 0.75 * penalty) * MB);
    st.budgetMB = Math.round(budgetBytes / MB);
  }
  function applyCfg(raw) {
    if (!raw || typeof raw !== 'object') return;
    if ('enabled' in raw) cfg.enabled = raw.enabled !== false;
    if ('targetSec' in raw) cfg.targetSec = Math.min(3600, Math.max(15, Math.round(+raw.targetSec) || 300));
    if ('limitMB' in raw) cfg.limitMB = +raw.limitMB > 0 ? Math.min(8192, Math.max(64, Math.round(+raw.limitMB))) : 0;
    updateBudget();
  }
  try { applyCfg(JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); } catch (_) {}
  try { learnedMB = Math.max(0, +localStorage.getItem(LIMIT_KEY) || 0); } catch (_) {}
  updateBudget();

  // bridge.js sends changes from the popup
  document.addEventListener('ytpb:cfg', (e) => { try { applyCfg(JSON.parse(e.detail)); } catch (_) {} });
  document.addEventListener('ytpb:redetect', () => {
    learnedMB = 0;
    penalty = 1;
    try { localStorage.removeItem(LIMIT_KEY); } catch (_) {}
    updateBudget();
  });

  function bufferInfo() {
    const p = document.getElementById('movie_player');
    const v = (p && p.querySelector('video')) || document.querySelector('video');
    if (!v) return null;
    const t = v.currentTime;
    let end = t;
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= t + 0.5 && v.buffered.end(i) > end) end = v.buffered.end(i);
    }
    return { p, v, t, ahead: end - t };
  }

  // ---- Diagnostics: one sample every 5 s, last 15 minutes ----
  // [wallclock s, video time s, buffered ahead s, server target s, quota errors, paused, position hints]
  const diag = [];
  const t0 = Date.now();
  setInterval(() => {
    const b = bufferInfo();
    if (!b || !b.v.currentSrc) return;
    diag.push([Math.round((Date.now() - t0) / 1000), Math.round(b.t), +b.ahead.toFixed(1), Math.round(st.serverTarget / 1000), st.quotaErrors, b.v.paused ? 1 : 0, st.timeShifts]);
    if (diag.length > 180) diag.shift();
  }, 5000);

  // average bitrate (bit/s) of the video format currently playing
  function videoBitrate(p, codecs) {
    try {
      const itag = +((/\((\d+)\)/.exec((codecs || '').split(' / ')[0]) || [])[1]);
      const f = itag && p.getPlayerResponse().streamingData.adaptiveFormats.find((x) => x.itag === itag);
      return f ? f.averageBitrate || f.bitrate || 0 : 0;
    } catch (_) { return 0; }
  }
  function readaheadConfig(p) {
    try {
      const d = p.getPlayerResponse().playerConfig.mediaCommonConfig.dynamicReadaheadConfig;
      return d ? [d.minReadAheadMediaTimeMs, d.maxReadAheadMediaTimeMs, d.readAheadGrowthRateMs] : null;
    } catch (_) { return null; }
  }

  // ---- Stats for the popup ----
  document.addEventListener('ytpb:req', (e) => {
    let out;
    try {
      const b = bufferInfo();
      let s = {};
      try { if (b && b.p && b.p.getStatsForNerds) s = b.p.getStatsForNerds() || {}; } catch (_) {}
      out = {
        ok: !!b,
        cfg,
        goal: cfg.targetSec,
        ahead: b ? b.ahead : 0,
        t: b ? b.t : 0,
        dur: b ? b.v.duration : 0,
        paused: b ? b.v.paused : true,
        ad: !!(b && b.p && b.p.classList && b.p.classList.contains('ad-showing')),
        live: !!(b && !isFinite(b.v.duration)),
        res: s.resolution || '',
        codecs: s.codecs || '',
        bw: s.bandwidth_kbps || '',
        vbitrate: b ? videoBitrate(b.p, s.codecs) : 0,
        ...st,
      };
      if (e.detail === 'diag') {
        out.readahead = b ? readaheadConfig(b.p) : null; // [min, max, growth] ms as the player sees it
        out.diag = diag;
      }
    } catch (err) { out = { ok: false, err: String(err) }; }
    document.dispatchEvent(new CustomEvent('ytpb:res', { detail: JSON.stringify(out) }));
  });

  // ---- Browser buffer limit (MSE quota): detect and remember ----
  // Each SourceBuffer remembers its kind and the size of each append (with the buffer
  // end after it). On a QuotaExceededError on the video buffer, the bytes still
  // buffered are the browser's limit. YouTube itself recovers from a quota error
  // (readahead drops to a few seconds until the next append succeeds).
  const sbMeta = new WeakMap();
  const MSP = window.MediaSource && MediaSource.prototype;
  if (MSP && MSP.addSourceBuffer) {
    const origAdd = MSP.addSourceBuffer;
    MSP.addSourceBuffer = function addSourceBuffer(type) {
      const sb = origAdd.apply(this, arguments);
      try { sbMeta.set(sb, { video: /^video\//i.test(String(type)), chunks: [] }); } catch (_) {}
      return sb;
    };
  }
  function onQuota(sb, m, n) {
    st.quotaErrors++;
    if (m && m.video) {
      let bytes = n;
      try {
        const b = sb.buffered;
        const start = b.length ? b.start(0) : 0;
        for (const c of m.chunks) if (c[0] > start) bytes += c[1];
      } catch (_) {}
      const mb = Math.max(64, Math.floor(bytes / MB));
      if (!learnedMB || mb < learnedMB) {
        learnedMB = mb;
        try { localStorage.setItem(LIMIT_KEY, String(mb)); } catch (_) {}
      } else {
        penalty = Math.max(0.3, penalty * 0.8); // still too much: back off further
      }
    }
    updateBudget();
  }
  const SBP = window.SourceBuffer && SourceBuffer.prototype;
  if (SBP && SBP.appendBuffer) {
    const origAppend = SBP.appendBuffer;
    SBP.appendBuffer = function appendBuffer(data) {
      const m = sbMeta.get(this);
      const n = (data && data.byteLength) || 0;
      try {
        const r = origAppend.apply(this, arguments);
        if (m) {
          const sb = this;
          sb.addEventListener('updateend', () => {
            try {
              const b = sb.buffered;
              m.chunks.push([b.length ? b.end(b.length - 1) : 0, n]);
              if (m.chunks.length > 6000) m.chunks.splice(0, 2000);
            } catch (_) {}
          }, { once: true });
        }
        return r;
      } catch (e) {
        if (e && e.name === 'QuotaExceededError') onQuota(this, m, n);
        throw e;
      }
    };
  }

  // ---- 1) Player policy: byte budget and readahead window ----
  // The player (base.js) defines a policy class whose constructor sets a 20 MB video
  // budget (20971520), an 8 MB audio budget (8388608), max readahead 120 s and min 15 s.
  // Names are minified and change with every player release, so the class is found by
  // those constants and the fields by their values. The wrapped class guards them, so
  // later writes by the player can't undo it and settings apply live.
  // base.js sets window._yt_player when it runs; its "load" event fires right after
  // execution, before any player is created.
  const BUDGET_DEFAULT = 20971520;
  function guardField(obj, key, get) {
    let v = obj[key];
    Object.defineProperty(obj, key, {
      configurable: true,
      enumerable: true,
      get: () => (cfg.enabled ? get(v) : v),
      set: (x) => { v = x; },
    });
  }
  function guardPolicy(obj) {
    const keys = Object.keys(obj);
    const only = (val) => { const k = keys.filter((x) => obj[x] === val); return k.length === 1 ? k[0] : null; };
    const budget = keys.filter((x) => obj[x] === BUDGET_DEFAULT);
    const maxRa = only(120);
    const minRa = only(15);
    for (const k of budget) guardField(obj, k, (v) => Math.max(v, budgetBytes));
    if (maxRa) guardField(obj, maxRa, () => cfg.targetSec);
    if (minRa) guardField(obj, minRa, () => cfg.targetSec);
  }
  function patchPlayerClass() {
    const g = window._yt_player;
    if (!g || typeof g !== 'object' || g[MARK]) return;
    for (const k of Object.keys(g)) {
      const C = g[k];
      if (typeof C !== 'function') continue;
      let s;
      try { s = Function.prototype.toString.call(C); } catch (_) { continue; }
      if (!s.startsWith('class') || !s.includes(String(BUDGET_DEFAULT)) || !s.includes('8388608') || !/=\s*120\s*[;,]/.test(s) || !/=\s*15\s*[;,]/.test(s)) continue;
      g[k] = class extends C {
        constructor(...a) {
          super(...a);
          guardPolicy(this);
        }
      };
      st.classPatched = k;
      break;
    }
    try { Object.defineProperty(g, MARK, { value: true }); } catch (_) {}
  }
  document.addEventListener('load', (e) => {
    const t = e.target;
    if (t && t.tagName === 'SCRIPT' && /\/player\/[^?#]*\/base\.js/.test(t.src || '')) patchPlayerClass();
  }, true);
  document.addEventListener('DOMContentLoaded', patchPlayerClass); // fallback: applies to the next video

  // ---- Protobuf / UMP ----
  const pbVarint = (v) => {
    const out = [];
    while (v > 0x7f) { out.push((v % 128) | 0x80); v = Math.floor(v / 128); }
    out.push(v);
    return out;
  };
  function pbParse(b) {
    const out = [];
    let o = 0;
    const rv = () => {
      let r = 0, m = 1, c;
      do { if (o >= b.length) throw 0; c = b[o++]; r += (c & 0x7f) * m; m *= 128; } while (c & 0x80);
      return r;
    };
    try {
      while (o < b.length) {
        const start = o;
        const key = rv();
        const f = Math.floor(key / 8), w = key & 7;
        let value = 0;
        if (w === 0) value = rv();
        else if (w === 2) { const len = rv(); o += len; }
        else if (w === 1) o += 8;
        else if (w === 5) o += 4;
        else return null;
        if (o > b.length) return null;
        out.push({ f, w, start, end: o, value });
      }
    } catch (_) { return null; }
    return out;
  }
  const concat = (parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const umpLen = (x) => (x < 0x80 ? 1 : x < 0xc0 ? 2 : x < 0xe0 ? 3 : x < 0xf0 ? 4 : 5);
  function umpRead(b, o) {
    const x = b[o];
    if (x < 0x80) return x;
    if (x < 0xc0) return (x & 0x3f) + 64 * b[o + 1];
    if (x < 0xe0) return (x & 0x1f) + 32 * (b[o + 1] + 256 * b[o + 2]);
    if (x < 0xf0) return (x & 0x0f) + 16 * (b[o + 1] + 256 * (b[o + 2] + 256 * b[o + 3]));
    return b[o + 1] + 256 * (b[o + 2] + 256 * (b[o + 3] + 256 * b[o + 4]));
  }
  function umpWrite(v) {
    if (v < 0x80) return [v];
    if (v < 0x4000) return [0x80 | (v & 0x3f), v >>> 6];
    if (v < 0x200000) return [0xc0 | (v & 0x1f), (v >>> 5) & 0xff, v >>> 13];
    if (v < 0x10000000) return [0xe0 | (v & 0x0f), (v >>> 4) & 0xff, (v >>> 12) & 0xff, v >>> 20];
    return [0xf0, v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
  }

  // ---- 3) NextRequestPolicy (UMP part 35): field 1/2 = target audio/video readahead (ms) ----
  const PART_NEXT_REQUEST_POLICY = 35;
  function patchPolicy(b) {
    const fields = pbParse(b);
    if (!fields) return b;
    const goalMs = cfg.targetSec * 1000;
    const parts = [];
    let changed = false;
    for (const x of fields) {
      if ((x.f === 1 || x.f === 2) && x.w === 0) {
        st.serverTarget = x.value;
        if (cfg.enabled && x.value < goalMs) {
          parts.push(new Uint8Array([...pbVarint(x.f * 8), ...pbVarint(goalMs)]));
          changed = true;
          continue;
        }
      }
      parts.push(b.subarray(x.start, x.end));
    }
    if (!changed) return b;
    st.policyRewrites++;
    return concat(parts);
  }

  // Streams the response through unchanged, only part 35 is collected and rewritten
  function umpRewriter() {
    let hdr = [];
    let pass = 0;
    let coll = null;
    return new TransformStream({
      transform(chunk, ctl) {
        let o = 0;
        const n = chunk.length;
        while (o < n) {
          if (pass > 0) {
            const k = Math.min(pass, n - o);
            ctl.enqueue(chunk.subarray(o, o + k));
            o += k;
            pass -= k;
            continue;
          }
          if (coll) {
            const k = Math.min(coll.buf.length - coll.fill, n - o);
            coll.buf.set(chunk.subarray(o, o + k), coll.fill);
            coll.fill += k;
            o += k;
            if (coll.fill === coll.buf.length) {
              let payload = coll.buf;
              try { payload = patchPolicy(coll.buf); } catch (_) {}
              ctl.enqueue(new Uint8Array([...coll.type, ...umpWrite(payload.length)]));
              ctl.enqueue(payload);
              coll = null;
            }
            continue;
          }
          hdr.push(chunk[o++]); // header: type + length, max 10 bytes
          const tl = umpLen(hdr[0]);
          if (hdr.length < tl + 1) continue;
          const sl = umpLen(hdr[tl]);
          if (hdr.length < tl + sl) continue;
          const type = umpRead(hdr, 0);
          const size = umpRead(hdr, tl);
          if (type === PART_NEXT_REQUEST_POLICY && size > 0 && size < 65536) {
            coll = { type: hdr.slice(0, tl), buf: new Uint8Array(size), fill: 0 };
          } else {
            ctl.enqueue(new Uint8Array(hdr));
            pass = size;
          }
          hdr = [];
        }
      },
      flush(ctl) {
        if (hdr.length) ctl.enqueue(new Uint8Array(hdr));
        if (coll) {
          ctl.enqueue(new Uint8Array([...coll.type, ...umpWrite(coll.buf.length)]));
          ctl.enqueue(coll.buf.subarray(0, coll.fill));
        }
      },
    });
  }

  function wrapUmp(res) {
    try {
      if (!res.ok || !res.body) return res;
      const h = new Headers(res.headers);
      h.delete('content-length');
      const out = new Response(res.body.pipeThrough(umpRewriter()), { status: res.status, statusText: res.statusText, headers: h });
      try { Object.defineProperty(out, 'url', { value: res.url }); } catch (_) {}
      return out;
    } catch (_) {
      return res;
    }
  }

  // ---- 2) Player config: the readahead window, in every player response ----
  // ytInitialPlayerResponse (first load), /youtubei/v1/player and
  // /youtubei/v1/get_watch (navigation inside YouTube), nested a few levels deep.
  function patchPlayerResponse(obj, depth = 0) {
    if (!cfg.enabled || !obj || typeof obj !== 'object' || depth > 6) return obj;
    try {
      const mcc = obj.playerConfig && obj.playerConfig.mediaCommonConfig;
      const d = mcc && mcc.dynamicReadaheadConfig;
      if (d) {
        const ms = cfg.targetSec * 1000;
        d.minReadAheadMediaTimeMs = Math.max(d.minReadAheadMediaTimeMs || 0, ms);
        d.maxReadAheadMediaTimeMs = Math.max(d.maxReadAheadMediaTimeMs || 0, ms);
        d.readAheadGrowthRateMs = Math.max(d.readAheadGrowthRateMs || 0, ms);
        st.playerPatched++;
        return obj;
      }
      for (const k in obj) {
        const v = obj[k];
        if (v && typeof v === 'object') patchPlayerResponse(v, depth + 1);
      }
    } catch (_) {}
    return obj;
  }

  let initialPR;
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      enumerable: true,
      get: () => initialPR,
      set: (v) => { initialPR = patchPlayerResponse(v); },
    });
  } catch (_) {}

  async function patchPlayerFetch(res) {
    try {
      if (!cfg.enabled || !res.ok) return res;
      const j = patchPlayerResponse(JSON.parse(await res.clone().text()));
      const out = new Response(JSON.stringify(j), { status: res.status, statusText: res.statusText, headers: res.headers });
      try { Object.defineProperty(out, 'url', { value: res.url }); } catch (_) {}
      return out;
    } catch (_) {
      return res;
    }
  }

  // ---- 4) Position hint: ClientAbrState.playerTimeMs (field 1.28 of the request) ----
  const LEAD_SEC = 5;
  function reportedTimeMs() {
    if (!cfg.enabled) return 0;
    const b = bufferInfo();
    if (!b || !isFinite(b.v.duration) || (b.p && b.p.classList && b.p.classList.contains('ad-showing'))) return 0;
    if (b.ahead >= cfg.targetSec - 2) return 0;
    const rep = b.t + b.ahead - LEAD_SEC;
    return rep > b.t + 1 ? Math.round(rep * 1000) : 0;
  }

  function patchAbrRequest(b, repMs) {
    const top = pbParse(b);
    const abr = top && top.find((x) => x.f === 1 && x.w === 2);
    if (!abr) return null;
    let o = abr.start; // skip key and length varints to the message payload
    while (b[o] & 0x80) o++;
    o++;
    while (b[o] & 0x80) o++;
    o++;
    const payload = b.subarray(o, abr.end);
    const fields = pbParse(payload);
    if (!fields) return null;
    const pt = fields.find((x) => x.f === 28 && x.w === 0);
    if (pt && pt.value >= repMs) return null;
    const ptBytes = new Uint8Array([...pbVarint(28 * 8), ...pbVarint(repMs)]);
    const parts = pt ? [payload.subarray(0, pt.start), ptBytes, payload.subarray(pt.end)] : [payload, ptBytes];
    const newLen = parts.reduce((n, p) => n + p.length, 0);
    return concat([b.subarray(0, abr.start), new Uint8Array([...pbVarint(1 * 8 + 2), ...pbVarint(newLen)]), ...parts, b.subarray(abr.end)]);
  }

  async function sabrFetch(input, init) {
    const rep = reportedTimeMs();
    if (rep) {
      try {
        if (input instanceof Request && !(init && init.body)) {
          const nb = patchAbrRequest(new Uint8Array(await input.clone().arrayBuffer()), rep);
          if (nb) { input = new Request(input, { body: nb }); st.timeShifts++; }
        } else if (init && (init.body instanceof Uint8Array || init.body instanceof ArrayBuffer)) {
          const nb = patchAbrRequest(new Uint8Array(init.body), rep);
          if (nb) { init = { ...init, body: nb }; st.timeShifts++; }
        }
      } catch (_) {}
    }
    return wrapUmp(await nativeFetch.call(window, input, init));
  }

  // ---- fetch hook ----
  const PLAYER_RE = /\/youtubei\/v1\/(?:player|get_watch)(?:\?|$)/;
  const nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function fetch(input, init) {
      try {
        const isReq = input instanceof Request;
        const url = typeof input === 'string' ? input : isReq ? input.url : String((input && input.href) || input);
        if (url.includes('/videoplayback')) {
          const method = String((init && init.method) || (isReq ? input.method : 'GET')).toUpperCase();
          if (method === 'POST') return sabrFetch(input, init);
        } else if (PLAYER_RE.test(url)) {
          return nativeFetch.apply(this, arguments).then(patchPlayerFetch);
        }
      } catch (_) {}
      return nativeFetch.apply(this, arguments);
    };
  }
})();
