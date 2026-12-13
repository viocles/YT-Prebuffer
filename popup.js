'use strict';
const DEF = { enabled: true, targetSec: 300, limitMB: 0 }; // limitMB 0 = auto
const MB = 1048576;
const $ = (id) => document.getElementById(id);
let cfg = { ...DEF };
let tabId = null;

const fmt = (s) => {
  if (!isFinite(s)) return '∞';
  s = Math.max(0, Math.round(s));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
};

function render() {
  $('enabled').checked = cfg.enabled;
  $('targetSec').value = cfg.targetSec;
  $('targetOut').textContent = fmt(cfg.targetSec);
  $('limitMB').value = String(cfg.limitMB);
  if ($('limitMB').value !== String(cfg.limitMB)) $('limitMB').value = '0';
}

function save(patch) {
  Object.assign(cfg, patch);
  chrome.storage.local.set(cfg);
  render();
}

chrome.storage.local.get(DEF, (c) => { cfg = c; render(); });

$('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
$('targetSec').addEventListener('input', (e) => save({ targetSec: +e.target.value }));
$('limitMB').addEventListener('change', (e) => save({ limitMB: +e.target.value }));
$('redetect').addEventListener('click', () => {
  if (tabId != null) chrome.tabs.sendMessage(tabId, { type: 'ytpb:redetect' }, { frameId: 0 }, () => void chrome.runtime.lastError);
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('flags').textContent);
    $('copy').textContent = 'Copied';
    setTimeout(() => ($('copy').textContent = 'Copy'), 1500);
  } catch (_) {}
});

$('diag').addEventListener('click', () => {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, { type: 'ytpb:diag' }, { frameId: 0 }, async (res) => {
    const btn = $('diag');
    if (chrome.runtime.lastError || !res) { btn.textContent = 'No YouTube tab'; setTimeout(() => (btn.textContent = 'Copy diagnostics'), 1500); return; }
    const ua = navigator.userAgentData;
    const out = {
      extension: chrome.runtime.getManifest().version,
      browser: ua ? ua.brands.map((b) => `${b.brand} ${b.version}`).join(', ') : navigator.userAgent,
      cfg: res.cfg,
      now: {
        res: res.res, codecs: res.codecs, bw: res.bw, videoBitrate: res.vbitrate, ahead: +res.ahead.toFixed(1),
        limitMB: res.limitMB, learnedMB: res.learnedMB, budgetMB: res.budgetMB, playerClass: res.classPatched,
        readaheadConfigMs: res.readahead, serverTargetMs: res.serverTarget, playerPatched: res.playerPatched,
        policyRewrites: res.policyRewrites, timeShifts: res.timeShifts, quotaErrors: res.quotaErrors,
      },
      columns: ['sec', 'videoTime', 'ahead', 'serverTarget', 'quotaErrors', 'paused', 'positionHints'],
      samples: res.diag,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(out));
      btn.textContent = `Copied (${(res.diag || []).length} samples)`;
    } catch (_) { btn.textContent = 'Copy failed'; }
    setTimeout(() => (btn.textContent = 'Copy diagnostics'), 2000);
  });
});

function codecName(c) {
  const v = (c || '').split(' / ')[0];
  if (v.startsWith('av01')) return 'AV1';
  if (v.startsWith('vp09') || v.startsWith('vp9')) return 'VP9';
  if (v.startsWith('avc1')) return 'H.264';
  return v.split('.')[0].toUpperCase();
}

function showNone(text) {
  $('ahead').textContent = '–';
  $('barFill').style.width = '0';
  $('meta').textContent = text;
  $('state').textContent = '';
  $('state').className = 'state';
  $('quota').hidden = true;
  $('estimate').textContent = '';
  $('detected').hidden = true;
}

function show(s) {
  if (!s.ok) return showNone('No video on this page');
  const on = s.cfg && s.cfg.enabled;
  // how far ahead fits: memory budget / video bitrate, capped by the target
  const fits = s.vbitrate ? (s.budgetMB * MB * 8) / s.vbitrate : Infinity;
  const reach = Math.min(s.goal, fits);
  const left = s.dur && isFinite(s.dur) ? s.dur - s.t : Infinity;
  const goal = Math.min(on ? reach : 20, left);

  $('ahead').textContent = fmt(s.ahead);
  $('barFill').style.width = `${Math.min(100, (s.ahead / Math.max(goal, 1)) * 100)}%`;
  $('barFill').parentElement.classList.toggle('low', s.ahead < 5 && !s.paused && left > 5);

  const m = /x(\d+)@(\d+)/.exec(s.res || '');
  const mbit = parseInt(s.bw, 10);
  const parts = [];
  if (m) parts.push(`${m[1]}p${m[2]}`);
  if (s.codecs) parts.push(codecName(s.codecs));
  if (s.vbitrate) parts.push(`${(s.vbitrate / 1e6).toFixed(1)} Mbit/s`);
  if (mbit) parts.push(`line ${(mbit / 1000).toFixed(0)} Mbit/s`);
  $('meta').textContent = s.ad ? 'Ad playing' : s.live ? 'Live stream (no prebuffering possible)' : parts.join(' · ') || '…';

  const st = $('state');
  if (!on) {
    st.className = 'state off';
    st.textContent = 'Off: YouTube default (~20 s)';
  } else if (s.live) {
    st.className = 'state off';
    st.textContent = 'Live stream: nothing to buffer ahead';
  } else if (!s.classPatched) {
    st.className = 'state bad';
    st.textContent = 'Player not patched yet: reload the tab once';
  } else {
    st.className = 'state ok';
    st.textContent = `Active · up to ${fmt(reach)} at this quality`;
  }

  const limitText = cfg.limitMB > 0 ? `${s.limitMB} MB` : s.learnedMB ? `${s.limitMB} MB (detected)` : `${s.limitMB} MB (assumed until detected)`;
  $('limitOut').textContent = `${s.budgetMB} MB used`;
  $('estimate').textContent = `Browser limit ${limitText}. ${s.vbitrate ? `${s.budgetMB} MB ≈ ${fmt(fits)} at this quality.` : ''}`;
  $('detected').hidden = !(s.learnedMB > 0);
  $('detectedText').textContent = s.learnedMB ? `Detected ${s.learnedMB} MB. Added the flag since?` : '';
  $('quota').hidden = !(s.quotaErrors > 0 && s.learnedMB > 0 && s.learnedMB < 400);
}

async function poll() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return showNone('No tab');
  tabId = tab.id;
  chrome.tabs.sendMessage(tab.id, { type: 'ytpb:stats' }, { frameId: 0 }, (res) => {
    if (chrome.runtime.lastError || !res) return showNone('No YouTube video here. Just installed or updated? Reload the tab once.');
    show(res);
  });
}
poll();
setInterval(poll, 1000);
