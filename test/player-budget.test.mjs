// Offline test for the player policy hook, live settings and limit detection in main.js.
// usage: node test/player-budget.test.mjs main.js
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(process.argv[2] || 'main.js', 'utf8');
const MB = 1048576;
let fails = 0;
const check = (name, cond) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fails++; };

// fake MSE with a byte limit per SourceBuffer
function fakeMse(limitBytes) {
  class SourceBuffer {
    constructor() { this.total = 0; this.end = 0; this.l = {}; const self = this; this.buffered = { get length() { return 1; }, start: () => 0, end: () => self.end }; }
    addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
    appendBuffer(d) {
      if (this.total + d.byteLength > limitBytes) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
      this.total += d.byteLength; this.end += 1;
      const fs = this.l.updateend || []; this.l.updateend = []; for (const f of fs) f();
    }
  }
  class MediaSource { addSourceBuffer() { return new SourceBuffer(); } }
  return { SourceBuffer, MediaSource };
}

function run(stored, playerSrc, mse) {
  const listeners = {};
  const store = { 'ytpb:cfg': JSON.stringify(stored) };
  const ctx = {
    console, Response, Headers, Request, isFinite, TransformStream, ReadableStream, Uint8Array, Symbol, Math, JSON, Object, String, Promise, Map, Array, Date, Function, WeakMap, Error,
    setInterval: () => 0,
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    document: {
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      dispatchEvent(e) { for (const fn of listeners[e.type] || []) fn(e); },
      getElementById() { return null; }, querySelector() { return null; },
    },
    CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
    ...(mse || {}),
  };
  ctx.window = ctx;
  ctx.fetch = async () => new Response('');
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  if (playerSrc) {
    vm.runInContext(playerSrc, ctx);
    for (const fn of listeners.load || []) fn({ target: { tagName: 'SCRIPT', src: 'https://www.youtube.com/s/player/b6fad11a/player_es6.vflset/de_DE/base.js' } });
  }
  const send = (type, detail) => ctx.document.dispatchEvent(new ctx.CustomEvent(type, { detail }));
  const stats = () => { let r; const h = (e) => (r = JSON.parse(e.detail)); (listeners['ytpb:res'] = listeners['ytpb:res'] || []).push(h); send('ytpb:req', ''); listeners['ytpb:res'].pop(); return r; };
  return { ctx, store, send, stats };
}

// plain build (property names)
const plain = `var _yt_player = {}; (function (g) {
  g.Other = class { constructor() { this.x = 20971520; this.y = 120; } };
  g.y2a = class { constructor(a) { this.va = a; this.ra = 20971520; this.Ya = 8388608; this.la = 120; this.jw = 2; this.rb = 15; this.im = 1; } check() { return 'proto ok'; } };
})(_yt_player);`;
{
  const { ctx, send } = run({ enabled: true, targetSec: 300, limitMB: 1024 }, plain);
  const g = ctx._yt_player;
  const p = new g.y2a('va');
  check('budget raised to 75 % of 1024 MB', p.ra === 768 * MB);
  p.ra = 8388608; // what the player does on some platforms after construction
  check('later lower write cannot go below the budget', p.ra === 768 * MB);
  check('max/min readahead follow the target', p.la === 300 && p.rb === 300);
  check('audio budget and other fields untouched', p.Ya === 8388608 && p.va === 'va' && p.jw === 2);
  check('methods still work', p.check() === 'proto ok');
  check('unrelated class untouched', new g.Other().x === 20971520 && new g.Other().y === 120);
  // live changes, no reload
  send('ytpb:cfg', JSON.stringify({ enabled: true, targetSec: 600, limitMB: 2048 }));
  check('live: target change applies to the running player', p.la === 600 && p.rb === 600);
  check('live: limit change applies to the running player', p.ra === 1536 * MB);
  send('ytpb:cfg', JSON.stringify({ enabled: false, targetSec: 600, limitMB: 2048 }));
  check('live: disabled -> player sees its own values', p.ra === 8388608 && p.la === 120 && p.rb === 15);
}
{
  const { ctx } = run({ enabled: true, targetSec: 300, limitMB: 150 }, plain);
  check('manual 150 MB -> 112 MB budget', new ctx._yt_player.y2a('va').ra === 112 * MB);
}
// obfuscated build (computed property names from a string table)
{
  const tcl = `var _yt_player = {}; (function (g) {
    g.d = 'va}ra}Ya}la}rb'.split('}');
    g.k9 = class { constructor(a) { this[g.d[0]] = a; this[g.d[1]] = 20971520; this[g.d[2]] = 8388608; this[g.d[3]] = 120; this[g.d[4]] = 15; } };
  })(_yt_player);`;
  const { ctx } = run({ enabled: true, targetSec: 300, limitMB: 1024 }, tcl);
  const p = new ctx._yt_player.k9('va');
  check('obfuscated build: budget raised', p.ra === 768 * MB && p.Ya === 8388608 && p.la === 300);
}
// player without the class: nothing breaks
{
  const { ctx } = run({ enabled: true }, 'var _yt_player = {}; (function (g) { g.a = class { constructor() { this.q = 1; } }; })(_yt_player);');
  check('no matching class: untouched', new ctx._yt_player.a().q === 1);
}
// auto mode: limit learned from the first quota error and remembered
{
  const mse = fakeMse(150 * MB);
  const { ctx, store, stats } = run({ enabled: true, targetSec: 300, limitMB: 0 }, plain, mse);
  const p = new ctx._yt_player.y2a('va');
  check('auto: starts with 768 MB budget (1024 MB assumed)', p.ra === 768 * MB);
  const ms = new ctx.MediaSource();
  const sb = ms.addSourceBuffer('video/webm; codecs="vp9"');
  let threw = false;
  try { for (let i = 0; i < 400; i++) sb.appendBuffer(new Uint8Array(MB)); } catch (e) { threw = e.name === 'QuotaExceededError'; }
  check('quota error still reaches the player', threw);
  const s = stats();
  check('auto: browser limit detected as 150 MB', s.learnedMB === 150 && s.limitMB === 150);
  check('auto: budget lowered to 112 MB right away', p.ra === 112 * MB);
  check('auto: detected limit remembered', store['ytpb:limit'] === '150');
  // audio quota errors don't count as the video limit
  const mse2 = fakeMse(10 * MB);
  const r2 = run({ enabled: true, targetSec: 300, limitMB: 0 }, plain, mse2);
  const asb = new r2.ctx.MediaSource().addSourceBuffer('audio/webm; codecs="opus"');
  try { for (let i = 0; i < 40; i++) asb.appendBuffer(new Uint8Array(MB)); } catch (_) {}
  check('audio quota error does not set the video limit', r2.stats().learnedMB === 0);
}
// remembered limit is used on the next load; "detect again" clears it
{
  const listeners = {};
  const store = { 'ytpb:cfg': JSON.stringify({ enabled: true, targetSec: 300, limitMB: 0 }), 'ytpb:limit': '150' };
  const ctx = {
    console, Response, Headers, Request, isFinite, TransformStream, ReadableStream, Uint8Array, Symbol, Math, JSON, Object, String, Promise, Map, Array, Date, Function, WeakMap, Error,
    setInterval: () => 0,
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    document: { addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); }, dispatchEvent(e) { for (const f of listeners[e.type] || []) f(e); }, getElementById() { return null; }, querySelector() { return null; } },
    CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
  };
  ctx.window = ctx; ctx.fetch = async () => new Response('');
  vm.createContext(ctx); vm.runInContext(src, ctx); vm.runInContext(plain, ctx);
  for (const fn of listeners.load || []) fn({ target: { tagName: 'SCRIPT', src: 'https://www.youtube.com/s/player/x/player_es6.vflset/de_DE/base.js' } });
  const p = new ctx._yt_player.y2a('va');
  check('remembered limit used on next load', p.ra === 112 * MB);
  ctx.document.dispatchEvent(new ctx.CustomEvent('ytpb:redetect'));
  check('"detect again" clears it', p.ra === 768 * MB && !('ytpb:limit' in store));
}
console.log(fails ? `${fails} failures` : 'all budget tests ok');
process.exit(fails ? 1 : 0);
