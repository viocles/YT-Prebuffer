// Offline test for the player config patch in main.js.
// usage: node test/player-config.test.mjs main.js
// Feeds fake /youtubei/v1/player, /youtubei/v1/get_watch and ytInitialPlayerResponse
// payloads through main.js and checks that dynamicReadaheadConfig is raised.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(process.argv[2] || 'main.js', 'utf8');
const cfgOf = () => ({ minReadAheadMediaTimeMs: 15000, maxReadAheadMediaTimeMs: 120000, readAheadGrowthRateMs: 1000 });
const playerResponse = () => ({ responseContext: {}, playabilityStatus: { status: 'OK' }, playerConfig: { mediaCommonConfig: { dynamicReadaheadConfig: cfgOf(), useServerDrivenAbr: true } } });

function makeCtx(body) {
  const ctx = {
    console, Response, Headers, Request, isFinite, TransformStream, ReadableStream, Uint8Array, Symbol, Math, JSON, Object, String, Promise, Map, Array, Date,
    setInterval: () => 0,
    localStorage: { getItem: () => JSON.stringify({ enabled: true, targetSec: 300 }) },
    document: { addEventListener() {}, getElementById() { return null; }, querySelector() { return null; }, dispatchEvent() {} },
    CustomEvent: function () {},
  };
  ctx.window = ctx;
  ctx.fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}
const ok = (d) => d.minReadAheadMediaTimeMs === 300000 && d.maxReadAheadMediaTimeMs === 300000 && d.readAheadGrowthRateMs === 300000;
let fails = 0;
const check = (name, cond) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fails++; };

// 1) /youtubei/v1/player
{
  const ctx = makeCtx(playerResponse());
  const j = await (await ctx.window.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', { method: 'POST' })).json();
  check('/player raises dynamicReadaheadConfig', ok(j.playerConfig.mediaCommonConfig.dynamicReadaheadConfig));
}
// 2) /youtubei/v1/get_watch: player response nested in an array of responses
{
  const body = [{ response: { contents: {} } }, { playerResponse: playerResponse() }];
  const ctx = makeCtx(body);
  const j = await (await ctx.window.fetch(new Request('https://www.youtube.com/youtubei/v1/get_watch?prettyPrint=false', { method: 'POST', body: '{}' }))).json();
  check('/get_watch raises nested dynamicReadaheadConfig', ok(j[1].playerResponse.playerConfig.mediaCommonConfig.dynamicReadaheadConfig));
  check('/get_watch keeps other data', JSON.stringify(j[0]) === JSON.stringify(body[0]));
}
// 3) first page load: var ytInitialPlayerResponse = {...}
{
  const ctx = makeCtx({});
  vm.runInContext('var ytInitialPlayerResponse = ' + JSON.stringify(playerResponse()) + ';', ctx);
  check('ytInitialPlayerResponse raised', ok(ctx.ytInitialPlayerResponse.playerConfig.mediaCommonConfig.dynamicReadaheadConfig));
}
// 4) unrelated endpoints untouched
{
  const body = playerResponse();
  const ctx = makeCtx(body);
  const j = await (await ctx.window.fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', { method: 'POST' })).json();
  check('/next untouched', j.playerConfig.mediaCommonConfig.dynamicReadaheadConfig.minReadAheadMediaTimeMs === 15000);
}
console.log(fails ? `${fails} failures` : 'all player config tests ok');
process.exit(fails ? 1 : 0);
