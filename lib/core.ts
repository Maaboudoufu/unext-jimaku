// Pure helpers shared by background, content script and popup. No extension APIs here.

export type Cue = { start: number; end: number; text: string };

const time = (s: string) => {
  const m = s.trim().match(/(?:(\d+):)?(\d+):(\d+)[.,](\d+)/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4]}`) : NaN;
};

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
    for (const block of text.split(/\r?\n\s*\r?\n/)) {
      const lines = block.trim().split(/\r?\n/);
      const i = lines.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const [a, b] = lines[i].split('-->');
      const t = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').trim();
      if (t) cues.push({ start: time(a), end: time(b), text: t });
    }
  }
  return cues.filter((c) => !isNaN(c.start) && !isNaN(c.end)).sort((a, b) => a.start - b.start);
}

/** Text of every cue showing at time t, joined by newlines. */
export const textAt = (cues: Cue[], t: number) =>
  cues.filter((c) => c.start <= t && t < c.end).map((c) => c.text).join('\n');

/** UTF-8 first, Shift_JIS fallback (old Japanese .srt files). */
export function decode(buf: ArrayBuffer): string {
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

const norm = (s: string) => s.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();

/** Files whose name contains the episode title. U-NEXT numbers seasons continuously (#28) while
 *  jimaku uploads restart per season (S02E01), but uploads often carry the episode title. */
export function matchByName<T extends { name: string }>(files: T[], episodeName: string): T | undefined {
  const n = norm(episodeName);
  return n.length >= 2 ? pickFile(files.filter((f) => norm(f.name).includes(n))) : undefined;
}

/** "#28 アイさん夜桜家へ/ミニ凶一郎" → { ep: 28, name: "アイさん夜桜家へ/ミニ凶一郎" } */
export function splitEpisode(label: string) {
  const m = label.match(/^(\S*\d\S*)\s+(.*)$/);
  return { ep: epNumber(m?.[1] ?? label), name: m?.[2] ?? '' };
}

/** "第１話" / "#01" / "EP3" → number. */
export function epNumber(s: string): number | undefined {
  const m = s.normalize('NFKC').match(/\d+/);
  return m ? Number(m[0]) : undefined;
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
