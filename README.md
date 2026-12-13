# YT Prebuffer

A small local Chromium extension (built for [Helium](https://helium.computer), works in any Chromium browser) that makes YouTube buffer **minutes ahead instead of ~20 seconds**, also while the video is paused. Useful when your connection is only about twice the bitrate of the video, e.g. 4K60 on a 50 Mbit/s line, where any dip causes a stall.

No background page, no network requests of its own, only the `storage` permission.

## Why YouTube buffers so little

YouTube's web player streams via **SABR** (server ABR): it POSTs its playback position and buffered ranges to `googlevideo.com/videoplayback`, and the server answers with a UMP stream of media plus a `NextRequestPolicy`. Four limits keep the buffer small:

1. **A fixed byte budget in the player.** The player's policy object holds `20 MB` for video (8 MB on some platforms); its forward buffer is `budget / bitrate`. That is ~105 s at 720p, but only **~7 s at 4K**.
2. **The player's readahead window.** `playerConfig.mediaCommonConfig.dynamicReadaheadConfig` defaults to `min 15 s, max 120 s, growth 1 s`.
3. **The server's target.** Every `NextRequestPolicy` (UMP part 35, fields 1/2 in ms) starts at 15 s, grows about 1 s per second of playback and is capped at 120 s. The player waits until its buffer drops below it.
4. **The server sends up to "reported player time + its target".** Asking for more gets an empty response and a 2 s backoff. While paused, the reported time doesn't move, so neither does the limit.

On top of that, Chromium caps the MSE video buffer at **150 MB** per tab. Going over it makes YouTube's player throw an error.

## What the extension does

| limit | fix |
|---|---|
| byte budget | wraps the player's policy class when `base.js` loads (found by its constants, so it survives player updates) and raises the video budget to 75 % of your browser limit |
| readahead window | raises `dynamicReadaheadConfig` to your target in `ytInitialPlayerResponse`, `/youtubei/v1/player` and `/youtubei/v1/get_watch` |
| server target | rewrites part 35 so the player keeps asking; the media stream passes through unchanged |
| server window | while the buffer is below your target, the request reports `buffer end - 5 s` as player time (`ClientAbrState.playerTimeMs`); buffered ranges stay truthful, so the server continues right after the buffer end |

Plus: detects `QuotaExceededError`, backs off and tells you; popup with live buffer, quality, bitrate, how much fits into the budget, and *Copy diagnostics* (buffer history of the last 15 min as JSON, for bug reports).

Only the SABR media requests and the player config are touched. Watch-time reporting, ads and everything else are separate requests and stay untouched.

## Measurements

Helium 159 / Chromium 159, Windows, 50 Mbit/s line.

**YouTube default** (720p, 2.5 min): server allows 15 s → 120 s, the player keeps **~20 s** the whole time.

**With the extension** (1080p, 3.3 Mbit/s, 140 MB budget):

| after | buffered |
|---|---|
| 1 s | 19 s |
| 6 s | 62 s |
| 13 s | 120 s |
| 25 s | **215 s** (budget full) |

**Paused right after seeking** to an unbuffered position: 19 s → 110 s after 7 s → **213 s** after 13 s, without playing.

**Browser buffer limit:** 139 MB until `QuotaExceededError` by default, 1017 MB with `--mse-video-buffer-size-limit-mb=1024`.

How much fits: `budget / bitrate`. With the default 150 MB limit (112 MB budget): ~4.5 min at 1080p (3.3 Mbit/s), ~39 s at 4K60 (24 Mbit/s). With 1024 MB (768 MB budget): ~4 min at 4K60.

## Install

1. Clone this repo into a folder that stays where it is.
2. Open `chrome://extensions`, enable **Developer mode**.
3. **Load unpacked** → select the repo folder.
4. Pin the extension, open a YouTube video, click the icon.

To update: `git pull`, click the reload icon on the extension card, reload YouTube.

### Settings

- **Buffer target:** how far ahead to buffer (30 s – 30 min).
- **Browser buffer limit:** must match your browser. Leave it at **150 MB** unless you start the browser with the flags below. A higher setting than the real limit makes the player error out; the extension then backs off and shows a warning.

### Raise the browser buffer limit (for 4K)

Add these flags to the browser shortcut (right-click → Properties → Target, after `chrome.exe"`), then set *Browser buffer limit* to 1024 MB:

```
--mse-video-buffer-size-limit-mb=1024 --mse-audio-buffer-size-limit-mb=100
```

Check under `chrome://version` → Command Line. The flags only apply when the browser is started through that shortcut; close it completely first.

## Files

| file | purpose |
|---|---|
| `main.js` | page-context script (document_start): policy class hook, fetch hook, player config patch, UMP/protobuf rewrite, position hint, stats |
| `bridge.js` | isolated-world script: mirrors settings into localStorage, relays stats to the popup |
| `popup.*` | UI |
| `test/*.test.mjs` | offline tests (Node 18+), e.g. `node test/player-budget.test.mjs main.js` |

## Notes

- YouTube changes its player often. If the popup says *player budget not patched* or the buffer stays at ~20 s, open an issue with the output of *Copy diagnostics*.
- Live streams are not affected.
