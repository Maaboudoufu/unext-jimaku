import { bestEntry, decode, matchByName, parseNumbered, pickFile, splitEpisode, sseText, titleQueries } from '@/lib/core';

const JIMAKU = 'https://jimaku.cc';
const OS = 'https://api.opensubtitles.com/api/v1';
const OPENAI = 'https://api.openai.com/v1';
const AUTH = 'https://auth.openai.com/api/accounts';
// Sign in with ChatGPT only accepts a loopback redirect. Nothing listens there: we watch tabs for the
// navigation and read the code from the URL. Undocumented for extensions; OpenAI may break it.
const REDIRECT = 'http://127.0.0.1:1455/auth/callback';

type Entry = { id: number; name: string; japanese_name?: string; english_name?: string; tmdb_id?: string };
type OAuth = { access_token: string; refresh_token: string; expires_at: number };

const store = browser.storage.local;
const get = async <T = any>(k: string): Promise<T | undefined> => (await store.get(k))[k] as T | undefined;

async function json(url: string, init?: RequestInit) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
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

let refreshing: Promise<OAuth> | undefined; // one refresh at a time: refresh tokens are single-use
async function bearer() {
  const oauth = await get<OAuth>('oauth');
  if (oauth && Date.now() > oauth.expires_at - 60_000) return (await (refreshing ??= refresh(oauth).finally(() => (refreshing = undefined)))).access_token;
  if (oauth) return oauth.access_token;
  const key = await get<string>('openaiKey');
  if (key) return key;
  throw new Error('Sign in with ChatGPT or add an OpenAI API key in the extension popup');
}

async function models(): Promise<string[]> {
  const j = await json(`${OPENAI}/models`, { headers: { Authorization: `Bearer ${await bearer()}` } });
  return (j.data ?? j.models ?? [])
    .filter((m: any) => !m.visibility || m.visibility === 'list')
    .map((m: any) => m.slug ?? m.id);
}

let defaultModel: Promise<string> | undefined; // first listed model, asked for once per session
async function llm(input: string) {
  const model = (await get<string>('model')) || (await (defaultModel ??= models().then((m) => m[0], (e) => ((defaultModel = undefined), Promise.reject(e)))));
  const r = await fetch(`${OPENAI}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await bearer()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input, store: false, stream: true }),
  });
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return sseText(await r.text());
}

// ---------- Sign in with ChatGPT (PKCE) ----------

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function signIn() {
  const hostId = (await get<string>('hostId')) ?? `urn:uuid:${crypto.randomUUID()}`;
  const clientId = await get<string>('clientId');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = crypto.randomUUID();
  const p = new URLSearchParams({
    client_id: clientId ?? 'dynamic_agent_client',
    response_type: 'code',
    redirect_uri: REDIRECT,
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    resource: OPENAI,
    state,
    nonce: crypto.randomUUID(),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ext_agent_host_id: hostId,
  });
  if (!clientId) p.set('agent_name_hint', 'Jimaku for U-NEXT');
  // Saved, not kept in memory: Chrome may stop the service worker while the user is logging in.
  await store.set({ hostId, pending: { verifier, state } });
  await store.remove('authError');
  await browser.tabs.create({ url: `${AUTH}/authorize?${p}` });
}

async function token(body: Record<string, string>, keepRefresh?: string): Promise<OAuth> {
  const t = await json(`${AUTH}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  return { access_token: t.access_token, refresh_token: t.refresh_token ?? keepRefresh, expires_at: Date.now() + t.expires_in * 1000 };
}

async function refresh(o: OAuth) {
  const next = await token(
    { grant_type: 'refresh_token', refresh_token: o.refresh_token, client_id: (await get<string>('clientId')) ?? '' },
    o.refresh_token,
  ).catch(async (e) => {
    await store.remove('oauth'); // refresh token expired (30 days): sign in again
    throw new Error(`ChatGPT session expired, sign in again (${e.message})`);
  });
  await store.set({ oauth: next });
  return next;
}

async function onCallback(tabId: number, url: string) {
  const u = new URL(url);
  const pending = await get<{ verifier: string; state: string }>('pending');
  if (!pending || u.searchParams.get('state') !== pending.state) return;
  await store.remove('pending');
  browser.tabs.remove(tabId);
  try {
    const err = u.searchParams.get('error');
    if (err) throw new Error(u.searchParams.get('error_description') ?? err);
    const old = await get<string>('clientId');
    const clientId = u.searchParams.get('client_id') ?? old;
    if (!clientId) throw new Error('No client_id in callback');
    if (old && clientId !== old) throw new Error('Callback client_id does not match the saved one');
    const oauth = await token({
      grant_type: 'authorization_code',
      client_id: clientId,
      code: u.searchParams.get('code') ?? '',
      code_verifier: pending.verifier,
      redirect_uri: REDIRECT,
      resource: OPENAI,
    });
    await store.set({ clientId, oauth });
  } catch (e) {
    await store.set({ authError: (e as Error).message });
  }
}

export default defineBackground(() => {
  browser.tabs.onUpdated.addListener((tabId, change) => {
    if (change.url?.startsWith(REDIRECT)) onCallback(tabId, change.url);
  });

  const handlers: Record<string, (msg: any) => Promise<unknown>> = { find, translate, models, signin: signIn };
  browser.runtime.onMessage.addListener((msg: any, _sender, reply) => {
    const h = handlers[msg?.type];
    if (!h) return false;
    h(msg).then(reply, (e: Error) => reply({ error: e.message }));
    return true;
  });
});
