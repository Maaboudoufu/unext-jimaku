import { findLine, lags, lineKey, parseSubs, spanAt, textAt, uncaptioned, type Cue } from '@/lib/core';

type Info = { title: string; epId: string; episode: string };
type Candidate = { id: number; name: string };

async function send<T>(msg: object): Promise<T> {
  const r = await browser.runtime.sendMessage(msg);
  if (r?.error) throw Object.assign(new Error(r.error), { notLinked: r.notLinked });
  return r;
}

export default defineContentScript({
  matches: ['https://video.unext.jp/*'],
  runAt: 'document_start',
  main() {
    let info: Info | null = null;
    let loadedKey = '';
    let episode = ''; // "#28 アイさん夜桜家へ/ミニ凶一郎"
    let waits = 0;
    let entryId: number | undefined;
    let query: string | undefined;
    let candidates: Candidate[] = [];
    let jp: Cue[] = [];
    let en: Cue[] = [];
    let status = '';
    let note = ''; // why ChatGPT isn't the one translating, for the popup
    let fallback = false; // English came from Chrome's translator, or some is missing
    let liveWorks = false; // lines get translated on the spot, so a failed search needn't stay on screen
    let toast = '';
    let toastTimer = 0;
    let showEn = true;
    let offset = 0; // seconds subtitles are delayed; saved per show
    let own = false; // U-NEXT's own captions are showing
    let follow = false; // …and English goes by them; not when it's from an English file, which has its own timing
    let shift: number | undefined; // how much later this video runs than jimaku's timing, by the last caption with the same words
    let gen = 0; // bumped by every load or upload, so an older one can't overwrite it
    const onPlay = () => location.pathname.startsWith('/play/');
    const offsetKey = () => `offset:${info?.title}`;

    window.addEventListener('message', (e) => {
      if (e.source === window && e.data?.unextJimaku) info = e.data.unextJimaku;
    });

    // Only load once an episode is actually playing, so browsing title pages never costs a translation.
    setInterval(() => {
      if (!onPlay()) return;
      if (!info || info.epId !== location.pathname.split('/')[3]) return window.postMessage({ unextJimakuAsk: true }, location.origin);
      const key = `${info.title}|${info.epId}`;
      if (key === loadedKey) return;
      // Player header shows "#28 episode name"; used when the episode list wasn't loaded (direct /play/ link).
      const label = info.episode || document.querySelector('h3[class*="SubTitle"]')?.textContent?.trim() || '';
      // Movies have no episode label, and the header can still show the last episode's; give up waiting after ~5 s.
      if (!info.episode && (!label || label === episode) && waits++ < 5) return;
      episode = label;
      waits = 0;
      loadedKey = key;
      entryId = undefined;
      query = undefined;
      candidates = [];
      load();
    }, 1000);

    async function load() {
      const g = ++gen;
      const stale = () => g !== gen;
      jp = en = [];
      shift = undefined;
      fallback = false;
      note = '';
      status = 'Searching subtitles…';
      try {
        const k = offsetKey();
        const saved = ((await browser.storage.local.get(k))[k] as number) ?? 0;
        if (stale()) return;
        offset = saved;
        const r = await send<{ candidates: Candidate[]; entryId?: number; jp: string | null; en: string | null }>({
          type: 'find',
          title: query ?? info!.title,
          episode,
          entryId,
        });
        if (stale()) return;
        candidates = r.candidates;
        entryId = r.entryId;
        jp = r.jp ? parseSubs(r.jp) : [];
        en = r.en ? parseSubs(r.en) : [];
        if (!en.length && jp.length) await translateJp(stale);
        if (stale()) return;
        status = jp.length || en.length ? '' : 'No captions found. Upload a file from the extension popup.';
      } catch (e) {
        if (!stale()) status = `Jimaku for U-NEXT: ${(e as Error).message}`;
      }
    }

    /** Translate `jp` again: it was uploaded, or a translator was just set up. */
    async function retranslate() {
      const g = ++gen; // stop any in-flight search from overwriting this
      const stale = () => g !== gen;
      en = [];
      fallback = false;
      note = '';
      try {
        await translateJp(stale);
        if (!stale()) status = '';
      } catch (e) {
        if (!stale()) status = `Jimaku for U-NEXT: ${(e as Error).message}`;
        throw e;
      }
    }

    // A key was added or an account linked (maybe with the popup closed): use it for the episode that's playing.
    browser.storage.onChanged.addListener((c) => {
      const set = ['jimakuKey', 'osKey', 'openaiKey'].some((k) => c[k]?.newValue && c[k].newValue !== c[k].oldValue);
      if (!loadedKey || (en.length && !fallback) || !(set || (c.codex?.newValue && !c.codex.oldValue))) return;
      if (jp.length) retranslate().catch(() => {});
      else load();
    });

    /** Fills `en` from `jp` part by part, starting with the part being watched. */
    async function translateJp(stale: () => boolean) {
      const src = jp;
      const text: string[] = Array(src.length).fill('');
      const show = () => (en = src.map((c, i) => ({ ...c, text: text[i] })));
      const PART = 150;
      const now = (document.querySelector('video')?.currentTime ?? 0) - offset;
      const at = Math.max(0, src.findIndex((c) => c.end > now));
      const parts = Array.from({ length: Math.ceil(src.length / PART) }, (_, i) => i * PART).sort(
        (a, b) => Math.abs(a + PART / 2 - at) - Math.abs(b + PART / 2 - at),
      );
      const total = parts.length;
      let done = 0;
      status = 'Translating…';
      const worker = async () => {
        for (let i: number | undefined; !stale() && (i = parts.shift()) !== undefined; ) {
          const lines = src.slice(i, i + PART).map((c) => c.text);
          const before = src.slice(Math.max(0, i - 15), i).map((c) => c.text);
          const r = await send<{ lines: string[] }>({ type: 'translate', lines, before, show: `${info?.title ?? ''} ${episode}`.trim() });
          if (stale()) return;
          r.lines.forEach((l, k) => (text[i! + k] = l));
          done++;
          if (!fallback) status = `Translating ${done}/${total}…`; // else another part failed, and the reason is showing
          show();
        }
      };
      try {
        await Promise.all([worker(), worker(), worker(), worker()]);
      } catch (e: any) {
        parts.length = 0; // stop the other workers
        if (stale()) return;
        fallback = true;
        // No LLM set up (or it failed): fall back to Chrome's free on-device translator.
        const tr = await chromeTranslator();
        if (stale()) return;
        if (!tr) throw e;
        if (!e.notLinked) console.warn('Jimaku for U-NEXT:', (note = e.message));
        // One line at a time, so lines translated live for U-NEXT's captions don't queue behind the whole file.
        for (let n = 0; n < src.length; n++) {
          if (stale()) return;
          if (note) status = `${note} Using Chrome's translator ${n}/${src.length}…`;
          else status = `Translating (Chrome built-in) ${n}/${src.length}…`;
          const i = (at + n) % src.length; // from the line being watched, then round to the start
          if (!text[i]) {
            const s = await tr.translate(src[i].text);
            text[i] ||= s; // a late reply from ChatGPT may have filled it
          }
          if (n % 10 === 9 && !stale()) show();
        }
        if (!stale()) show();
      }
    }

    // Chrome 138+ Translator API. First use downloads a model, which Chrome only allows right after a click.
    let translator: Promise<{ translate(s: string): Promise<string> } | null> | undefined;
    function chromeTranslator(): Promise<{ translate(s: string): Promise<string> } | null> {
      const T = (globalThis as any).Translator;
      const opts = { sourceLanguage: 'ja', targetLanguage: 'en' };
      if (!T) return Promise.resolve(null);
      return (translator ??= T.availability(opts)
        .then(async (a: string) => {
          if (a === 'unavailable') return null;
          if (a === 'available') return T.create(opts);
          status = "Click the video once to download Chrome's Japanese→English translator";
          await new Promise((r) => addEventListener('pointerdown', r, { once: true, capture: true }));
          status = 'Downloading translator…';
          try {
            return await T.create(opts);
          } finally {
            if (status === 'Downloading translator…') status = '';
          }
        })
        .catch((e: Error) => {
          console.warn(e);
          translator = undefined; // the download failed: the next line may try again
          return null;
        }));
    }

    browser.runtime.onMessage.addListener((msg: any, _s, reply) => {
      const done = (p: Promise<unknown>) => p.then(() => reply({ ok: true }), (e) => reply({ error: e.message }));
      if (msg.type === 'state') reply({ title: onPlay() && loadedKey === `${info?.title}|${location.pathname.split('/')[3]}` ? info!.title : undefined, episode, candidates, entryId, status, note, cues: { jp: jp.length, en: en.filter((c) => c.text).length } });
      else if (msg.type === 'pick') {
        entryId = msg.entryId;
        done(load());
      } else if (msg.type === 'search') {
        query = msg.query;
        entryId = undefined;
        done(load());
      } else if (msg.type === 'upload') {
        const cues = parseSubs(msg.text);
        if (!cues.length) return reply({ error: 'No subtitle lines found in that file' }), false;
        if (msg.lang === 'en') {
          gen++; // stop any in-flight search from overwriting this
          en = cues;
          fallback = false;
          note = '';
          status = '';
          reply({ ok: true });
        } else {
          jp = cues;
          done(retranslate());
        }
      }
      return true;
    });

    window.addEventListener(
      'keydown',
      (e) => {
        if (!onPlay()) return;
        const t = e.target as HTMLElement;
        if (e.ctrlKey || e.metaKey || e.altKey || t.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return;
        if (e.key === 'e' || e.key === 'E') flash((showEn = !showEn) ? 'English on' : 'English off');
        else if ((e.key === '[' || e.key === ']') && follow) flash("Timing follows U-NEXT's captions");
        else if (e.key === '[' || e.key === ']') {
          offset = Math.round((offset + (e.key === ']' ? 0.5 : -0.5)) * 10) / 10;
          browser.storage.local.set({ [offsetKey()]: offset });
          flash(`Subtitle delay ${offset > 0 ? '+' : ''}${offset}s`);
        }
      },
      true,
    );

    function flash(s: string) {
      toast = s;
      clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => (toast = ''), 1500);
    }

    // Overlay lives inside U-NEXT's player next to the <video>: z-index 2 puts it above the picture and their caption
    // layer (1) but under their controls (4), like their own captions. Positioned to the video rect each frame.
    // Broadcast-style subtitles: outlined text (stroke painted under the fill), no box, lines balanced and kept
    // inside the centre of the frame.
    const box = document.createElement('div');
    box.style.cssText =
      'position:absolute;z-index:2;pointer-events:none;display:flex;flex-direction:column;align-items:center;gap:.18em;' +
      'text-align:center;white-space:pre-line;color:#fff;line-height:1.38;' +
      'paint-order:stroke fill;-webkit-text-stroke:.11em rgba(6,10,26,.9);text-shadow:0 .04em .3em rgba(0,0,0,.55)';
    const line = (css: string) => {
      const el = document.createElement('div');
      el.style.cssText = 'max-width:84%;text-wrap:balance;' + css;
      box.append(el);
      return el;
    };
    const jpEl = line('font:600 1em/1.38 "Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;letter-spacing:.03em');
    const enEl = line('font:600 .9em/1.3 "Avenir Next","Segoe UI",system-ui,sans-serif;color:#f6d77a');

    // (Sound effects) and (speaker names) in SDH subtitles are set smaller and dimmer than the dialogue.
    const shown = new Map<HTMLElement, string>();
    function setText(el: HTMLElement, text: string) {
      if (shown.get(el) === text) return;
      shown.set(el, text);
      el.replaceChildren(
        ...text.split(/([(（][^)）]*[)）])/).filter(Boolean).map((part) => {
          if (!/^[(（]/.test(part)) return document.createTextNode(part);
          const s = document.createElement('span');
          s.textContent = part;
          s.style.cssText = 'font-size:.78em;opacity:.72;font-weight:500';
          return s;
        }),
      );
    }

    // Status and hotkey feedback live in a small pill at the video's top-right, away from the subtitles.
    const pill = document.createElement('div');
    pill.style.cssText =
      'position:absolute;z-index:5;pointer-events:none;padding:6px 12px;border-radius:999px;background:rgba(27,35,64,.88);' +
      'color:#eef0f6;font:600 13px/1.4 "Avenir Next","Segoe UI",system-ui,"Hiragino Sans",sans-serif;' +
      'box-shadow:0 2px 10px rgba(0,0,0,.35);transition:opacity .2s;max-width:40%';

    // While U-NEXT's own captions are on, translate exactly the Japanese they show: their timing often differs from
    // jimaku's. Reuse jimaku's translation when its line has the same text, else translate the line on the spot.
    const live = new Map<string, string>();
    const paired = () => !en.length || (en.length === jp.length && en[0].start === jp[0].start); // en is, or will be, translated from jp
    let lastText = '', lastEn: Cue[] = [], lastHit = '';
    /** How much later than jimaku's timing the video is at `t`. */
    const lateAt = (t: number) => sections.findLast(([from]) => from <= t)?.[1] ?? sections[0]?.[1] ?? shift ?? offset;
    let sections: [number, number][] = [], sectionsOf: unknown[] = [];
    /** `start`: when their caption came up, in video time. */
    function enFor(text: string, start: number) {
      if (text !== lastText || en !== lastEn) {
        lastText = text;
        lastEn = en;
        const [from, to] = (paired() && findLine(jp, text, start - lateAt(start))) || [0, 0];
        const late = start - (jp[from]?.start ?? 0);
        // Ads move it mid-episode. A loose match may start on another line, so only the same words count.
        const same = lineKey(text) === jp.slice(from, to).map((c) => lineKey(c.text)).join('');
        if (to && same && text.length > 4 && Math.abs(late - lateAt(start)) < 30) shift = late;
        const lines = en.slice(from, to).map((c) => c.text);
        lastHit = lines.every(Boolean) ? lines.join('\n') : '';
      }
      return lastHit || liveFor(text);
    }
    /** For a line jimaku's file doesn't have, or that isn't translated yet. */
    function liveFor(text: string) {
      const hit = live.get(text);
      if (hit !== undefined) return hit;
      // On-device first: it answers in a blink, an LLM round trip would miss most short lines.
      live.set(text, '');
      chromeTranslator()
        .then((tr) => tr?.translate(text) ?? send<{ lines: string[] }>({ type: 'translate', lines: [text] }).then((r) => r.lines[0]))
        .then(
          (s) => ((liveWorks = true), live.set(text, s ?? '')),
          () => setTimeout(() => live.delete(text), 30_000), // not every frame, but do try again
        );
      return '';
    }
    /** What's said while U-NEXT has no caption, `now` in video time: foreign speech has its Japanese in the picture. */
    function silentAt(track: TextTrack, now: number) {
      if (!paired()) return '';
      const [from, to] = spanAt(Array.from(track.cues!), now);
      if (from !== spanFrom || jp !== spanJp) {
        captionAt = performance.now(); // just got here, maybe by skipping: give their caption time to draw
      }
      [spanFrom, spanJp] = [from, jp];
      const late = lateAt(from);
      if (performance.now() - captionAt < 250) return '';
      const said = (cues: Cue[]) => uncaptioned(jp, cues, now - late, from - late, to - late);
      const text = said(jp);
      return text && (said(en) || liveFor(text));
    }
    let captionAt = 0; // when one was last up; theirs can blink out for a frame between two
    let spanFrom = -1, spanJp = jp;
    // Their caption <p>s, without furigana (<rt>), line breaks kept. Rebuilt only when their text changes.
    let capRaw = '', capCache = '';
    function capText(ps: HTMLElement[]) {
      const raw = ps.map((p) => p.textContent).join('\0');
      if (raw === capRaw) return capCache;
      capRaw = raw;
      return (capCache = ps
        .map((p) => {
          const c = p.cloneNode(true) as HTMLElement;
          c.querySelectorAll('rt,rp').forEach((n) => n.remove());
          c.querySelectorAll('br').forEach((n) => n.replaceWith('\n'));
          return c.textContent!.trim();
        })
        .filter(Boolean)
        .join('\n'));
    }

    // U-NEXT draws its captions as <p>s in .subtitles. Remember where (as fractions of the video height) so English
    // can sit under them.
    let capTop = 0.83, capBot = 0.9;

    const frame = () => {
      const v = document.querySelector('video');
      if (v && onPlay()) {
        const host = v.parentElement!;
        if (box.parentNode !== host) host.append(box, pill);
        const r = v.getBoundingClientRect();
        const h = host.getBoundingClientRect();
        // Some titles have U-NEXT's own Japanese captions; when they're on, drop our Japanese line.
        const track = [...v.textTracks].find((tt) => tt.mode === 'showing' && tt.cues?.length);
        own = !!track;
        follow = own && paired();
        const capEls = [...host.querySelectorAll<HTMLElement>('.subtitles p')];
        const ps = capEls.map((p) => p.getBoundingClientRect()).filter((b) => b.height);
        if (own && (liveWorks ? /^(No captions|Jimaku for U-NEXT)/ : /^No captions/).test(status)) status = ''; // their captions are enough
        if (ps.length) {
          capTop = (Math.min(...ps.map((b) => b.top)) - r.top) / r.height;
          capBot = (Math.max(...ps.map((b) => b.bottom)) - r.top) / r.height;
        }
        Object.assign(box.style, {
          display: 'flex',
          left: `${r.left - h.left}px`,
          width: `${r.width}px`,
          fontSize: `${Math.max(16, r.height * (own ? 0.04 : 0.046))}px`,
        });
        const t = v.currentTime - offset;
        setText(jpEl, own ? '' : textAt(jp, t));
        const theirs = own ? capText(capEls) : '';
        if (theirs) captionAt = performance.now();
        else lastText = ''; // the same words later on may be another line
        const of = [jp, track, track?.cues?.length];
        if (of.some((x, i) => x !== sectionsOf[i])) {
          sectionsOf = of;
          sections = track ? lags(jp, Array.from(track.cues!)) : [];
        }
        const theirStart = track?.activeCues?.[0]?.startTime ?? v.currentTime;
        const silent = follow && !theirs ? silentAt(track!, v.currentTime) : '';
        setText(enEl, !showEn ? '' : follow ? (theirs ? enFor(theirs, theirStart) : silent) : textAt(en, t));
        jpEl.hidden = !jpEl.textContent;
        enEl.hidden = !enEl.textContent;
        // Under their captions when it fits, else above them. Never moves for U-NEXT's control bar.
        const gap = r.height * 0.012;
        const under = capBot * r.height + gap;
        const below = own && !silent && under + box.offsetHeight <= r.height - gap;
        const edge = silent ? 0.8 : own ? capTop : 0.93; // box bottom, from video top; 0.8 clears Japanese in the picture
        box.style.top = below ? `${r.top - h.top + under}px` : 'auto';
        box.style.bottom = below ? 'auto' : `${h.bottom - r.top - edge * r.height + (own ? gap : 0)}px`;
        pill.textContent = toast || (own && status.startsWith('Translating') ? '' : status); // live lines already work
        Object.assign(pill.style, { top: `${r.top - h.top + 16}px`, right: `${h.right - r.right + 16}px`, opacity: pill.textContent ? '1' : '0' });
      } else {
        box.style.display = 'none';
        pill.style.opacity = '0';
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  },
});
