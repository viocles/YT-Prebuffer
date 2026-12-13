// Offline test for the UMP rewrite in main.js.
// usage: node test/ump-rewrite.test.mjs main.js
// Loads main.js in a VM, pipes a fake SABR response through the fetch hook with
// random chunk boundaries and checks that only NextRequestPolicy (part 35) changes.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(process.argv[2] || 'main.js', 'utf8');
const umpW = (v) => (v < 0x80 ? [v] : v < 0x4000 ? [0x80 | (v & 0x3f), v >>> 6] : v < 0x200000 ? [0xc0 | (v & 0x1f), (v >>> 5) & 0xff, v >>> 13] : v < 0x10000000 ? [0xe0 | (v & 0x0f), (v >>> 4) & 0xff, (v >>> 12) & 0xff, v >>> 20] : [0xf0, v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24]);
const pbV = (v) => { const o = []; while (v > 0x7f) { o.push((v % 128) | 0x80); v = Math.floor(v / 128); } o.push(v); return o; };
const part = (t, payload) => [...umpW(t), ...umpW(payload.length), ...payload];
// fields like a real response: 1/2 = 15000 ms, 3 = 60000, 7 = 50-byte playback cookie
const policy = [...pbV(8), ...pbV(15000), ...pbV(16), ...pbV(15000), ...pbV(24), ...pbV(60000), ...pbV(58), ...pbV(50), ...Array(50).fill(7)];
const big = Array.from({ length: 300000 }, (_, i) => i & 0xff);
const mid = Array.from({ length: 20000 }, (_, i) => (i * 7) & 0xff);
const input = new Uint8Array([...part(47, [1, 2, 3]), ...part(58, [9]), ...part(35, policy), ...part(20, [5, 5]), ...part(21, mid), ...part(21, big), ...part(22, [])]);

function readParts(b) {
  const len = (x) => (x < 0x80 ? 1 : x < 0xc0 ? 2 : x < 0xe0 ? 3 : x < 0xf0 ? 4 : 5);
  const rd = (o) => { const x = b[o]; if (x < 0x80) return x; if (x < 0xc0) return (x & 0x3f) + 64 * b[o + 1]; if (x < 0xe0) return (x & 0x1f) + 32 * (b[o + 1] + 256 * b[o + 2]); if (x < 0xf0) return (x & 0x0f) + 16 * (b[o + 1] + 256 * (b[o + 2] + 256 * b[o + 3])); return b[o + 1] + 256 * (b[o + 2] + 256 * (b[o + 3] + 256 * b[o + 4])); };
  const out = []; let o = 0;
  while (o < b.length) { const t = rd(o); o += len(b[o]); const s = rd(o); o += len(b[o]); out.push({ t, p: b.subarray(o, o + s) }); o += s; }
  return out;
}
function pbFields(b) {
  const out = {}; let o = 0;
  const rv = () => { let r = 0, m = 1, c; do { c = b[o++]; r += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return r; };
  while (o < b.length) { const k = rv(); const f = k >> 3, w = k & 7; if (w === 0) out[f] = rv(); else if (w === 2) { const l = rv(); out[f] = 'bytes' + l; o += l; } }
  return out;
}

let fails = 0;
for (let run = 0; run < 50; run++) {
  const chunks = []; let o = 0;
  while (o < input.length) { const n = run === 0 ? 1 : Math.max(1, Math.floor(Math.random() * (run % 3 === 0 ? 7 : 40000))); chunks.push(input.slice(o, o + n)); o += n; }
  const ctx = {
    console, Response, Headers, Request, isFinite, TransformStream, ReadableStream, Uint8Array, Symbol, Math, JSON, Object, String, Promise, Map, Array, Date,
    setInterval: () => 0,
    localStorage: { getItem: () => JSON.stringify({ enabled: true, targetSec: 300 }) },
    document: { addEventListener() {}, getElementById() { return null; }, querySelector() { return null; }, dispatchEvent() {} },
    CustomEvent: function () {},
  };
  ctx.window = ctx;
  ctx.fetch = async () => new Response(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(ch); c.close(); } }), { status: 200 });
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const res = await ctx.window.fetch('https://rr1---x.googlevideo.com/videoplayback?sabr=1', { method: 'POST' });
  const out = new Uint8Array(await res.arrayBuffer());
  const a = readParts(input), b = readParts(out);
  const pol = pbFields(b.find((x) => x.t === 35).p);
  const okTypes = b.map((x) => x.t).join(',') === a.map((x) => x.t).join(',');
  const okMedia = b.filter((x) => x.t !== 35).every((x, i) => { const y = a.filter((z) => z.t !== 35)[i]; return x.p.length === y.p.length && x.p.every((v, j) => v === y.p[j]); });
  const okPol = pol[1] === 300000 && pol[2] === 300000 && pol[3] === 60000 && pol[7] === 'bytes50';
  if (!(okTypes && okMedia && okPol)) { fails++; console.log('FAIL run', run, { pol, okTypes, okMedia }); }
  if (run === 0) console.log('part 35 before:', pbFields(a.find((x) => x.t === 35).p), 'after:', pol);
}
console.log(fails ? `${fails} failures` : '50/50 runs ok (random chunk boundaries, media bytes identical)');
process.exit(fails ? 1 : 0);
