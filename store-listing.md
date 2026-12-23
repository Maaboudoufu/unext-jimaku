# Chrome Web Store listing (copy-paste)

**Package:** `.output/unext-jimaku-<version>-chrome.zip` (`npx wxt zip` rebuilds it)

## Store listing tab
- **Description:**
  Shows English subtitles under the Japanese line while you watch on U-NEXT (video.unext.jp).
  It finds Japanese subtitles for the episode on jimaku.cc (free API key) and translates them with ChatGPT, an OpenAI API key, or Chrome's free on-device translator. English subtitles from OpenSubtitles are used directly when available. You can also upload your own .srt/.ass/.vtt file.
  Keys: E toggles English, [ and ] shift timing by 0.5 s.
  Not affiliated with U-NEXT.
- **Category:** Tools
- **Language:** English
- **Icon:** `public/icon/128.png`
- **Screenshot (1280×800):** needs one; take it on a U-NEXT episode with English showing.

## Privacy tab
- **Single purpose:** Show translated English subtitles on U-NEXT videos.
- **Permission justifications:**
  - `storage`: saves your API keys, sign-in tokens, cached subtitles/translations and timing offsets on your device.
  - `unlimitedStorage`: cached subtitles and translations can outgrow the 10 MB default.
  - Host permissions: video.unext.jp (show subtitles), jimaku.cc and opensubtitles.com (download subtitles), api.openai.com, chatgpt.com and auth.openai.com (translate, link a ChatGPT account).
- **Remote code:** No.
- **Data usage:** check "Authentication information" and "Website content". Certify all three disclosures.
- **Privacy policy URL:** https://gist.github.com/Maaboudoufu/fdb698d2df6a5722ca7e7cf3677bf38d

## Distribution tab
- **Visibility:** Unlisted
