'use strict';
const DEF = { enabled: true, targetSec: 300 };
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
}

function save(patch) {
  Object.assign(cfg, patch);
  chrome.storage.local.set(cfg);
  render();
}

chrome.storage.local.get(DEF, (c) => { cfg = c; render(); });

$('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
$('targetSec').addEventListener('input', (e) => save({ targetSec: +e.target.value }));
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
      now: { res: res.res, codecs: res.codecs, bw: res.bw, ahead: +res.ahead.toFixed(1), serverTargetMs: res.serverTarget, goal: res.goal, readaheadConfigMs: res.readahead, playerPatched: res.playerPatched, policyRewrites: res.policyRewrites, quotaErrors: res.quotaErrors, quotaCapSec: res.quotaCapSec },
      columns: ['sec', 'videoTime', 'ahead', 'serverTarget', 'quotaErrors'],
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
  const goal = Math.min(applied.enabled ? s.goal : 15, left);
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

  const st = $('state');
  if (!applied.enabled) {
    st.className = 'state off';
    st.textContent = 'Off: YouTube default (15 s, grows slowly)';
  } else if (s.policyRewrites > 0) {
    st.className = 'state ok';
    let txt = `Active · target ${fmt(s.goal)}`;
    if (s.serverTarget) txt += ` · server allows ${fmt(s.serverTarget / 1000)}`;
    if (s.quotaCapSec) txt += ' · capped by browser limit';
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
