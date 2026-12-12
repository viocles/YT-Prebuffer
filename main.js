// YT Prebuffer: runs in the page context (MAIN world) at document_start,
// i.e. before YouTube's own scripts.
//
// YouTube streams via "SABR": every server response carries a NextRequestPolicy
// (UMP part 35) with the target readahead (starts at 15 s). The player waits until
// its buffer drops below that before it fetches more. This extension rewrites the
// target to your value, so the player keeps downloading as long as the server sends.
(() => {
  'use strict';
  const MARK = Symbol.for('ytpb');
  if (window[MARK]) return;
  Object.defineProperty(window, MARK, { value: true });

  const KEY = 'ytpb:cfg';
  const DEF = { enabled: true, targetSec: 300 };
  const cfg = { ...DEF };
  try { Object.assign(cfg, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (_) {}
  cfg.enabled = cfg.enabled !== false;
  cfg.targetSec = Math.min(3600, Math.max(15, Math.round(+cfg.targetSec) || DEF.targetSec));

  const st = { policyRewrites: 0, serverTarget: 0, quotaErrors: 0, quotaCapSec: 0 };
  const goalSec = () => (st.quotaCapSec ? Math.min(cfg.targetSec, st.quotaCapSec) : cfg.targetSec);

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

  // ---- Stats for the popup (also when disabled) ----
  document.addEventListener('ytpb:req', () => {
    let out;
    try {
      const b = bufferInfo();
      let s = {};
      try { if (b && b.p && b.p.getStatsForNerds) s = b.p.getStatsForNerds() || {}; } catch (_) {}
      out = {
        ok: !!b,
        cfg,
        goal: goalSec(),
        ahead: b ? b.ahead : 0,
        t: b ? b.t : 0,
        dur: b ? b.v.duration : 0,
        paused: b ? b.v.paused : true,
        ad: !!(b && b.p && b.p.classList && b.p.classList.contains('ad-showing')),
        live: !!(b && !isFinite(b.v.duration)),
        res: s.resolution || '',
        codecs: s.codecs || '',
        bw: s.bandwidth_kbps || '',
        ...st,
      };
    } catch (e) { out = { ok: false, err: String(e) }; }
    document.dispatchEvent(new CustomEvent('ytpb:res', { detail: JSON.stringify(out) }));
  });

  // ---- Detect and respect the browser buffer limit (MSE quota) ----
  const SBP = window.SourceBuffer && SourceBuffer.prototype;
  if (SBP && SBP.appendBuffer) {
    const origAppend = SBP.appendBuffer;
    SBP.appendBuffer = function appendBuffer() {
      try {
        return origAppend.apply(this, arguments);
      } catch (e) {
        if (e && e.name === 'QuotaExceededError') {
          st.quotaErrors++;
          const b = bufferInfo();
          if (b) {
            const cap = Math.max(15, Math.floor(b.ahead) - 10);
            st.quotaCapSec = st.quotaCapSec ? Math.min(st.quotaCapSec, cap) : cap;
          }
        }
        throw e;
      }
    };
  }

  if (!cfg.enabled) return;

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

  // NextRequestPolicy: field 1/2 = target audio/video readahead (ms), copy the rest as is
  const PART_NEXT_REQUEST_POLICY = 35;
  function patchPolicy(b) {
    const fields = pbParse(b);
    if (!fields) return b;
    const goalMs = goalSec() * 1000;
    const parts = [];
    let changed = false;
    for (const x of fields) {
      if ((x.f === 1 || x.f === 2) && x.w === 0) {
        if (x.value > st.serverTarget) st.serverTarget = x.value;
        if (x.value < goalMs) {
          parts.push([...pbVarint(x.f * 8), ...pbVarint(goalMs)]);
          changed = true;
          continue;
        }
      }
      parts.push(b.subarray(x.start, x.end));
    }
    if (!changed) return b;
    st.policyRewrites++;
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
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

  // ---- fetch hook: only SABR POSTs to /videoplayback ----
  const nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function fetch(input, init) {
      const p = nativeFetch.apply(this, arguments);
      try {
        const isReq = input instanceof Request;
        const url = typeof input === 'string' ? input : isReq ? input.url : String((input && input.href) || input);
        if (!url.includes('/videoplayback')) return p;
        const method = String((init && init.method) || (isReq ? input.method : 'GET')).toUpperCase();
        if (method !== 'POST') return p;
        return p.then(wrapUmp);
      } catch (_) {
        return p;
      }
    };
  }
})();
