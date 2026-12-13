// YT Prebuffer: bridge between the extension (popup/storage) and the page.
// Mirrors the settings into YouTube's localStorage so main.js can read them
// synchronously on the next page load, before YouTube's own scripts run.
(() => {
  'use strict';
  const KEY = 'ytpb:cfg';
  const DEF = { enabled: true, targetSec: 300, limitMB: 150 };

  const write = (c) => {
    try { localStorage.setItem(KEY, JSON.stringify({ enabled: c.enabled, targetSec: c.targetSec, limitMB: c.limitMB })); } catch (_) {}
  };
  const load = () => chrome.storage.local.get(DEF, write);
  load();
  chrome.storage.onChanged.addListener((_, area) => { if (area === 'local') load(); });

  if (window !== top) return; // stats only from the top frame

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || (msg.type !== 'ytpb:stats' && msg.type !== 'ytpb:diag')) return;
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      document.removeEventListener('ytpb:res', onRes);
      sendResponse(val);
    };
    const onRes = (e) => {
      try { finish(JSON.parse(e.detail)); } catch (_) { finish(null); }
    };
    document.addEventListener('ytpb:res', onRes);
    document.dispatchEvent(new CustomEvent('ytpb:req', { detail: msg.type === 'ytpb:diag' ? 'diag' : '' }));
    setTimeout(() => finish(null), 400);
    return true;
  });
})();
