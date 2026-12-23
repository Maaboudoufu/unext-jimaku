import { bestEntry, decode, matchByName, parseNumbered, pickFile, splitEpisode, sseText, titleQueries } from '@/lib/core';
import { BASE, body, CLIENT_ID, choose, claims, DEVICE_URL, ISSUER, keep, model, NotLinked, type Model, type Pending, type Tokens } from '@/lib/codex';

const JIMAKU = 'https://jimaku.cc';
const OS = 'https://api.opensubtitles.com/api/v1';
const OPENAI = 'https://api.openai.com/v1';
const UA = 'codex_cli_rs/0.0.0 (unext-jimaku)'; // OpenAI's Cloudflare turns away the browser's default (error 530)

type Entry = { id: number; name: string; japanese_name?: string; english_name?: string; tmdb_id?: string };

const store = browser.storage.local;
const get = async <T = any>(k: string): Promise<T | undefined> => (await store.get(k))[k] as T | undefined;

async function json(url: string, init?: RequestInit) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function postJSON(url: string, body: unknown, headers?: Record<string, string>) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw Object.assign(new Error(`${text.slice(0, 200)}`), { status: r.status });
  return text ? JSON.parse(text) : {};
}

// ---------- subtitles ----------

async function find({ title, episode, entryId }: { title: string; episode: string; entryId?: number }) {
  const { ep, name } = splitEpisode(episode);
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
    entry ? jimakuFile(entry.id, ep, name, jh).catch(warn) : null,
    osKey ? openSubs(osKey, entry, title, ep).catch(warn) : null,
  ]);
  return { candidates: results.map((e) => ({ id: e.id, name: e.japanese_name || e.name })), entryId: entry?.id, jp, en };
}

async function jimakuFile(id: number, ep: number | undefined, name: string, headers: Record<string, string>) {
  type F = { name: string; url: string };
  const all: F[] = await json(`${JIMAKU}/api/entries/${id}/files`, { headers });
  // ponytail: number fallback trusts jimaku's per-season numbering; wrong for later seasons whose files lack the episode title.
  const f = matchByName(all, name) ?? pickFile(ep ? await json(`${JIMAKU}/api/entries/${id}/files?episode=${ep}`, { headers }) : all);
  return f ? decode(await (await fetch(f.url)).arrayBuffer()) : null;
}

async function openSubs(key: string, entry: Entry | undefined, title: string, ep?: number) {
  // Browsers drop a custom User-Agent; OpenSubtitles' API reads X-User-Agent instead.
  const headers = { 'Api-Key': key, 'Content-Type': 'application/json', 'X-User-Agent': 'unext-jimaku v0.1' };
  const tmdb = entry?.tmdb_id?.match(/(movie|tv)?:?(\d+)/);
  const p = new URLSearchParams(); // OpenSubtitles wants params in alphabetical order
  if (ep && !tmdb?.[1]?.startsWith('movie')) p.set('episode_number', String(ep));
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
  const text = decode(await (await fetch(d.link)).arrayBuffer());
  await store.set({ [cacheKey]: text });
  return text;
}

// ---------- translation ----------

async function sha(s: string) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function translate({ lines }: { lines: string[] }) {
  const key = `tr:${await sha(lines.join('\n'))}`;
  const hit = await get<string[]>(key);
  if (hit) return { lines: hit };
  // ponytail: whole episode in one request. Fine for TV (~400 lines); chunk if films come back truncated.
  const prompt =
    'Translate these Japanese subtitle lines from one episode into natural, concise English subtitles. ' +
    'Use the surrounding lines for context. Reply with exactly one line per input line, formatted as ' +
    '"<number><TAB><English>", and nothing else.\n\n' +
    lines.map((l, i) => `${i + 1}\t${l.replace(/\s*\n\s*/g, ' ')}`).join('\n');
  const out = parseNumbered(await llm(prompt), lines.length);
  await store.set({ [key]: out });
  return { lines: out };
}

// ---------- models ----------

let defaultModel: Promise<string> | undefined; // first listed model, asked for once per session
async function openaiModels(key: string): Promise<string[]> {
  const j = await json(`${OPENAI}/models`, { headers: { Authorization: `Bearer ${key}` } });
  return (j.data ?? j.models ?? [])
    .filter((m: any) => !m.visibility || m.visibility === 'list')
    .map((m: any) => m.slug ?? m.id);
}

let modelCache: { at: number; list: Model[] } | undefined;

/** The models this account may use with Codex (asked of OpenAI, kept 10 minutes). Just the default if it won't say. */
async function models(): Promise<Model[]> {
  if (modelCache && Date.now() - modelCache.at < 600_000) return modelCache.list;
  let list: Model[] = [];
  try {
    const j = await fetch(`${BASE}/models?client_version=1.0.0`, { headers: await codexHeaders() }).then((r) => r.json());
    list = (j.models ?? [])
      .filter((m: any) => typeof m?.slug === 'string' && (m.visibility ?? 'list') === 'list')
      .map(model);
  } catch {}
  if (!list.length) list = [model({ slug: 'gpt-5.5' })];
  modelCache = { at: Date.now(), list };
  return list;
}

async function llm(prompt: string) {
  // An OpenAI API key, when set, is its own path: api.openai.com, not the Codex backend.
  const key = await get<string>('openaiKey');
  if (key) return openai(key, prompt);
  const settings = await get<Record<string, string>>('codexSettings');
  const [m, effort] = choose(await models(), settings?.codexModel, settings?.codexEffort);
  const r = await fetch(`${BASE}/responses`, {
    method: 'POST',
    headers: { ...(await codexHeaders()), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body(m, effort, prompt)),
  });
  if (!r.ok) {
    const text = (await r.text()).slice(0, 200);
    throw new Error(r.status === 429 ? 'Usage limit reached on your ChatGPT plan.' : `Codex said no (${r.status}): ${text}`);
  }
  return sseText(await r.text());
}

async function openai(key: string, prompt: string) {
  const chosen = (await get<string>('model')) || (await (defaultModel ??= openaiModels(key).then((m) => m[0], (e) => ((defaultModel = undefined), Promise.reject(e)))));
  const r = await fetch(`${OPENAI}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: chosen, input: prompt, store: false, stream: true }),
  });
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return sseText(await r.text());
}

// ---------- Codex: device-code linking, then the Codex backend API ----------

async function codexHeaders(): Promise<Record<string, string>> {
  const tokens = await get<Tokens>('codex');
  if (!tokens) throw new NotLinked();
  if (claims(tokens.access_token).exp < Date.now() / 1000 + 60) {
    // refresh tokens are single-use: one refresh at a time, and it replaces what we had.
    const got = await fetch(`${ISSUER}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token ?? '', client_id: CLIENT_ID }),
    }).then((r) => r.json());
    if (!got.access_token) {
      if (got.error === 'invalid_grant') {
        // revoked or used up: they need to link again
        await store.remove('codex');
        throw new NotLinked();
      }
      throw new Error('Could not reach OpenAI. Try again.');
    }
    await store.set({ codex: keep(tokens, got) });
  }
  return { 'User-Agent': UA, Authorization: `Bearer ${tokens.access_token}`, 'chatgpt-account-id': tokens.account_id, originator: 'codex_cli_rs' };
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
  await store.set({ pending, url: DEVICE_URL });
  await store.remove('authError');
  return { code: pending.user_code, url: DEVICE_URL, interval: pending.interval };
}

async function poll() {
  const p = await get<Pending>('pending');
  if (!p || p.expires < Date.now()) {
    await store.remove('pending');
    return { linked: false, expired: !(await get<Tokens>('codex')) };
  }
  let got: any;
  try {
    got = await postJSON(`${ISSUER}/api/accounts/deviceauth/token`, { device_auth_id: p.device_auth_id, user_code: p.user_code });
  } catch (e: any) {
    if (e.status !== 403 && e.status !== 404) throw e; // not entered yet
    return { linked: false };
  }
  await store.remove('pending');
  if (!got.authorization_code) return { linked: false, error: 'Linking failed. Try again.' };
  try {
    got = await fetch(`${ISSUER}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: got.authorization_code,
        redirect_uri: `${ISSUER}/deviceauth/callback`,
        client_id: CLIENT_ID,
        code_verifier: got.code_verifier ?? '',
      }),
    }).then((r) => r.json());
  } catch {
    return { linked: false, error: 'Linking failed. Try again.' };
  }
  if (!got.access_token) return { linked: false, error: 'Linking failed. Try again.' };
  await store.set({ codex: keep(null, got) });
  return { linked: true, email: claims(got.id_token).email };
}

async function unlink() {
  await store.remove(['pending', 'codex']);
  return { linked: false };
}

async function status() {
  const tokens = await get<Tokens>('codex');
  const settings = (await get<Record<string, string>>('codexSettings')) ?? {};
  return {
    linked: !!tokens,
    email: tokens ? (claims(tokens.id_token).email ?? '') : '',
    settings,
    models: tokens ? await models().catch(() => undefined) : undefined,
    hasKey: !!(await get<string>('openaiKey')),
  };
}

async function settings({ codexSettings }: { codexSettings: Record<string, string> }) {
  await store.set({ codexSettings });
  return { ok: true };
}

export default defineBackground(() => {
  const handlers: Record<string, (msg: any) => Promise<unknown>> = { find, translate, signin, poll, unlink, status, settings };
  browser.runtime.onMessage.addListener((msg: any, _sender, reply) => {
    const h = handlers[msg?.type];
    if (!h) return false;
    h(msg).then(reply, (e: Error) => reply({ error: e.message }));
    return true;
  });
});