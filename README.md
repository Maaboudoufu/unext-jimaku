# Jimaku for U-NEXT

Shows English subtitles under Japanese ones on video.unext.jp. Personal use; load it unpacked.

Order: English from OpenSubtitles → Japanese from jimaku.cc translated by ChatGPT → upload a file from the popup.
With no ChatGPT/OpenAI set up, Chrome's free on-device translator is used instead (click the video once on first use to download it; more literal than an LLM).
When U-NEXT's own Japanese captions are on (音声・字幕 → 日本語), English follows exactly the line they show: jimaku's translation when the text matches, otherwise that line is translated on the spot.

## Build

```sh
npm install
npm run build   # → .output/chrome-mv3 and .output/firefox-mv3
npm test        # parser checks
```

## Load

Quickest: `npm run dev` opens a Chrome window with the extension loaded (profile kept in `.wxt/chrome-data`, so logins persist).

Or load the build by hand:


- **Chrome:** `chrome://extensions` → Developer mode → Load unpacked → `.output/chrome-mv3`
- **Firefox (128+):** `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `.output/firefox-mv3/manifest.json`.
  Then `about:addons` → Jimaku for U-NEXT → Permissions → allow all sites listed (Firefox MV3 leaves them off).

## Set up (popup)

1. jimaku.cc key: free account → account page → generate API key.
2. OpenSubtitles key: free account → opensubtitles.com consumers page → new API consumer.
3. **Sign in with ChatGPT.** A login tab opens; after login it lands on a `127.0.0.1` "can't connect" page, which the extension reads and closes. Or paste an OpenAI API key instead.

## Keys on the player

- `E` toggles English
- `[` / `]` moves subtitles 0.5 s earlier / later (saved per show)

## Known limits

- Translations and OpenSubtitles downloads are cached in extension storage; rewatching is free.
- The ChatGPT sign-in redirect trick is undocumented for extensions; if OpenAI changes it, use an API key.
- ChatGPT workspaces (school, work) can block open-source apps from signing in; use a personal account or an API key.
- `[` / `]` only apply when the extension draws both lines; with U-NEXT's captions on, timing follows theirs.
