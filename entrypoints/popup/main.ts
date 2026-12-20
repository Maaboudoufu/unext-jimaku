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
  $('auth').textContent = s.oauth ? 'Signed in.' : s.authError ? `Sign-in failed: ${s.authError}` : 'Not signed in.';
  $('signout').hidden = !s.oauth;

  $('save').onclick = async () => {
    await browser.storage.local.set(Object.fromEntries(KEYS.map((k) => [k, $(k).value.trim()])));
    msg('Saved.');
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
  $('ep').textContent = `${st.title} ${st.episode}`;
  $('epStatus').textContent = st.status || `${st.cues.jp} Japanese / ${st.cues.en} English lines loaded.`;
  $('epTools').hidden = false;
  const cands = $<HTMLSelectElement>('cands');
  cands.replaceChildren(...st.candidates.map((c: any) => new Option(c.name, c.id, false, c.id === st.entryId)));
  if (!st.candidates.length) cands.replaceChildren(new Option('No matches', ''));

  const run = async (m: object, label: string) => {
    msg(label);
    if (await call(toTab(m))) window.close();
  };
  $('pick').onclick = () => cands.value && run({ type: 'pick', entryId: Number(cands.value) }, 'Loading…');
  $('search').onclick = () => $('query').value.trim() && run({ type: 'search', query: $('query').value.trim() }, 'Searching…');
  $('upload').onclick = async () => {
    const file = $('file').files?.[0];
    if (!file) return msg('Choose a file first.');
    const lang = $<HTMLSelectElement>('lang').value;
    run({ type: 'upload', lang, text: decode(await file.arrayBuffer()) }, lang === 'jp' ? 'Translating…' : 'Loading…');
  };
}

main();
