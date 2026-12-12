# YT Prebuffer

A tiny local Chromium extension (built for Helium) that makes YouTube keep buffering ahead instead of idling at ~15 seconds. Useful when your connection is only ~2× the bitrate of the video, e.g. 4K60 on a 50 Mbit/s line.

No background page, no network requests of its own, only the `storage` permission.

## Why YouTube buffers so little

YouTube's web player streams via **SABR** (server ABR): it POSTs its playback position and buffered ranges to `googlevideo.com/videoplayback`, and the server decides what to send. Every response is a UMP stream that contains a `NextRequestPolicy` (part 35):

| field | meaning |
|---|---|
| 1 / 2 | target audio / video readahead in ms (starts at **15000**, grows ~1 s per second of playback) |
| 4 | backoff time in ms |
| 7 | playback cookie |

The player waits until its buffer drops below that target before it asks for more, so with a thin connection margin the buffer hovers around 5–15 s and any dip causes a stall.

On top of that, Chromium caps the MSE video buffer at **150 MB** per tab. At 4K60 VP9 (~24 Mbit/s) that is only ~45 s, no matter what YouTube would allow.

## What the extension does

- Rewrites fields 1/2 of every `NextRequestPolicy` to your buffer target (default 5 min) while streaming the response through unchanged otherwise. The player then keeps downloading back to back as long as the server sends data.
- Detects `QuotaExceededError` from the browser buffer and caps its target below it, and tells you in the popup.
- Popup with live buffer ahead, resolution, codec, measured connection speed and the server's current limit.

It does **not** lift the server-side limit. The server still decides how much it sends. Spoofing the playback position in the request was tested and had no effect, so it is not included.

## Measurements (Helium 159, 50 Mbit/s line, first 30–45 s of playback)

| | buffer ahead |
|---|---|
| 1080p60, YouTube default | 13–17 s |
| 1080p60, with extension | 21–29 s |
| 4K60, with extension | downloads back to back at full line speed (~50 Mbit/s) |
| MSE limit, default | 139 MB until `QuotaExceededError` |
| MSE limit, `--mse-video-buffer-size-limit-mb=1024` | 1017 MB (≈ 5 min of 4K60) |

## Install (Helium / any Chromium)

1. Clone this repo into a folder that stays where it is.
2. Open `chrome://extensions`, enable **Developer mode**.
3. **Load unpacked** → select the repo folder.
4. Pin the extension, open a YouTube video, click the icon.

### Raise the browser buffer limit (recommended for 4K)

Add these flags to the Helium shortcut (right-click → Properties → Target, after `chrome.exe"`):

```
--mse-video-buffer-size-limit-mb=1024 --mse-audio-buffer-size-limit-mb=100
```

This lets a tab hold up to ~1 GB of video in RAM. Pick a lower value (e.g. 512) if memory is tight. The flags only apply when Helium is started through that shortcut. If Helium is already running (or was started by clicking a link in another app), close it completely first.

## Files

| file | purpose |
|---|---|
| `main.js` | page-context script (document_start): fetch hook, UMP/protobuf rewrite, stats |
| `bridge.js` | isolated-world script: mirrors settings into localStorage, relays stats to the popup |
| `popup.*` | UI |
| `test/ump-rewrite.test.mjs` | offline test: random chunk boundaries, media bytes must stay identical |

Run the test with `node test/ump-rewrite.test.mjs main.js`.
