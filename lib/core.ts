// Pure helpers shared by background, content script and popup. No extension APIs here.

export type Cue = { start: number; end: number; text: string };

const time = (s: string) => {
  const m = s.trim().match(/(?:(\d+):)?(\d+):(\d+)[.,](\d+)/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4]}`) : NaN;
};

const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', nbsp: ' ', lrm: '', rlm: '' };

/** SRT/WebVTT text without markup: <i>, <c.x>, <00:01.000>, {\an8} and entities. "<当然だ>" is text, not a tag. */
const plain = (s: string) =>
  s
    .replace(/<\/?[a-z][^>]*>|<\d[\d:.]*>|\{\\[^}]*\}/gi, '')
    .replace(/&(lt|gt|amp|nbsp|lrm|rlm);/g, (_, e) => ENTITY[e])
    .trim();

/** Parses SRT, WebVTT or ASS/SSA into cues sorted by start time. */
export function parseSubs(text: string): Cue[] {
  const cues: Cue[] = [];
  if (/^\[Events\]/m.test(text)) {
    let fmt: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('Format:')) fmt = line.slice(7).split(',').map((s) => s.trim());
      if (!line.startsWith('Dialogue:')) continue;
      const parts = line.slice(9).split(',');
      const f = Object.fromEntries(fmt.map((k, i) => [k, i === fmt.length - 1 ? parts.slice(i).join(',') : parts[i]]));
      if (!f.Text || /\\p[1-9]/.test(f.Text)) continue; // skip vector drawings
      // ponytail: sign/karaoke lines are kept; filter by Style name if they clutter.
      const t = f.Text.replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ').trim();
      if (t) cues.push({ start: time(f.Start), end: time(f.End), text: t });
    }
  } else {
    // Cut at the timing lines: blank lines between cues can be missing, or sit inside one.
    const lines = text.split(/\r?\n/);
    const at = lines.flatMap((l, i) => (/\d[.,]\d+\s*-->/.test(l) ? [i] : []));
    at.forEach((i, k) => {
      const body = lines.slice(i + 1, at[k + 1]).map((l) => l.trim());
      // The next cue's number or id sits right above its timing.
      if (k + 1 < at.length && (/^\d+$/.test(body.at(-1) ?? '') || (body.at(-1) && body.at(-2) === ''))) body.pop();
      while (body[0] === '') body.shift();
      const end = body.indexOf('');
      const t = plain((end < 0 ? body : body.slice(0, end)).join('\n'));
      const [from, to] = lines[i].split('-->');
      if (t) cues.push({ start: time(from), end: time(to), text: t });
    });
  }
  return cues.filter((c) => !isNaN(c.start) && !isNaN(c.end)).sort((a, b) => a.start - b.start);
}

/** Text of every cue showing at time t, joined by newlines. */
export const textAt = (cues: Cue[], t: number) =>
  cues.filter((c) => c.text && c.start <= t && t < c.end).map((c) => c.text).join('\n');

/** UTF-16 if it says so (old .ass files), else UTF-8, else Shift_JIS (old Japanese .srt files). */
export function decode(buf: ArrayBuffer): string {
  const [a, b] = new Uint8Array(buf);
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('shift_jis').decode(buf);
  }
}

/** Prefers formats we can parse; archives (.zip/.7z) are skipped. */
export function pickFile<T extends { name: string }>(files: T[]): T | undefined {
  for (const ext of ['.srt', '.ass', '.ssa', '.vtt']) {
    const f = files.find((f) => f.name.toLowerCase().endsWith(ext));
    if (f) return f;
  }
}

export const norm = (s: string) => s.normalize('NFKC').replace(/[\s\p{P}\p{S}\p{Cf}]/gu, '').toLowerCase();

/** For comparing lines: no furigana or speaker names, katakana as hiragana. */
export const lineKey = (s: string) =>
  norm(s.replace(/[(（][^)）]*[)）]/g, '')).replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/** 1 for the same text, 0 for nothing in common: the share of letter pairs two lines have in common. */
function likeness(a: string, b: string) {
  if (a === b) return 1;
  const pairs = (s: string) => new Set(Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)));
  if (a.length < 2 || b.length < 2) return 0;
  const [x, y] = [pairs(a), pairs(b)];
  return (2 * [...x].filter((p) => y.has(p)).length) / (x.size + y.size);
}

/** The run of 1–3 cues, as [from, to), saying the same as `text`, expected around `near` seconds. Spelling may differ
 *  (見つけだす / 見つけ出す) if it's close by; the same words are taken from anywhere, nearest first. */
export function findLine(cues: Cue[], text: string, near: number): [number, number] | undefined {
  const want = lineKey(text);
  if (!want) return;
  const keys = cues.map((c) => lineKey(c.text));
  let best = 0;
  let found: [number, number] | undefined;
  for (let i = 0; i < cues.length; i++) {
    const away = Math.abs(cues[i].start - near);
    for (let to = i + 1, joined = ''; to <= Math.min(i + 3, cues.length); to++) {
      joined += keys[to - 1];
      if (joined.length > want.length * 2) break;
      const like = likeness(joined, want);
      const score = like - (0.1 * away) / (away + 30);
      if (like < (away < 30 ? 0.6 : 1) || score <= best) continue;
      best = score;
      found = [i, to];
    }
  }
  return found;
}

/** The stretch of a caption track around `now`: the cue that's up, or the gap between two. */
export function spanAt(track: Iterable<{ startTime: number; endTime: number }>, now: number): [number, number] {
  let from = 0;
  let to = Infinity;
  for (const c of track) {
    if (c.startTime <= now && now < c.endTime) return [c.startTime, c.endTime];
    if (c.endTime <= now) from = Math.max(from, c.endTime);
    else to = Math.min(to, c.startTime);
  }
  return [from, to];
}

/** How many seconds later than `cues` a caption track runs, as [from this time, seconds], going by start times alone.
 *  It grows at each ad break. Finds the steps that line up the most captions (Viterbi); [] if they don't line up. */
export function lags(cues: Cue[], track: Iterable<{ startTime: number; endTime: number }>): [number, number][] {
  const MIN = -30, STEP = 0.2, N = 451; // up to 60 s later
  const JUMP = 3; // captions that must line up better before a change of lag is believed
  const said = Array.from(track).filter((c) => c.endTime - c.startTime < 12); // longer ones are silence
  const starts = cues.map((c) => c.start).sort((a, b) => a - b);
  if (said.length < 10 || !starts.length) return [];
  let score = new Float64Array(N);
  const top = () => score.reduce((best, s, i) => (s > score[best] ? i : best), 0);
  const back = said.map((c) => {
    const best = top();
    const next = new Float64Array(N);
    const from = new Int16Array(N);
    let j = starts.length - 1;
    for (let i = 0; i < N; i++) {
      const t = c.startTime - MIN - i * STEP;
      while (j > 0 && starts[j] > t) j--;
      const off = Math.min(Math.abs(t - starts[j]), Math.abs(t - (starts[j + 1] ?? Infinity)));
      from[i] = score[i] >= score[best] - JUMP ? i : best;
      next[i] = Math.max(score[i], score[best] - JUMP) + Math.max(0, 1 - off / 0.5);
    }
    score = next;
    return from;
  });
  let at = top();
  if (score[at] < said.length * 0.35) return [];
  const found: [number, number][] = [];
  for (let n = said.length - 1; n >= 0; at = back[n--][at]) {
    if (found[0]?.[1] === MIN + at * STEP) found[0][0] = said[n].startTime;
    else found.unshift([said[n].startTime, MIN + at * STEP]);
  }
  return found;
}

/** English at `t` for lines said mostly within `from`–`to`, a stretch with no caption. Not for mere labels, （拍手）. */
export const uncaptioned = (jp: Cue[], en: Cue[], t: number, from: number, to: number) =>
  textAt(
    en.filter((c, i) => c.start <= t && t < c.end && Math.min(c.end, to) - Math.max(c.start, from) > (c.end - c.start) / 2 && lineKey(jp[i].text)),
    t,
  );

/** Search queries for a U-NEXT title: as-is, then without bracketed parts ("VIVANT(2023)" → "VIVANT"). */
export function titleQueries(title: string): string[] {
  const bare = title.normalize('NFKC').replace(/\([^)]*\)|\[[^\]]*\]|【[^】]*】|「[^」]*」/g, '').trim();
  return [...new Set([title, bare].filter(Boolean))];
}

/** Exact title match first (so "VIVANT" beats "CHINGGIS-VIVANT …"), else the search's first result. */
export function bestEntry<T extends { name: string; japanese_name?: string; english_name?: string }>(entries: T[], query: string): T | undefined {
  const q = norm(query);
  return entries.find((e) => [e.japanese_name, e.name, e.english_name].some((n) => n && norm(n) === q)) ?? entries[0];
}

/** Files whose name contains the episode title. U-NEXT numbers seasons continuously (#28) while
 *  jimaku uploads restart per season (S02E01), but uploads often carry the episode title. */
export function namedAfter<T extends { name: string }>(files: T[], episodeName: string, title: string): T[] {
  const n = norm(episodeName);
  if (n.length < 2 || norm(title).includes(n)) return []; // named like the show: every file would match
  return files.filter((f) => norm(f.name).includes(n));
}

/** U-NEXT calls a film's only episode by the film's name, or nothing. */
export const isFilm = (title: string, label: string) => !label || norm(titleQueries(label).at(-1)!) === norm(titleQueries(title).at(-1)!);

/** "#28 アイさん夜桜家へ/ミニ凶一郎" → { ep: 28, name: "アイさん夜桜家へ/ミニ凶一郎" }. First word is U-NEXT's displayNo. */
export function splitEpisode(label: string) {
  const m = label.trim().match(/^(\S+)\s+(.*)$/);
  return { ep: epNumber(m?.[1] ?? label), name: m?.[2] ?? '' };
}

const KANJI: Record<string, number> = { 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** "第１話" / "#01" / "EP3" / "第十二話" → number. */
export function epNumber(s: string): number | undefined {
  const t = s.normalize('NFKC');
  const d = t.match(/\d+(\.\d+)?/);
  if (d) return d[1] ? undefined : Number(d[0]); // 6.5 is a recap, not episode 6
  const k = t.match(/[〇一二三四五六七八九十]+/)?.[0];
  if (!k) return;
  if (!k.includes('十')) return Number([...k].map((c) => KANJI[c]).join(''));
  const [tens, ones] = k.split('十');
  return (tens ? KANJI[tens] : 1) * 10 + (ones ? KANJI[ones] : 0);
}

/** Maps "N<TAB>text" lines back to an array of n strings; missing lines become "". */
export function parseNumbered(text: string, n: number): string[] {
  const out: string[] = Array(n).fill('');
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(\d+)\s*[\t.:)]\s*(.*)$/);
    if (m && +m[1] >= 1 && +m[1] <= n) out[+m[1] - 1] = m[2].trim();
  }
  return out;
}

/** Collects output text from a /v1/responses SSE body. Partial output is kept if the response is cut off. */
export function sseText(body: string): string {
  let out = '';
  for (const line of body.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const d = line.slice(5).trim();
    if (!d || d === '[DONE]') continue;
    const ev = JSON.parse(d);
    if (ev.type === 'response.output_text.delta') out += ev.delta;
    else if (ev.type === 'response.failed' || ev.type === 'error')
      throw new Error(ev.response?.error?.message ?? ev.error?.message ?? ev.message ?? ev.type);
  }
  return out;
}
