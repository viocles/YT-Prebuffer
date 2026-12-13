// YT Prebuffer: bridge between the extension (popup/storage) and the page.
// - mirrors the settings into YouTube's localStorage, so main.js can read them
//   synchronously on the next page load, before YouTube's own scripts run
// - forwards changes to main.js right away (no reload needed)
// - relays stats and commands between the popup and main.js
(() => {
  'use strict';
  const KEY = 'ytpb:cfg';
  const DEF = { enabled: true, targetSec: 300, limitMB: 0 }; // limitMB 0 = auto

  const push = (c) => {
    const v = JSON.stringify({ enabled: c.enabled, targetSec: c.targetSec, limitMB: c.limitMB });
    try { localStorage.setItem(KEY, v); } catch (_) {}
    document.dispatchEvent(new CustomEvent('ytpb:cfg', { detail: v }));
  };
  const load = () => chrome.storage.local.get(DEF, push);
  load();
  chrome.storage.onChanged.addListener((_, area) => { if (area === 'local') load(); });

  if (window !== top) return; // stats only from the top frame

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'ytpb:redetect') {
      document.dispatchEvent(new CustomEvent('ytpb:redetect'));
      sendResponse(true);
      return;
    }
    if (msg.type !== 'ytpb:stats' && msg.type !== 'ytpb:diag') return;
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
