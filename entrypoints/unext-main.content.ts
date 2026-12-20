// Runs in the page's own JS world so it can see U-NEXT's GraphQL responses (cc.unext.jp).
// Same approach as asbplayer's U-NEXT script: wrap JSON.parse and watch for title/episode data.

type Info = { title: string; epId: string; episode: string }; // episode: "#28 アイさん夜桜家へ/ミニ凶一郎"

export default defineContentScript({
  matches: ['https://video.unext.jp/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    const parse = JSON.parse;
    const episodes = new Map<string, string>(); // episode id → "displayNo episodeName"
    let title = '';
    let epId = '';
    let last = '';

    const post = () => {
      const info: Info = { title, epId, episode: episodes.get(epId) ?? '' };
      window.postMessage({ unextJimaku: info }, location.origin);
    };

    JSON.parse = function (this: unknown, ...args: Parameters<typeof parse>) {
      const v = parse.apply(this, args);
      try {
        const d = v?.data;
        // Only on the title page; a /play/ URL opened directly never loads this list (content script falls back to the DOM).
        for (const e of d?.webfront_title_titleEpisodes?.episodes ?? [])
          if (typeof e?.displayNo === 'string') episodes.set(e.id, `${e.displayNo} ${e.episodeName ?? ''}`.trim());
        const st = d?.webfront_title_stage;
        if (typeof st?.titleName === 'string' && typeof st.episode?.id === 'string') {
          title = st.titleName;
          epId = st.episode.id;
        }
        const key = `${title}|${epId}|${episodes.get(epId) ?? ''}`;
        if (title && key !== last) {
          last = key;
          post();
        }
      } catch {}
      return v;
    } as typeof JSON.parse;

    // The isolated content script asks on startup in case it missed the first post.
    window.addEventListener('message', (e) => {
      if (e.source === window && e.data?.unextJimakuAsk && title) post();
    });
  },
});
