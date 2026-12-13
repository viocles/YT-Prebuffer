// Offline test for the byte budget hook in main.js.
// usage: node test/player-budget.test.mjs main.js
// Simulates base.js defining the player's policy class on window._yt_player and its
// script "load" event, then checks that new policy objects get the raised budget.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(process.argv[2] || 'main.js', 'utf8');
const MB = 1048576;
let fails = 0;
const check = (name, cond) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fails++; };

function run(limitMB, playerSrc) {
  const listeners = {};
  const ctx = {
    console, Response, Headers, Request, isFinite, TransformStream, ReadableStream, Uint8Array, Symbol, Math, JSON, Object, String, Promise, Map, Array, Date, Function,
    setInterval: () => 0,
    localStorage: { getItem: () => JSON.stringify({ enabled: true, targetSec: 300, limitMB }) },
    document: { addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }, getElementById() { return null; }, querySelector() { return null; }, dispatchEvent() {} },
    CustomEvent: function () {},
  };
  ctx.window = ctx;
  ctx.fetch = async () => new Response('');
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  // "base.js" runs, then fires its load event
  vm.runInContext(playerSrc, ctx);
  for (const fn of listeners.load || []) fn({ target: { tagName: 'SCRIPT', src: 'https://www.youtube.com/s/player/b6fad11a/player_es6.vflset/de_DE/base.js' } });
  return ctx;
}

// plain build (property names)
const plain = `var _yt_player = {}; (function (g) {
  g.Other = class { constructor() { this.x = 20971520; } };
  g.y2a = class { constructor(a) { this.va = a; this.ra = 20971520; this.Ya = 8388608; this.la = 120; this.jw = 2; this.rb = 15; this.im = 1; } check() { return 'proto ok'; } };
})(_yt_player);`;
{
  const ctx = run(1024, plain);
  const g = ctx._yt_player;
  const p = new g.y2a('va');
  check('budget raised to 75 % of 1024 MB', p.ra === 768 * MB);
  p.ra = 8388608; // what the player does on some platforms after construction
  check('later lower write cannot go below the budget', p.ra === 768 * MB);
  check('audio budget untouched', p.Ya === 8388608);
  check('other fields untouched', p.la === 120 && p.rb === 15 && p.va === 'va');
  check('methods still work', p.check() === 'proto ok');
  check('unrelated class untouched', new g.Other().x === 20971520);
}
{
  const ctx = run(150, plain);
  const p = new ctx._yt_player.y2a('va');
  check('default limit 150 MB -> 112 MB budget', p.ra === 112 * MB);
}
// obfuscated build (computed property names from a string table)
const tcl = `var _yt_player = {}; (function (g) {
  g.d = 'va}ra}Ya}la}rb'.split('}');
  g.k9 = class { constructor(a) { this[g.d[0]] = a; this[g.d[1]] = 20971520; this[g.d[2]] = 8388608; this[g.d[3]] = 120; this[g.d[4]] = 15; } };
})(_yt_player);`;
{
  const ctx = run(1024, tcl);
  const p = new ctx._yt_player.k9('va');
  check('obfuscated build: budget raised', p.ra === 768 * MB && p.Ya === 8388608);
}
// player without the class (other site, changed player): nothing breaks
{
  const ctx = run(1024, 'var _yt_player = {}; (function (g) { g.a = class { constructor() { this.q = 1; } }; })(_yt_player);');
  check('no matching class: untouched', new ctx._yt_player.a().q === 1);
}
console.log(fails ? `${fails} failures` : 'all budget tests ok');
process.exit(fails ? 1 : 0);
