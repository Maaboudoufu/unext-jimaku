import { defineConfig } from 'wxt';

export default defineConfig({
  suppressWarnings: { firefoxDataCollection: true }, // personal use, never submitted to AMO
  manifest: {
    name: 'Jimaku for U-NEXT',
    description: 'English subtitles under Japanese ones on U-NEXT, from jimaku.cc / OpenSubtitles or translated by ChatGPT.',
    permissions: ['storage', 'unlimitedStorage', 'tabs'], // translation cache outgrows the 10 MB default
    host_permissions: [
      'https://jimaku.cc/*',
      'https://api.opensubtitles.com/*',
      'https://*.opensubtitles.com/*',
      'https://*.opensubtitles.org/*',
      'https://api.openai.com/*',
      'https://auth.openai.com/*',
      'https://chatgpt.com/*',
    ],
    browser_specific_settings: { gecko: { id: 'unext-jimaku@local', strict_min_version: '128.0' } },
  },
});
