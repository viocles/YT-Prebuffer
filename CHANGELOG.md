# Changelog

## 1.3.0 (2026-12-13)

- **Browser buffer limit on Auto** (new default): the extension finds out how much video your browser can hold and remembers it. Tested with the default 150 MB limit: detected 146 MB, the video kept playing without a stall.
- **Detect again** button in the popup, for after you add the 4K browser flag.
- **Settings apply immediately**, no reload needed, also in the middle of a video.
- The popup shows the detected limit and how far ahead fits at the current quality.
- New README with screenshot, MIT license.

## 1.2.0 (2026-12-13)

- **Buffers minutes ahead, also while paused.** The real limit was a fixed 20 MB budget inside YouTube's player (about 7 s of 4K). The extension now raises it to 75 % of the browser limit. Measured: 1080p from 19 s to 215 s within 25 s, 4K to 4 min.
- Works across YouTube player updates: the player's settings are found by their default values, not by name.
- New setting "Browser buffer limit".

## 1.1.0 (2026-12-13)

- Raises the player's own readahead window, also when you click from video to video.
- "Copy diagnostics" in the popup, for bug reports.

## 1.0.0 (2026-12-13)

- First version: rewrites the server's "15 s is enough" answer, live buffer stats in the popup.
