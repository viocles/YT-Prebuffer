# YT Prebuffer

**YouTube loads only ~20 seconds ahead. This extension makes it load minutes ahead, also while the video is paused.**

<img src="docs/popup.png" alt="YT Prebuffer popup: 4:02 min buffered ahead of a 4K video" width="300">

If your internet is not much faster than the video (for example 4K on a 50 Mbit/s line), every small dip in your connection makes YouTube stop and spin. With a few minutes in the buffer, those dips don't matter anymore.

| | buffered ahead |
|---|---|
| YouTube without the extension | about 20 s (in 4K often less than 15 s) |
| with YT Prebuffer, 1080p | 3.5 min after 25 seconds |
| with YT Prebuffer, 4K (with the optional flag) | 4 min |
| paused, with YT Prebuffer | keeps loading up to the same amount |

Tested in Helium. Should work in any Chromium browser (Chrome, Brave, Edge, Vivaldi). Not in Firefox.

## Install

1. **[Download yt-prebuffer.zip](https://github.com/viocles/YT-Prebuffer/releases/latest/download/yt-prebuffer.zip)** (latest release) and unzip it into a folder that stays where it is. The browser loads the extension from there.
2. Open `chrome://extensions` (also in Helium, Brave and Edge).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the `yt-prebuffer` folder.
5. Reload YouTube tabs that were already open. Done.

To update: download the new zip and unzip it into the same folder (overwrite the files), then click the reload icon on the extension card. Same folder = your settings stay. What changed: [CHANGELOG](CHANGELOG.md).

## Use

Nothing to do: open a video and watch. Everything works when you click from video to video, no reloading needed.

Click the extension icon to see how much is loaded. Settings apply immediately:

- **Buffer target:** how far ahead to load (default 5 min).
- **Browser buffer limit:** leave it on **Auto**. The extension finds out how much your browser can hold and remembers it.

## Optional: more buffer for 4K

Your browser holds at most **150 MB** of video per tab. That is plenty for 1080p (several minutes), but only about **40 seconds of 4K**. You can raise it with a start option (Windows):

1. Right-click the browser shortcut (taskbar or Start menu) → **Properties**.
2. In **Target**, add this at the end, after `chrome.exe"` and a space:
   ```
   --mse-video-buffer-size-limit-mb=1024 --mse-audio-buffer-size-limit-mb=100
   ```
3. Close the browser completely and start it with that shortcut.
4. Check under `chrome://version` → *Command Line* that the options are there.

The extension notices this automatically. If it had already detected 150 MB before, click **Detect again** in the popup. The flags only apply when the browser is started through that shortcut.

## Questions

**Does it send any data?** No. It only changes how YouTube's own player talks to YouTube. No tracking, no servers, only the `storage` permission.

**Does it use more data?** It loads ahead what you are about to watch anyway. If you stop a video early, the part loaded ahead was downloaded for nothing.

**How much memory does it use?** At most 75 % of the browser limit, so about 110 MB normally, or about 770 MB with the 4K option.

**What happens the first time the limit is reached?** The extension measures the limit and adapts. YouTube lets the buffer run down once and then fills it again, without interrupting the video. After that it never goes over the limit again.

**Live streams?** Not affected, there is nothing to load ahead.

**Something doesn't work?** Click **Copy diagnostics** in the popup and paste the result into a new issue.

## How it works

YouTube's web player streams via SABR: it tells YouTube's server where it is and what it has buffered, and the server decides what to send. Four limits keep the buffer small; the extension lifts each of them:

| limit | what the extension does |
|---|---|
| The player has a fixed 20 MB budget for the video buffer (~7 s at 4K). | Finds the player's settings class by its default values when YouTube loads its player (`base.js`) and raises the budget to 75 % of the browser limit. Works across player updates and obfuscated builds. |
| The player config allows only 15 s, slowly growing to 120 s. | Raises it in every player response, including when you click to the next video (`/youtubei/v1/get_watch`). |
| Every server response says "15 s is enough" (UMP part 35, `NextRequestPolicy`). | Rewrites that target, so the player keeps asking. The video data itself passes through unchanged. |
| The server sends only up to "playback position + its target", so nothing more while paused. | While the buffer is below your target, the request reports the end of the buffer (minus 5 s) as position. The buffered ranges stay truthful, so the server continues right where the buffer ends. |

The browser limit is detected from the first `QuotaExceededError` on the video buffer: the bytes buffered at that moment are the limit. It is stored in YouTube's local storage of your browser.

All of it runs in `main.js` in the page context; `bridge.js` passes settings and stats between the popup and the page.

## Development

No build step: load the repo folder itself with **Load unpacked**. Offline tests (Node 18+), also run by GitHub Actions on every push:

```
node test/player-budget.test.mjs main.js
node test/position-hint.test.mjs main.js
node test/player-config.test.mjs main.js
node test/ump-rewrite.test.mjs main.js
```

Release: bump `version` in `manifest.json`, add a section to `CHANGELOG.md`, push a tag `v<version>`. GitHub Actions runs the tests and publishes the release with `yt-prebuffer.zip`.

## License

MIT. Not affiliated with YouTube or Google.
