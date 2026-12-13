'use strict';
const DEF = { enabled: true, targetSec: 300, limitMB: 150 };
const KEYS = Object.keys(DEF);
const $ = (id) => document.getElementById(id);
let cfg = { ...DEF };
let tabId = null;

const fmt = (s) => {
  s = Math.max(0, Math.round(s));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`;
};

function render() {
  $('enabled').checked = cfg.enabled;
  $('targetSec').value = cfg.targetSec;
  $('targetOut').textContent = fmt(cfg.targetSec);
  $('limitMB').value = String(cfg.limitMB);
  $('limitOut').textContent = `${Math.floor(cfg.limitMB * 0.75)} MB for video`;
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
$('reload').addEventListener('click', () => { if (tabId != null) chrome.tabs.reload(tabId); });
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
      now: { res: res.res, codecs: res.codecs, bw: res.bw, ahead: +res.ahead.toFixed(1), serverTargetMs: res.serverTarget, goal: res.goal, readaheadConfigMs: res.readahead, budgetMB: res.budgetMB, playerClass: res.classPatched, videoBitrate: res.vbitrate, playerPatched: res.playerPatched, policyRewrites: res.policyRewrites, timeShifts: res.timeShifts, quotaErrors: res.quotaErrors, quotaCapSec: res.quotaCapSec },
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
  $('reloadNote').hidden = true;
  $('quota').hidden = true;
}

function show(s) {
  if (!s.ok) return showNone('No video on this page');
  const applied = s.cfg || {};
  const left = s.dur && isFinite(s.dur) ? s.dur - s.t : Infinity;
  const fitsBar = s.vbitrate ? (s.budgetMB * 1048576 * 8) / s.vbitrate : Infinity;
  const goal = Math.min(applied.enabled ? Math.min(s.goal, fitsBar) : 20, left);
  $('ahead').textContent = fmt(s.ahead);
  $('barFill').style.width = `${Math.min(100, (s.ahead / Math.max(goal, 1)) * 100)}%`;
  $('barFill').parentElement.classList.toggle('low', s.ahead < 5 && !s.paused && left > 5);

  const m = /x(\d+)@(\d+)/.exec(s.res || '');
  const mbit = parseInt(s.bw, 10);
  const parts = [];
  if (m) parts.push(`${m[1]}p${m[2]}`);
  if (s.codecs) parts.push(codecName(s.codecs));
  if (mbit) parts.push(`connection ${(mbit / 1000).toFixed(0)} Mbit/s`);
  $('meta').textContent = s.ad ? 'Ad playing' : s.live ? 'Live stream (no prebuffering possible)' : parts.join(' · ') || '…';

  // what fits: memory budget / video bitrate, capped by the target
  const fits = s.vbitrate ? (s.budgetMB * 1048576 * 8) / s.vbitrate : Infinity;
  const reach = Math.min(s.goal, fits);
  $('estimate').textContent = s.vbitrate
    ? `${s.budgetMB} MB for video ≈ ${fmt(fits)} at ${(s.vbitrate / 1e6).toFixed(1)} Mbit/s. Larger buffer: raise the browser limit (needs the flag below).`
    : `${s.budgetMB || Math.floor(cfg.limitMB * 0.75)} MB of the browser limit are used for video.`;

  const st = $('state');
  if (!applied.enabled) {
    st.className = 'state off';
    st.textContent = 'Off: YouTube default (~20 s)';
  } else if (s.policyRewrites > 0 || s.timeShifts > 0) {
    st.className = 'state ok';
    let txt = `Active · up to ${fmt(reach)} at this quality`;
    if (!s.classPatched) txt += ' · player budget not patched (reload)';
    if (s.quotaCapSec) txt += ' · backed off (browser limit)';
    st.textContent = txt;
  } else {
    st.className = 'state bad';
    st.textContent = 'Waiting for first server response (reload if this persists)';
  }

  $('reloadNote').hidden = !KEYS.some((k) => applied[k] !== cfg[k]);
  $('quota').hidden = !(s.quotaErrors > 0);
}

async function poll() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return showNone('No tab');
  tabId = tab.id;
  chrome.tabs.sendMessage(tab.id, { type: 'ytpb:stats' }, { frameId: 0 }, (res) => {
    if (chrome.runtime.lastError || !res) return showNone('No YouTube video in the active tab');
    show(res);
  });
}
poll();
setInterval(poll, 1000);
