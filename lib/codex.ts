// Codex on the user's own ChatGPT account, ported from nagare's server/codex.py: OpenAI's Codex OAuth
// device-code flow (the one the Codex CLI uses), then the Codex backend API. No tools: it can't run commands
// or read files. Tokens never leave storage.local. Pure helpers, no extension APIs, so they can be tested.

export const ISSUER = 'https://auth.openai.com';
export const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'; // the Codex CLI's public OAuth client
export const DEVICE_URL = `${ISSUER}/codex/device`; // where the code is entered
export const BASE = 'https://chatgpt.com/backend-api/codex';
export const EFFORTS = ['low', 'medium', 'high'] as const; // when the account's model list doesn't say

export type Tokens = { id_token?: string; access_token: string; refresh_token?: string; account_id: string };
export type Pending = { device_auth_id: string; user_code: string; interval: number; expires: number };
export type Model = { slug: string; name: string; description: string; efforts: string[]; effort: string };

export class NotLinked extends Error {
  constructor() {
    super('Link your ChatGPT account or add an OpenAI API key in the extension popup');
  }
}

/** A JWT's payload, unverified: it came from OpenAI over TLS and is only read for display and expiry. */
export function claims(jwt?: string): Record<string, any> {
  try {
    const part = jwt!.split('.')[1];
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return {};
  }
}

/** Tokens from an OpenAI answer merged over what we had (a refresh may leave some out). */
export function keep(tokens: Tokens | null, got: any): Tokens {
  const t: any = { ...(tokens ?? {}) };
  for (const k of ['id_token', 'access_token', 'refresh_token']) if (got[k]) t[k] = got[k];
  const auth = claims(t.id_token)['https://api.openai.com/auth'] ?? {};
  t.account_id = auth.chatgpt_account_id ?? t.account_id ?? '';
  return t;
}

/** One entry of the account's model list, as the popup gets it. */
export function model(m: any): Model {
  const efforts = (m.supported_reasoning_levels ?? [])
    .map((e: any) => (typeof e === 'object' ? e.effort : e))
    .filter((e: any) => typeof e === 'string');
  return {
    slug: m.slug,
    name: m.display_name ?? m.slug,
    description: m.description ?? '',
    efforts: efforts.length ? efforts : [...EFFORTS],
    effort: m.default_reasoning_level ?? 'medium',
  };
}

/** api.openai.com's model list as the popup gets it: text models only (it also lists speech, image and embedding ones). */
export function apiModels(ids: string[]): Model[] {
  return ids
    .filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id) && !/audio|realtime|image|transcribe|tts|search|instruct/.test(id))
    .map((id) => ({ ...model({ slug: id }), efforts: [], effort: '' })); // the list doesn't say which take an effort, so send none
}

/** (model, effort) from the settings, if their account offers them; the defaults otherwise. */
export function choose(offered: Model[], modelSlug: string | undefined, effort: string | undefined): [string, string] {
  const m =
    offered.find((m) => m.slug === modelSlug) ??
    offered.find((m) => m.slug === 'gpt-5.5') ??
    offered[0];
  return [m.slug, effort && m.efforts.includes(effort) ? effort : m.effort];
}

/** The request body: no tools, store:false, streamed. The Codex backend only takes `input` as a list of messages. */
export function body(model: string, effort: string | undefined, instructions: string, prompt: string) {
  const input = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] }];
  const out: Record<string, unknown> = { model, instructions, input, store: false, stream: true };
  if (effort) out.reasoning = { effort };
  return out;
}
