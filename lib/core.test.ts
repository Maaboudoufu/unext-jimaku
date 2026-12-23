import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bestEntry, epNumber, matchByName, norm, parseNumbered, parseSubs, splitEpisode, sseText, textAt, titleQueries } from './core.ts';
import { choose, keep, model, NotLinked } from './codex.ts';

test('srt', () => {
  const c = parseSubs('1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>こんにちは</i>\r\n世界\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\nやあ\r\n');
  assert.deepEqual(c, [
    { start: 1.5, end: 3, text: 'こんにちは\n世界' },
    { start: 4, end: 5, text: 'やあ' },
  ]);
  assert.equal(textAt(c, 2), 'こんにちは\n世界');
  assert.equal(textAt(c, 3.5), '');
});

test('vtt', () => {
  assert.deepEqual(parseSubs('WEBVTT\n\n00:01.000 --> 00:02.250 line:90%\nhi\n'), [{ start: 1, end: 2.25, text: 'hi' }]);
});

test('ass', () => {
  const ass = `[Script Info]
[V4+ Styles]
Format: Name, Fontname
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:02.50,0:00:04.00,Default,,0,0,0,,{\\an8}待って、\\Nまだ
Dialogue: 0,0:00:01.00,0:00:02.00,Sign,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}
Comment: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,ignored`;
  assert.deepEqual(parseSubs(ass), [{ start: 2.5, end: 4, text: '待って、\nまだ' }]);
});

test('epNumber', () => {
  assert.equal(epNumber('第１２話'), 12);
  assert.equal(epNumber('#03'), 3);
  assert.equal(epNumber('最終話'), undefined);
  assert.equal(epNumber('第一話'), 1);
  assert.equal(epNumber('第十話'), 10);
  assert.equal(epNumber('第十二話'), 12);
  assert.equal(epNumber('第二十話'), 20);
});

test('parseNumbered', () => {
  assert.deepEqual(parseNumbered('1\tHello\n3. Bye\njunk\n9\tout of range', 3), ['Hello', '', 'Bye']);
});

test('sseText', () => {
  const body = [
    'event: response.output_text.delta',
    'data: {"type":"response.output_text.delta","delta":"1\\tHi"}',
    '',
    'data: {"type":"response.output_text.delta","delta":" there"}',
    'data: {"type":"response.completed"}',
  ].join('\n');
  assert.equal(sseText(body), '1\tHi there');
  assert.throws(() => sseText('data: {"type":"response.failed","response":{"error":{"message":"nope"}}}'), /nope/);
});

test('episode matching (real jimaku names for U-NEXT #28 = S02E01)', () => {
  assert.deepEqual(splitEpisode('#28 アイさん夜桜家へ/ミニ凶一郎'), { ep: 28, name: 'アイさん夜桜家へ/ミニ凶一郎' });
  assert.deepEqual(splitEpisode('第１話'), { ep: 1, name: '' });
  const files = [
    { name: '[NanakoRaws] Yozakura-san Chi no Daisakusen S02E01 (BS4 4K 2160p HEVC AAC).ass' },
    { name: '夜桜さんちの大作戦.S02E02.勝ち組と負け組.WEBRip.Amazon.ja-jp[sdh].srt' },
    { name: '夜桜さんちの大作戦.S02E01.アイさん夜桜家へ_ミニ凶一郎.WEBRip.Amazon.ja-jp[sdh].srt' },
  ];
  assert.equal(matchByName(files, 'アイさん夜桜家へ/ミニ凶一郎'), files[2]);
  assert.equal(matchByName(files, ''), undefined);
});

test('VIVANT: U-NEXT "VIVANT(2023)" + "第一話 …" → jimaku entry and file', () => {
  assert.deepEqual(titleQueries('VIVANT(2023)'), ['VIVANT(2023)', 'VIVANT']);
  assert.deepEqual(titleQueries('夜桜さんちの大作戦 第2期'), ['夜桜さんちの大作戦 第2期']);
  const entries = [
    { name: 'CHINGGIS-VIVANT THE ORIGIN STORY-' },
    { name: 'Vivant', japanese_name: 'VIVANT' },
  ];
  assert.equal(bestEntry(entries, 'VIVANT'), entries[1]);
  assert.equal(bestEntry(entries, 'nothing'), entries[0]);
  const { ep, name } = splitEpisode('第一話 日本から世界へ翔る大冒険が始まる！');
  assert.equal(ep, 1);
  const files = [
    { name: 'VIVANT.S01E02.第二話.裏切りと別れ...明かされるヴィヴァンの意味.WEBRip.Netflix.ja[cc].srt' },
    { name: 'VIVANT.S01E01.第一話.日本から世界へ翔る大冒険が始まる!.WEBRip.Netflix.ja[cc].srt' },
  ];
  assert.equal(matchByName(files, name), files[1]);
});

test('codex token merge, account id and effort choice', () => {
  const jwt = (c: any) => 'h.' + Buffer.from(JSON.stringify(c)).toString('base64url') + '.s';
  const tok = keep(null, {
    id_token: jwt({ email: 'a@b.c', 'https://api.openai.com/auth': { chatgpt_account_id: 'acc' } }),
    access_token: jwt({ exp: 1 }),
    refresh_token: 'r1',
  });
  assert.equal(tok.account_id, 'acc');
  assert.equal(keep(tok, { access_token: 'new' }).refresh_token, 'r1'); // a refresh leaves some out
  const offered = [
    model({ slug: 'big', supported_reasoning_levels: [{ effort: 'high' }], default_reasoning_level: 'high' }),
    model({ slug: 'small', supported_reasoning_levels: ['low', 'medium'], default_reasoning_level: 'medium' }),
  ];
  assert.deepEqual(choose(offered, 'small', 'low'), ['small', 'low']);
  assert.deepEqual(choose(offered, 'small', 'high'), ['small', 'medium']); // not offered: its default
  assert.deepEqual(choose(offered, 'made-up', undefined), ['big', 'high']); // not offered: the first one
});

test('srt override tags and zero-width spaces', () => {
  const [c] = parseSubs('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}だから\n中央アジアの—\n');
  assert.equal(c.text, 'だから\n中央アジアの—');
  assert.equal(norm('\u200b\u200bだから 中央ｱｼﾞｱの'), norm('だから中央アジアの'));
});
