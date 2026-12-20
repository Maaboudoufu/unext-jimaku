import { defineWebExtConfig } from 'wxt';

// `npm run dev` opens Chrome with the extension loaded; this profile keeps your U-NEXT login between runs.
export default defineWebExtConfig({
  chromiumArgs: ['--user-data-dir=./.wxt/chrome-data'],
  startUrls: ['https://video.unext.jp/'],
});
