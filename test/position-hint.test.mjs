// Offline test for the position hint in main.js.
// usage: node test/position-hint.test.mjs main.js
// Sends a fake SABR request through the fetch hook and checks that only
// ClientAbrState.playerTimeMs (field 1.28) changes, and only when it should.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(process.argv[2] || 'main.js', 'utf8');
const pbV = (v) => { const o = []; while (v > 0x7f) { o.push((v % 128) | 0x80); v = Math.floor(v / 128); } o.push(v); return o; };
const fld = (f, v) => [...pbV(f * 8), ...pbV(v)];
const msg = (f, bytes) => [...pbV(f * 8 + 2), ...pbV(bytes.length), ...bytes];
function parse(b) {
  const out = []; let o = 0;
  const rv = () => { let r = 0, m = 1, c; do { c = b[o++]; r += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return r; };
  while (o < b.length) { const k = rv(); const f = k >> 3, w = k & 7; if (w === 0) out.push([f, rv()]); else if (w === 2) { const l = rv(); out.push([f, b.slice(o, o + l)]); o += l; } }
  return out;
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
// request like the real one: field 1 = ClientAbrState (13, 28 = playerTimeMs, 29, 36, nested 38), 3 = buffered range, 5 = ustreamer config, 19 = streamer context
const abrState = [...fld(13, 5878), ...fld(28, 8747), ...fld(29, 9433), ...msg(38, [8, 4, 16, 1]), ...fld(36, 9443)];
const body = new Uint8Array([...msg(1, abrState), ...msg(3, fld(3, 28629)), ...msg(5, Array(300).fill(1)), ...msg(19, [8, 1])]);

const video = { currentTime: 10, duration: 600, paused: false, currentSrc: 'blob:x', buffered: { length: 1, start: () => 0, end: () => 40 } };
const player = { classList: { contains: () => false }, querySelector: () => video };
let sent = null;
const ctx = {
  console, Response, Headers, Request, TransformStream, ReadableStream, Uint8Array, ArrayBuffer, Symbol, Math, JSON, Object, String, Promise, Map, Array, Date, isFinite,
  setInterval: () => 0,
  localStorage: { getItem: () => JSON.stringify({ enabled: true, targetSec: 300 }) },
  document: { addEventListener() {}, getElementById: () => player, querySelector: () => video, dispatchEvent() {} },
  CustomEvent: function () {},
};
ctx.window = ctx;
ctx.fetch = async (input) => { sent = new Uint8Array(await input.arrayBuffer()); return new Response(new Uint8Array([47, 1, 0]), { status: 200 }); };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const url = 'https://rr1---x.googlevideo.com/videoplayback?sabr=1';
const inner = (p) => parse(p.find((x) => x[0] === 1)[1]);
let fails = 0;
const check = (name, cond) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fails++; };

// 1) playing, 30 s buffered, goal 300 s -> report 35000 (buffer end 40 s - 5 s)
await ctx.window.fetch(new Request(url, { method: 'POST', body }));
const before = parse(body), after = parse(sent);
check('playerTimeMs 8747 -> 35000', inner(after).find((x) => x[0] === 28)[1] === 35000);
check('other ClientAbrState fields identical', inner(before).every(([f, v]) => f === 28 || inner(after).some(([g, w]) => g === f && (typeof v === 'number' ? v === w : same(v, w)))));
check('other top-level fields identical', before.filter((x) => x[0] !== 1).every((x, i) => { const y = after.filter((z) => z[0] !== 1)[i]; return y && y[0] === x[0] && same(x[1], y[1]); }));

// 2) paused works the same
video.paused = true;
await ctx.window.fetch(new Request(url, { method: 'POST', body }));
check('paused: still reports buffer end - 5 s', inner(parse(sent)).find((x) => x[0] === 28)[1] === 35000);
video.paused = false;

// 3) goal reached -> request untouched
video.buffered = { length: 1, start: () => 0, end: () => 400 };
await ctx.window.fetch(new Request(url, { method: 'POST', body }));
check('goal reached: request untouched', same(sent, body));

// 4) almost nothing buffered -> untouched (no point in a hint)
video.buffered = { length: 1, start: () => 0, end: () => 14 };
await ctx.window.fetch(new Request(url, { method: 'POST', body }));
check('little buffered: request untouched', same(sent, body));

// 5) live stream -> untouched
video.duration = Infinity; video.buffered = { length: 1, start: () => 0, end: () => 40 };
await ctx.window.fetch(new Request(url, { method: 'POST', body }));
check('live: request untouched', same(sent, body));

console.log(fails ? `${fails} failures` : 'all position hint tests ok');
process.exit(fails ? 1 : 0);
