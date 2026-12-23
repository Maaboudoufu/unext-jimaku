import { DEVICE_URL } from '@/lib/codex';
import { decode } from '@/lib/core';

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const msg = (s: string) => ($('msg').textContent = s);
const KEYS = ['jimakuKey', 'osKey', 'openaiKey'];
const send = (m: object) => browser.runtime.sendMessage(m);

let st: any = {}; // the background's last status answer

async function call(p: Promise<any>) {
  try {
    const r = await p;
    if (r?.error) throw new Error(r.error);
    return r;
  } catch (e) {
    msg((e as Error).message);
  }
}

/** The ChatGPT section: linked, linking (code shown), or not linked. */
function render() {
  const { linked, hasKey, code } = st;
  const status = $('codex-status');
  status.textContent = linked ? st.email || 'ChatGPT linked' : code ? 'Linking ChatGPT…' : 'ChatGPT not linked';
  status.classList.toggle('on', !!linked);
  $('unlink').hidden = !linked && !code;
  $('unlink').textContent = linked ? 'Unlink' : 'Cancel';
  $('link-row').hidden = linked || !!code;
  $('signling').hidden = linked || !code;
  $('usercode').textContent = code ?? '';
  $('codex-hint').textContent =
    st.authError ??
    (hasKey
      ? 'Translations use your OpenAI API key.'
      : linked
        ? 'Translations use your ChatGPT account.'
        : 'Translator' in globalThis
          ? 'Without a link, Chrome’s translator is used.'
          : 'Link your ChatGPT account or add an OpenAI key to get English.');
}

/** Model and effort pickers, from the models the account or key offers. */
function renderModel() {
  const sel = $<HTMLSelectElement>('codexModel');
  const offered: any[] = st.models ?? [];
  sel.replaceChildren(...offered.map((m) => new Option(m.name, m.slug, false, m.slug === st.model)));
  if (!offered.length) sel.replaceChildren(new Option('Link ChatGPT or add an OpenAI key', ''));
  const efforts = () => {
    const pick = offered.find((m) => m.slug === sel.value);
    const list: string[] = pick?.efforts ?? [];
    const cur = list.includes(st.effort) ? st.effort : pick?.effort;
    $('effort-row').hidden = !list.length;
    $('effort').replaceChildren(
      ...list.map((e) => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        Object.assign(input, { type: 'radio', name: 'codex-effort', value: e, checked: e === cur });
        label.append(input, e);
        return label;
      }),
    );
  };
  efforts();
  sel.onchange = efforts;
}

/** The background does the linking; while a code is shown, look every 2 s whether it's done. */
let timer: number | undefined;
async function refresh() {
  clearTimeout(timer);
  st = (await call(send({ type: 'status' }))) ?? {};
  render();
  if (st.code) timer = window.setTimeout(refresh, 2000);
  else renderModel();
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
  const s = await browser.storage.local.get(KEYS);
  for (const k of KEYS) $(k).value = (s[k] as string) ?? '';
  ($('keysBox') as HTMLDetailsElement).open = !s.jimakuKey; // first run: show where the key goes

  $('link').onclick = async () => {
    if (await call(send({ type: 'signin' }))) refresh();
  };
  $('open-link').onclick = async () => {
    await navigator.clipboard.writeText(st.code).catch(() => {}); // the popup, and the code in it, closes with the new tab
    browser.tabs.create({ url: DEVICE_URL });
  };
  $('unlink').onclick = async () => {
    await call(send({ type: 'unlink' }));
    refresh();
  };
  $('save').onclick = async () => {
    const codexModel = $<HTMLSelectElement>('codexModel').value;
    const codexEffort = document.querySelector<HTMLInputElement>('#effort input:checked')?.value;
    await browser.storage.local.set({
      ...Object.fromEntries(KEYS.map((k) => [k, $(k).value.trim()])),
      ...(codexModel && { codexSettings: { codexModel, codexEffort } }),
    });
    msg('Saved.');
    refresh();
  };
  refresh(); // not awaited: it asks OpenAI for models, and the rest of the popup shouldn't wait

  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const toTab = (m: object) => browser.tabs.sendMessage(tab.id!, m);
  let state: any;
  try {
    state = await toTab({ type: 'state' });
  } catch {
    return; // not a U-NEXT tab
  }
  if (!state?.title) return;
  $('now').classList.remove('empty');
  const no = document.createElement('span');
  no.id = 'epNo';
  no.textContent = state.episode;
  $('ep').replaceChildren(state.title, no);
  const { jp, en } = state.cues;
  $('epStatus').textContent =
    state.status ||
    (state.note && `Chrome's translator was used. ${state.note}`) ||
    (en && en === jp ? `English ready for all ${en} lines` : en ? `${en} English lines ready` : jp ? `${jp} Japanese lines, no English yet` : '');
  $('epStatus').classList.toggle('error', !!state.note || /^(Jimaku for U-NEXT:|No captions)/.test(state.status ?? ''));
  $('epStatus').classList.toggle('ok', !state.status && !state.note && !!en);
  $('epTools').hidden = false;
  const cands = $<HTMLSelectElement>('cands');
  cands.replaceChildren(...state.candidates.map((c: any) => new Option(c.name, c.id, false, c.id === state.entryId)));
  if (!state.candidates.length) cands.replaceChildren(new Option('No matches', ''));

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
