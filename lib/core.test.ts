import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bestEntry, decode, epNumber, findLine, isFilm, lags, namedAfter, norm, parseNumbered, parseSubs, splitEpisode, spanAt, sseText, textAt, titleQueries, uncaptioned } from './core.ts';
import { apiModels, choose, keep, model } from './codex.ts';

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
  assert.equal(namedAfter(files, 'アイさん夜桜家へ/ミニ凶一郎', '夜桜さんちの大作戦 第2期')[0], files[2]);
  assert.deepEqual(namedAfter(files, '', 'x'), []);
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
  assert.equal(namedAfter(files, name, 'VIVANT(2023)')[0], files[1]);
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

test('decode: UTF-8, UTF-16 with a BOM, Shift_JIS', () => {
  const buf = (...b: number[]) => new Uint8Array(b).buffer;
  assert.equal(decode(new TextEncoder().encode('\ufeff字幕').buffer as ArrayBuffer), '字幕');
  assert.equal(decode(buf(0xff, 0xfe, 0x57, 0x5b, 0x55, 0x5e)), '字幕');
  assert.equal(decode(buf(0xfe, 0xff, 0x5b, 0x57, 0x5e, 0x55)), '字幕');
  assert.equal(decode(buf(0x8e, 0x9a, 0x96, 0x8b)), '字幕');
});

test('api key models: text models only, no effort sent', () => {
  const list = apiModels(['whisper-1', 'text-embedding-3-small', 'gpt-4o-realtime-preview', 'gpt-image-1', 'gpt-4o', 'o3', 'gpt-5.5']);
  assert.deepEqual(list.map((m) => m.slug), ['gpt-4o', 'o3', 'gpt-5.5']);
  assert.deepEqual(choose(list, undefined, 'high'), ['gpt-5.5', '']);
});

test("findLine: U-NEXT's caption → jimaku's lines (VIVANT ep. 6)", () => {
  const cues = ['（乃木）はい', '必ず 見つけ出されてしまう', '君は ホントの僕を分かってない', '力になってくれます', '電話番号は この携帯…', '（Ｆ）怖いよ', '（乃木）当然だ', 'はい'].map(
    (text, i) => ({ start: i * 10, end: i * 10 + 5, text }),
  );
  assert.deepEqual(findLine(cues, '必ず 見つけだされてしまう', 14), [1, 2]); // other spelling
  assert.deepEqual(findLine(cues, '君は ほんとの僕を分かってない', 14), [2, 3]);
  assert.deepEqual(findLine(cues, '力になってくれます\n電話番号は この携帯…', 34), [3, 5]); // two lines in one
  assert.deepEqual(findLine(cues, '怖いよ\n＜当然だ＞', 54), [5, 7]);
  assert.deepEqual(findLine(cues, 'はい', 4), [0, 1]); // said twice: the nearer one
  assert.deepEqual(findLine(cues, 'はい', 66), [7, 8]);
  assert.deepEqual(findLine(cues, '力になってくれます', 900), [3, 4]); // same words, far off
  assert.equal(findLine(cues, '必ず 見つけだされてしまう', 900), undefined); // only similar, far off
  assert.equal(findLine(cues, '全く違う話です', 14), undefined);
});

test('episode names that match too much, films, half episodes', () => {
  const files = [{ name: '夜の名探偵 E01.srt' }, { name: '夜の名探偵 E02 決戦前夜.srt' }, { name: '夜の名探偵 E03 決戦.srt' }];
  assert.deepEqual(namedAfter(files, '名探偵', '夜の名探偵'), []);
  assert.deepEqual(namedAfter(files, '決戦', '夜の名探偵'), [files[1], files[2]]); // the episode number decides
  assert.equal(isFilm('カンフーハッスル', 'カンフーハッスル'), true);
  assert.equal(isFilm('スパイダーマン2(吹替)', 'スパイダーマン2'), true);
  assert.equal(isFilm('夜の名探偵', '特別編 前夜祭'), false);
  assert.equal(epNumber('#6.5'), undefined);
});

test('srt/vtt oddities', () => {
  const t = '00:00:01,000 --> 00:00:02,000';
  const texts = (s: string) => parseSubs(s).map((c) => c.text);
  assert.deepEqual(texts(`1\n${t}\nあ\n2\n${t}\nい\n`), ['あ', 'い']); // no blank line between cues
  assert.deepEqual(texts(`1\n${t}\n\nあ\n\n2\n${t}\n\n3\n${t}\n7\n`), ['あ', '7']); // empty first line, empty cue, a number as text
  assert.deepEqual(texts(`1\n${t}\n<当然だ>\n<i>え</i><c.x>っ</c><00:00:01.500>？\n`), ['<当然だ>\nえっ？']);
  assert.deepEqual(texts('WEBVTT\n\nintro\n00:01.000 --> 00:02.000\n&lrm;（男）A &amp;amp; B\n\nNOTE x\n\nid 2\n00:03.000 --> 00:04.000\nC\n'), ['（男）A &amp; B', 'C']);
});

test('lines without a caption (VIVANT ep. 6: nothing from 63.8 to 155.0)', () => {
  const track = [[60.8, 63.8], [63.8, 155], [155, 158.6]].map(([startTime, endTime]) => ({ startTime, endTime }));
  assert.deepEqual(spanAt(track, 80), [63.8, 155]);
  assert.deepEqual(spanAt(track, 63.8), [63.8, 155]);
  assert.deepEqual(spanAt([track[0], track[2]], 80), [63.8, 155]); // the same as a gap
  assert.deepEqual(spanAt([], 80), [0, Infinity]);
  const jp = [
    { start: 60, end: 64.5, text: '大冒険の物語である' }, // captioned: only its tail is in the stretch
    { start: 65, end: 68, text: '（アルバン）以上より' }, // foreign, not marked with 〈〉
    { start: 70, end: 72, text: '（拍手）' },
  ];
  const en = jp.map((c, i) => ({ ...c, text: `EN${i}` }));
  const at = (s: number) => uncaptioned(jp, en, s, 63.8, 155);
  assert.deepEqual([at(64), at(66), at(69), at(71)], ['', 'EN1', '', '']);
});

test('how much later a caption track runs, by its start times (VIVANT ep. 2 from 3070 s)', () => {
  // Tenths of a second since the one before. 3530 s is a long foreign scene, where only a few captions tell.
  const times = (s: string) => {
    let t = 0;
    return s.trim().split(/\s+/).map((d) => (t += Number(d)) / 10);
  };
  const starts = times(`
    30701 23 27 23 22 25 30 10 43 20 10 30 20 10 38 32 20 20 23 20 54 32 13 20 32 20 36 37 25 21 22 23 25 10 34 28
    20 27 36 22 42 23 33 24 21 20 49 22 36 40 37 20 20 30 35 30 28 20 29 33 23 33 32 30 32 26 20 27 40 20 27 22 36
    27 23 23 24 20 33 20 20 39 20 20 36 20 20 29 28 20 23 23 20 39 20 47 26 22 20 32 31 32 26 27 27 20 20 25 20 23
    30 29 51 33 32 22 20 56 22 22 22 21 39 33 260 20 277 20 278 20 67 20 1111 30 28 12 30 282 26 15 21 20 1346 24
    123 20 105 20 482 26 103 27 22 236 24 313 23 22 45 35 40 20 22 30 35 20 35 25 13 23 30 49 35 20 13 58 99 36`);
  const track = starts.map((startTime, i) => ({ startTime, endTime: starts[i + 1] ?? startTime + 2 }));
  const jp = times(`
    30520 18 21 14 24 28 26 22 21 49 35 32 28 33 36 33 17 29 20 69 47 18 54 32 23 16 13 11 25 21 33 21 30 5 29 20
    28 38 19 47 22 31 21 14 13 14 50 20 44 33 36 36 10 42 15 16 21 26 25 30 29 24 29 34 30 32 22 30 19 56 30 13 12
    33 10 17 25 24 27 14 13 20 40 38 42 35 18 22 28 36 26 36 16 40 19 49 26 21 26 36 58 22 41 23 29 29 38 36 23 55
    31 32 22 81 40 20 22 26 19 269 293 308 81 82 61 19 71 27 45 26 33 21 52 26 11 25 59 59 29 484 30 40 17 34 23
    30 48 31 34 98 37 31 944 31 42 33 27 26 241 149 123 502 131 23 260 335 23 23 49 35 37 16 22 39 28 19 36 37 26
    72 72 154 622`).map((start) => ({ start, end: 0, text: 'x' }));
  const found = lags(jp, track);
  const at = (t: number) => found.findLast(([from]) => from <= t)![1];
  assert.deepEqual([3200, 3530, 3800, 3950].map((t) => Math.round(at(t))), [13, 14, 16, 16]);
  assert.deepEqual(lags(jp.map((c) => ({ ...c, start: c.start * 1.07 - 230 })), track), []); // another video's
  assert.deepEqual(lags(jp, track.slice(0, 5)), []); // too few to tell
});
