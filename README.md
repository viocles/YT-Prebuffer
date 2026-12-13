# YT Prebuffer

A small local Chromium extension (built for [Helium](https://helium.computer), works in any Chromium browser) that makes YouTube buffer **up to 2 minutes ahead instead of ~20 seconds**. Useful when your connection is only about twice the bitrate of the video, e.g. 4K60 on a 50 Mbit/s line, where any dip causes a stall.

No background page, no network requests of its own, only the `storage` permission.

## Why YouTube buffers so little

YouTube's web player streams via **SABR** (server ABR): it POSTs its playback position and buffered ranges to `googlevideo.com/videoplayback`, and the server answers with a UMP stream of media plus a `NextRequestPolicy` (part 35). Two limits keep the buffer small:

1. **The player's own readahead window.** The player config (`playerConfig.mediaCommonConfig.dynamicReadaheadConfig`) defaults to `min 15 s, max 120 s, growth 1 s`. In practice the player keeps only **~20 s** ahead, even after the server allows far more.
2. **The server's target.** Every `NextRequestPolicy` carries a target readahead (field 1 audio, 2 video, in ms). It starts at **15 s**, grows by about 1 s per second of playback and is capped at **120 s**. If the player asks for more, the server answers with an empty response and a 2 s backoff.

On top of that, Chromium caps the MSE video buffer at **150 MB** per tab, about 45 s of 4K60 VP9 (~24 Mbit/s).

## What the extension does

- **Raises the player's readahead window** to your target (default 5 min) before the player reads it: in `ytInitialPlayerResponse` (first page load) and in `/youtubei/v1/player` and `/youtubei/v1/get_watch` (navigation inside YouTube).
- **Rewrites the server target** in every `NextRequestPolicy` so the player keeps asking instead of waiting. The media stream is passed through unchanged; only part 35 is re-encoded.
- **Respects the browser buffer limit:** detects `QuotaExceededError`, caps its target below it and tells you in the popup.
- **Popup:** live buffer ahead, resolution, codec, measured connection speed, the server's current limit, and a *Copy diagnostics* button (buffer history of the last 15 min as JSON, for bug reports).

It cannot go beyond what the server allows (120 s). Things that were tested and do **not** work, so they are not included: spoofing the playback position in the request, the `enable_server_driven_readahead` flag (not used by the current player), and changing the config after the video has loaded.

## Measurements

Helium 159 / Chromium, Windows, 50 Mbit/s line.

**YouTube default, 720p, 2.5 min of playback:**

| playback | server allows | actually buffered |
|---|---|---|
| 0 s | 15 s | 16 s |
| 60 s | 75 s | 21 s |
| 109 s | 120 s | 19 s |
| 153 s | 120 s | 19 s |

**With the extension:** the player keeps requesting until the server's target is reached (e.g. 27 s buffered at a 20 s target, 30 s at a 29 s target); beyond that the server answers with an empty response and a backoff. The buffer therefore follows the server's limit up to 120 s.

**Browser buffer limit:** 139 MB until `QuotaExceededError` by default, 1017 MB with `--mse-video-buffer-size-limit-mb=1024`.

## Install

1. Clone this repo into a folder that stays where it is.
2. Open `chrome://extensions`, enable **Developer mode**.
3. **Load unpacked** → select the repo folder.
4. Pin the extension, open a YouTube video, click the icon.

To update: `git pull`, then click the reload icon on the extension card and reload YouTube.

### Raise the browser buffer limit (needed for 4K)

120 s of 4K60 is ~360 MB, more than Chromium's default 150 MB. Add these flags to the browser shortcut (right-click → Properties → Target, after `chrome.exe"`):

```
--mse-video-buffer-size-limit-mb=1024 --mse-audio-buffer-size-limit-mb=100
```

Check under `chrome://version` → Command Line. The flags only apply when the browser is started through that shortcut; close it completely first. Pick a lower value (e.g. 512) if memory is tight.

## Files

| file | purpose |
|---|---|
| `main.js` | page-context script (document_start): fetch hook, player config patch, UMP/protobuf rewrite, stats |
| `bridge.js` | isolated-world script: mirrors settings into localStorage, relays stats to the popup |
| `popup.*` | UI |
| `test/*.test.mjs` | offline tests (Node 18+): `node test/ump-rewrite.test.mjs main.js`, `node test/player-config.test.mjs main.js` |

## Notes

- YouTube changes its player often. If the popup shows "Waiting for first server response" for a long time or the buffer stays at ~20 s, open an issue with the output of *Copy diagnostics*.
- Live streams are not affected.
