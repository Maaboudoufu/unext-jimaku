import { decode } from '@/lib/core';

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const msg = (s: string) => ($('msg').textContent = s);
const KEYS = ['jimakuKey', 'osKey', 'openaiKey'];
const send = (m: object) => browser.runtime.sendMessage(m);

let linked = false; // Codex account linked
let linking = false; // a device code is shown and we're polling
let polling: number | undefined; // setInterval id while a code is shown
let offered: any[] = []; // the account's models, from the last status
let st: any; // last status answer, for the model/effort pickers

async function call(p: Promise<any>) {
  try {
    const r = await p;
    if (r?.error) throw new Error(r.error);
    return r;
  } catch (e) {
    msg((e as Error).message);
  }
}

/** Render the Codex section: linked, linking (code shown), or not linked. */
function render() {
  const status = $('codex-status');
  status.textContent = linked ? 'Codex' : linking ? 'Waiting…' : 'Not linked';
  status.classList.toggle('on', linked);
  $('unlink').hidden = !linked;
  $('link-row').hidden = linked || linking;
  $('signling').hidden = !linking;
  $('codex-hint').textContent = linked
    ? 'Translations use your ChatGPT account.'
    : 'Translator' in globalThis
      ? 'Without a link, Chrome’s translator is used.'
      : 'Link your ChatGPT account or add an OpenAI key to get English.';
}

/** Poll the device code until it's entered or expires, like nagare's CodexLink. */
function startPoll(interval: number) {
  stopPoll();
  $('codex-error').hidden = true;
  $('codex-wait').hidden = false;
  polling = window.setInterval(async () => {
    const r = await call(send({ type: 'poll' }));
    if (!r) return; // network error: keep the code up
    if (r.linked) {
      stopPoll();
      linked = true;
      await refresh();
      msg('Codex account linked.');
    } else if (r.expired) {
      stopPoll();
      await refresh();
      msg('The code expired. Start again.');
    }
  }, Math.max(interval, 3) * 1000);
}

function stopPoll() {
  if (polling) window.clearInterval(polling);
  polling = undefined;
  linking = false;
}

/** Model and effort pickers, from the account's models. */
function renderModel() {
  const sel = $<HTMLSelectElement>('codexModel');
  const effort = $<HTMLElement>('effort');
  if (!offered.length) {
    sel.replaceChildren(new Option('Not linked', ''));
    effort.replaceChildren();
    return;
  }
  const cur = offered.find((m) => m.slug === (st.settings?.codexModel ?? '')) ?? offered[0];
  sel.replaceChildren(...offered.map((m) => new Option(m.name, m.slug, false, m.slug === cur.slug)));
  const pick = offered.find((m) => m.slug === sel.value) ?? cur;
  effort.replaceChildren(
    ...pick.efforts.map((e: string) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'codex-effort';
      input.value = e;
      input.checked = e === (st.settings?.codexEffort ?? pick.effort);
      label.append(input, document.createTextNode(e));
      return label;
    }),
  );
  sel.onchange = () => renderModel();
}

async function refresh() {
  st = (await call(send({ type: 'status' }))) ?? {};
  linked = !!st.linked;
  offered = st.models ?? [];
  render();
  renderModel();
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

  await refresh();

  $('link').onclick = async () => {
    const r = await call(send({ type: 'signin' }));
    if (!r?.code) return;
    linking = true;
    render();
    $<HTMLElement>('usercode').textContent = r.code;
    startPoll(r.interval ?? 5);
  };
  $('open-link').onclick = () => browser.tabs.create({ url: 'https://auth.openai.com/codex/device' });
  $('unlink').onclick = async () => {
    await call(send({ type: 'unlink' }));
    stopPoll();
    await refresh();
  };
  $('save').onclick = async () => {
    await browser.storage.local.set(Object.fromEntries(KEYS.map((k) => [k, $(k).value.trim()])));
    const codexSettings = { codexModel: $<HTMLSelectElement>('codexModel').value, codexEffort: ($('effort').querySelector('input:checked') as HTMLInputElement)?.value };
    await call(send({ type: 'settings', codexSettings }));
    msg('Saved.');
  };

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
    (en && en === jp ? `English ready for all ${en} lines` : en ? `${en} English lines ready` : jp ? `${jp} Japanese lines, no English yet` : '');
  $('epStatus').classList.toggle('error', /^(Jimaku for U-NEXT:|No captions)/.test(state.status ?? ''));
  $('epStatus').classList.toggle('ok', !state.status && !!en);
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