import { bestEntry, decode, isFilm, namedAfter, parseNumbered, pickFile, splitEpisode, sseText, titleQueries } from '@/lib/core';
import { apiModels, BASE, body, choose, claims, CLIENT_ID, ISSUER, keep, model, NotLinked, type Model, type Pending, type Tokens } from '@/lib/codex';

const JIMAKU = 'https://jimaku.cc';
const OS = 'https://api.opensubtitles.com/api/v1';
const OPENAI = 'https://api.openai.com/v1';

type Entry = { id: number; name: string; japanese_name?: string; english_name?: string; tmdb_id?: string };

const store = browser.storage.local;
const get = async <T = any>(k: string): Promise<T | undefined> => (await store.get(k))[k] as T | undefined;

async function request(url: string, init?: RequestInit) {
  const r = await fetch(url, init);
  if (!r.ok) throw Object.assign(new Error(`${new URL(url).host} ${r.status}: ${(await r.text()).slice(0, 200)}`), { status: r.status });
  return r;
}
const json = async (url: string, init?: RequestInit) => (await request(url, init)).json();
const file = async (url: string) => decode(await (await request(url)).arrayBuffer());
const postJSON = (url: string, data: object) =>
  json(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
const postForm = (url: string, data: Record<string, string>) => json(url, { method: 'POST', body: new URLSearchParams(data) });

// ---------- subtitles ----------

async function find({ title, episode, entryId }: { title: string; episode: string; entryId?: number }) {
  const film = isFilm(title, episode);
  const { ep, name } = film ? { ep: undefined, name: '' } : splitEpisode(episode);
  const jimakuKey = await get<string>('jimakuKey');
  const osKey = await get<string>('osKey');
  if (!jimakuKey && !osKey) throw new Error('Add a jimaku.cc or OpenSubtitles API key in the extension popup');

  const jh = { Authorization: jimakuKey ?? '', 'X-Client-Id': 'unext-jimaku' };
  let results: Entry[] = [];
  let entry: Entry | undefined;
  if (jimakuKey) {
    let query = title;
    for (query of titleQueries(title)) {
      const q = encodeURIComponent(query);
      results = (
        await Promise.all([true, false].map((anime) => json(`${JIMAKU}/api/entries/search?anime=${anime}&query=${q}`, { headers: jh })))
      ).flat();
      if (results.length) break;
    }
    entry = entryId ? results.find((e) => e.id === entryId) ?? (await json(`${JIMAKU}/api/entries/${entryId}`, { headers: jh })) : bestEntry(results, query);
  }

  const warn = (e: Error) => (console.warn(e), null);
  const [jp, en] = await Promise.all([
    entry ? jimakuFile(entry.id, ep, name, title, film, jh).catch(warn) : null,
    osKey && (film || ep !== undefined) ? openSubs(osKey, entry, title, ep).catch(warn) : null,
  ]);
  return { candidates: results.map((e) => ({ id: e.id, name: e.japanese_name || e.name })), entryId: entry?.id, jp, en };
}

async function jimakuFile(id: number, ep: number | undefined, name: string, title: string, film: boolean, headers: Record<string, string>) {
  type F = { name: string; url: string };
  const all: F[] = await json(`${JIMAKU}/api/entries/${id}/files`, { headers });
  let files = film ? all : namedAfter(all, name, title);
  // ponytail: number fallback trusts jimaku's per-season numbering; wrong for later seasons whose files lack the episode title.
  if (!film && files.length !== 1 && ep !== undefined) {
    const numbered: F[] = await json(`${JIMAKU}/api/entries/${id}/files?episode=${ep}`, { headers });
    const both = files.filter((f) => numbered.some((n) => n.url === f.url));
    files = [both, files, numbered].find((l) => l.length) ?? [];
  }
  const f = pickFile(files);
  return f ? file(f.url) : null;
}

async function openSubs(key: string, entry: Entry | undefined, title: string, ep?: number) {
  // Browsers drop a custom User-Agent; OpenSubtitles' API reads X-User-Agent instead.
  const headers = { 'Api-Key': key, 'Content-Type': 'application/json', 'X-User-Agent': 'unext-jimaku v0.1' };
  const tmdb = entry?.tmdb_id?.match(/(movie|tv)?:?(\d+)/);
  const p = new URLSearchParams(); // OpenSubtitles wants params in alphabetical order
  if (ep !== undefined && !tmdb?.[1]?.startsWith('movie')) p.set('episode_number', String(ep));
  p.set('languages', 'en');
  // ponytail: no season_number, so a multi-season show may match the wrong season's episode N.
  if (tmdb) p.set(tmdb[1] === 'movie' ? 'tmdb_id' : 'parent_tmdb_id', tmdb[2]);
  else p.set('query', entry?.english_name || title);

  const s = await json(`${OS}/subtitles?${p}`, { headers });
  const fileId: number | undefined = s.data?.[0]?.attributes?.files?.[0]?.file_id;
  if (!fileId) return null;
  const cacheKey = `os:${fileId}`; // free tier is 5–20 downloads/day, so never download a file twice
  const cached = await get<string>(cacheKey);
  if (cached) return cached;
  const d = await json(`${OS}/download`, { method: 'POST', headers, body: JSON.stringify({ file_id: fileId }) });
  if (!d.link) throw new Error(d.message ?? 'OpenSubtitles download failed');
  const text = await file(d.link);
  await store.set({ [cacheKey]: text });
  return text;
}

// ---------- translation ----------

async function sha(s: string) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const INSTRUCTIONS =
  'You translate Japanese TV and film subtitles into natural, concise English subtitles. Keep who is speaking to whom, ' +
  'tone and names consistent, and romanize names the way the show does. Lines are numbered; one sentence may run over several lines, so ' +
  'read ahead, but keep each part of the English on its own line number. Reply with exactly one line per numbered input line, ' +
  'formatted as "<number><TAB><English>", and nothing else.';

/** One part of an episode. `before` is the Japanese just ahead of it, for context only. */
async function translate({ lines, before = [], show = '' }: { lines: string[]; before?: string[]; show?: string }) {
  const flat = (l: string) => l.replace(/\s*\n\s*/g, ' ');
  const prompt =
    (show && `Show: ${show}\n\n`) +
    (before.length ? `Earlier lines, for context only, do not translate:\n${before.map(flat).join('\n')}\n\n` : '') +
    `Translate:\n${lines.map((l, i) => `${i + 1}\t${flat(l)}`).join('\n')}`;
  const key = `tr:${await sha(INSTRUCTIONS + prompt)}`;
  const hit = await get<string[]>(key);
  if (hit) return { lines: hit };
  const out = parseNumbered(await llm(INSTRUCTIONS, prompt), lines.length);
  if (!out.some(Boolean)) throw new Error('The translator sent back no lines');
  if (out.at(-1)) await store.set({ [key]: out }); // a reply cut off early is shown, but not kept for good
  return { lines: out };
}

// ---------- models ----------

/** Where translations go: api.openai.com when there's an API key, else Codex on the linked ChatGPT account. */
async function access() {
  const key = await get<string>('openaiKey');
  if (key) return { api: true, base: OPENAI, who: key, headers: { Authorization: `Bearer ${key}` } };
  const t = await (freshening ??= freshTokens().finally(() => (freshening = undefined)));
  const headers = { Authorization: `Bearer ${t.access_token}`, 'chatgpt-account-id': t.account_id, originator: 'codex_cli_rs' };
  return { api: false, base: BASE, who: t.account_id, headers };
}
type Access = Awaited<ReturnType<typeof access>>;

let modelCache: { at: number; who: string; list: Model[] } | undefined;

/** The models this account or key may use (kept 10 minutes). Just the default if OpenAI won't say. */
async function models({ api, base, who, headers }: Access): Promise<Model[]> {
  if (modelCache?.who === who && Date.now() - modelCache.at < 600_000) return modelCache.list;
  let list: Model[] = [];
  try {
    const j = await json(`${base}/models${api ? '' : '?client_version=1.0.0'}`, { headers });
    list = api
      ? apiModels(j.data.map((m: any) => m.id))
      : j.models.filter((m: any) => typeof m?.slug === 'string' && (m.visibility ?? 'list') === 'list').map(model);
  } catch (e) {
    console.warn(e);
  }
  if (!list.length) return api ? apiModels(['gpt-5.5']) : [model({ slug: 'gpt-5.5' })]; // not cached: ask again next time
  modelCache = { at: Date.now(), who, list };
  return list;
}

async function chosen(offered: Model[]) {
  const s = await get<Record<string, string>>('codexSettings');
  return choose(offered, s?.codexModel || (await get<string>('model')), s?.codexEffort); // 'model': saved by 0.2.5 and older
}

async function llm(instructions: string, prompt: string) {
  const a = await access();
  const [m, effort] = await chosen(await models(a));
  const ask = () =>
    fetch(`${a.base}/responses`, {
      method: 'POST',
      headers: { ...a.headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body(m, effort, instructions, prompt)),
    });
  let r = await ask();
  for (let wait = 1000; r.status >= 500 && wait <= 4000; wait *= 2) {
    await new Promise((r) => setTimeout(r, wait)); // OpenAI hiccups now and then
    r = await ask();
  }
  if (!r.ok) {
    if (r.status === 429 && !a.api) throw new Error('Usage limit reached on your ChatGPT plan.');
    throw new Error(`${a.api ? 'OpenAI' : 'Codex'} said no (${r.status}): ${(await r.text()).slice(0, 200)}`);
  }
  return sseText(await r.text());
}

// ---------- Codex: device-code linking ----------

let freshening: Promise<Tokens> | undefined; // one at a time: refresh tokens are single-use

/** The linked account's tokens, refreshed first if they expire within a minute. */
async function freshTokens(): Promise<Tokens> {
  const tokens = await get<Tokens>('codex');
  if (!tokens) throw new NotLinked();
  if ((claims(tokens.access_token).exp ?? 0) > Date.now() / 1000 + 60) return tokens;
  let got: any;
  try {
    got = await postForm(`${ISSUER}/oauth/token`, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token ?? '', client_id: CLIENT_ID });
  } catch (e: any) {
    if (e.status !== 400 && e.status !== 401) throw new Error('Could not reach OpenAI. Try again.');
    await store.remove('codex'); // revoked or used up: they need to link again
    throw new NotLinked();
  }
  if (!(await get('codex'))) throw new NotLinked(); // unlinked meanwhile
  const next = keep(tokens, got);
  await store.set({ codex: next });
  return next;
}

async function signin() {
  const got = await postJSON(`${ISSUER}/api/accounts/deviceauth/usercode`, { client_id: CLIENT_ID });
  if (!got.device_auth_id) throw new Error('OpenAI did not give a sign-in code. Try again in a minute.');
  const pending: Pending = {
    device_auth_id: got.device_auth_id,
    user_code: got.user_code ?? got.usercode,
    interval: Math.max(Number(got.interval) || 5, 3),
    expires: Date.now() + 15 * 60_000,
  };
  await store.set({ pending });
  await store.remove('authError');
  waitForLink();
  return {};
}

let waiting = false;

/** Polls until the code is entered or expires. Lives here because the popup closes when the sign-in page opens;
 *  the storage calls keep the service worker awake. */
async function waitForLink() {
  if (waiting) return;
  waiting = true;
  for (let p: Pending | undefined; (p = await get<Pending>('pending')); ) {
    await new Promise((r) => setTimeout(r, p!.interval * 1000));
    await poll().catch(console.warn); // offline or OpenAI is busy: keep trying until the code expires
  }
  waiting = false;
}

async function poll() {
  const p = await get<Pending>('pending');
  if (!p) return; // cancelled
  const fail = async (authError: string) => {
    await store.set({ authError });
    await store.remove('pending');
  };
  if (p.expires < Date.now()) return fail('The code expired. Start again.');
  let got: any;
  try {
    got = await postJSON(`${ISSUER}/api/accounts/deviceauth/token`, { device_auth_id: p.device_auth_id, user_code: p.user_code });
  } catch (e: any) {
    if (e.status === 403 || e.status === 404) return; // not entered yet
    throw e;
  }
  try {
    if (!got.authorization_code) throw new Error('No authorization code');
    got = await postForm(`${ISSUER}/oauth/token`, {
      grant_type: 'authorization_code',
      code: got.authorization_code,
      redirect_uri: `${ISSUER}/deviceauth/callback`,
      client_id: CLIENT_ID,
      code_verifier: got.code_verifier ?? '',
    });
    if (!got.access_token) throw new Error('No access token');
  } catch (e) {
    console.warn(e);
    return fail('Linking failed. Try again.');
  }
  await store.set({ codex: keep(null, got) });
  await store.remove('pending');
}

async function unlink() {
  await store.remove(['pending', 'codex', 'authError']);
  return {};
}

/** Everything the popup shows about translation. */
async function status() {
  let offered: Model[] = [];
  let pick: [string, string] | undefined;
  try {
    offered = await models(await access());
    pick = await chosen(offered);
  } catch {} // nothing set up yet, or offline
  const tokens = await get<Tokens>('codex'); // read after access(), which drops dead ones
  return {
    linked: !!tokens,
    email: claims(tokens?.id_token).email ?? '',
    hasKey: !!(await get<string>('openaiKey')),
    code: (await get<Pending>('pending'))?.user_code,
    authError: await get<string>('authError'),
    models: offered,
    model: pick?.[0],
    effort: pick?.[1],
  };
}

export default defineBackground(() => {
  waitForLink(); // in case the browser stopped us mid-link
  const handlers: Record<string, (msg: any) => Promise<unknown>> = { find, translate, signin, unlink, status };
  browser.runtime.onMessage.addListener((msg: any, _sender, reply) => {
    const h = handlers[msg?.type];
    if (!h) return false;
    h(msg).then(reply, (e: Error) => reply({ error: e.message, notLinked: e instanceof NotLinked }));
    return true;
  });
});
