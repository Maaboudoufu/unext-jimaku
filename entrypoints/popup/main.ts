import { decode } from '@/lib/core';

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const msg = (s: string) => ($('msg').textContent = s);
const KEYS = ['jimakuKey', 'osKey', 'openaiKey', 'model'];

async function call(p: Promise<any>) {
  try {
    const r = await p;
    if (r?.error) throw new Error(r.error);
    return r;
  } catch (e) {
    msg((e as Error).message);
  }
}

async function main() {
  // Firefox MV3 leaves host permissions off until the user grants them.
  const origins = [...(browser.runtime.getManifest().host_permissions ?? []), 'https://video.unext.jp/*'];
  if (!(await browser.permissions.contains({ origins }))) {
    $('perm').hidden = false;
    $('grant').onclick = async () => {
      if (await browser.permissions.request({ origins })) msg('Granted. Reload the U-NEXT tab.'), ($('perm').hidden = true);
    };
  }
  const s = await browser.storage.local.get([...KEYS, 'oauth', 'authError']);
  for (const k of KEYS) $(k).value = (s[k] as string) ?? '';
  $('auth').textContent = s.oauth ? 'Signed in to ChatGPT' : s.authError ? `Sign-in failed: ${s.authError}` : 'Not connected';
  $('auth').classList.toggle('on', !!s.oauth);
  $('signout').hidden = !s.oauth;
  $('signin').hidden = !!s.oauth;
  $('authHint').textContent = s.oauth
    ? 'Translations use your ChatGPT account.'
    : 'Translator' in globalThis
      ? "Without sign-in, Chrome's translator is used."
      : 'Sign in or add an OpenAI key to get English.';
  ($('keysBox') as HTMLDetailsElement).open = !s.jimakuKey; // first run: show where the key goes

  $('save').onclick = async () => {
    await browser.storage.local.set(Object.fromEntries(KEYS.map((k) => [k, $(k).value.trim()])));
    msg('Keys saved.');
  };
  $('signin').onclick = () => call(browser.runtime.sendMessage({ type: 'signin' }));
  $('signout').onclick = async () => {
    await browser.storage.local.remove('oauth');
    location.reload();
  };
  $('loadModels').onclick = async () => {
    const list: string[] | undefined = await call(browser.runtime.sendMessage({ type: 'models' }));
    if (!list) return;
    $('models').replaceChildren(...list.map((m) => new Option(m, m)));
    msg(`${list.length} models. Click the Model box to choose.`);
  };

  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const toTab = (m: object) => browser.tabs.sendMessage(tab.id!, m);
  let st: any;
  try {
    st = await toTab({ type: 'state' });
  } catch {
    return; // not a U-NEXT tab
  }
  if (!st?.title) return;
  $('now').classList.remove('empty');
  const no = document.createElement('span');
  no.id = 'epNo';
  no.textContent = st.episode;
  $('ep').replaceChildren(st.title, no);
  const { jp, en } = st.cues;
  $('epStatus').textContent =
    st.status ||
    (en && en === jp ? `English ready for all ${en} lines` : en ? `${en} English lines ready` : jp ? `${jp} Japanese lines, no English yet` : '');
  $('epStatus').classList.toggle('error', /^(Jimaku for U-NEXT:|No captions)/.test(st.status ?? ''));
  $('epStatus').classList.toggle('ok', !st.status && !!en);
  $('epTools').hidden = false;
  const cands = $<HTMLSelectElement>('cands');
  cands.replaceChildren(...st.candidates.map((c: any) => new Option(c.name, c.id, false, c.id === st.entryId)));
  if (!st.candidates.length) cands.replaceChildren(new Option('No matches', ''));

  const run = async (m: object, label: string) => {
    msg(label);
    if (await call(toTab(m))) window.close();
  };
  cands.onchange = () => cands.value && run({ type: 'pick', entryId: Number(cands.value) }, 'Loading…');
  $('query').onkeydown = (e) => {
    const q = $('query').value.trim();
    if (e.key === 'Enter' && q) run({ type: 'search', query: q }, 'Searching…');
  };
  // Picking a file loads it straight away.
  $('file').onchange = async () => {
    const file = $('file').files?.[0];
    if (!file) return;
    $('fileName').firstChild!.textContent = file.name;
    const lang = $<HTMLSelectElement>('lang').value;
    run({ type: 'upload', lang, text: decode(await file.arrayBuffer()) }, lang === 'jp' ? 'Translating…' : 'Loading…');
  };
}

main();
