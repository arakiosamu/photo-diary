import { describe, expect, it, vi } from 'vitest';
import { RELAY_VERSION, TEXTS_VERSION, cardExcerpt, excerptMaybeCut, excerptOf, THUMBS_VERSION, RelayClient, RelayError, checkRelayUrl, clearRelaySettings, loadRelaySettings, saveRelaySettings } from '../src/relay';
import { readJpegSize } from '../src/exif';
import { GasSandbox } from './gasSandbox';

const URL_ = 'https://script.google.com/macros/s/TEST/exec';

function setup(opts: { token?: string } = {}) {
  const gas = new GasSandbox();
  const relay = new RelayClient({ url: URL_, token: opts.token ?? gas.token }, gas.fetch);
  return { gas, relay };
}

/** 幅 w・高さ h の SOF0 を持つ最小の JPEG */
function tinyJpeg(w: number, h: number, tag = 0): Blob {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, tag, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 1, 1, 0x11, 0, 0xff, 0xd9]);
  return new Blob([bytes], { type: 'image/jpeg' });
}

describe('中継（gas/Code.gs）を通した保存と読み込み', () => {
  it('ping で版を返す。合言葉が違えば unauthorized', async () => {
    const { relay, gas } = setup();
    expect(await relay.ping()).toBe(TEXTS_VERSION);
    expect(TEXTS_VERSION).toBeGreaterThan(THUMBS_VERSION);
    expect(THUMBS_VERSION).toBeGreaterThan(RELAY_VERSION);
    const wrong = new RelayClient({ url: URL_, token: 'wrong' }, gas.fetch);
    await expect(wrong.ping()).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(wrong.ping()).rejects.toThrow('合言葉が違います');
  });

  it('text/plain の POST で、合言葉と action を JSON で送り、リダイレクトをたどる', async () => {
    const { gas } = setup();
    const spy = vi.fn(gas.fetch);
    await new RelayClient({ url: URL_, token: gas.token }, spy).ping();
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe(URL_);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('text/plain;charset=utf-8');
    expect(init?.redirect).toBe('follow');
    expect(JSON.parse(init!.body as string)).toEqual({ token: gas.token, action: 'ping' });
  });

  it('1日分を JSON と JPEG で保存し、一覧（文章の先頭つき）と読み込みができる', async () => {
    const { gas, relay } = setup();
    const text = '雪が降った。'.repeat(10);
    await relay.saveDay({ date: '2026-12-23', text, newPhoto: { blob: tinyJpeg(2400, 1800, 1), width: 2400, height: 1800, originalName: 'IMG_1.jpg', originalOrientation: 6 } });
    expect(gas.folders).toEqual(['写真日記']);
    const json = JSON.parse(new TextDecoder().decode(gas.file('2026-12-23.json')!.bytes));
    expect(json).toMatchObject({ app: 'photo-diary', date: '2026-12-23', text, photoMeta: { width: 2400, height: 1800, originalName: 'IMG_1.jpg' } });
    expect(json.photo).toBeUndefined();
    expect(gas.file('2026-12-23.jpg')!.bytes).toEqual(new Uint8Array(await tinyJpeg(2400, 1800, 1).arrayBuffer()));

    const days = await relay.listDays();
    expect([...days.keys()]).toEqual(['2026-12-23']);
    expect(days.get('2026-12-23')).toMatchObject({ hasPhoto: true, excerpt: text });

    const day = await relay.getDay('2026-12-23');
    expect(day!.entry.text).toBe(text);
    expect(day!.photo).toMatchObject({ width: 2400, height: 1800 });
    expect(await relay.getDay('2026-12-24')).toBeNull();
  });

  it('文章だけ直すと写真はそのまま。写真を差し替えると新しい写真が返る。写真を消せる', async () => {
    const { gas, relay } = setup();
    const first = await relay.saveDay({ date: '2026-12-23', text: 'はじめ', newPhoto: { blob: tinyJpeg(100, 80, 1), width: 100, height: 80 } });
    await relay.saveDay({ date: '2026-12-23', text: '直した', previous: first.entry });
    let day = await relay.getDay('2026-12-23');
    expect(day!.entry.text).toBe('直した');
    expect(day!.entry.createdAt).toBe(first.entry.createdAt);
    expect(day!.photo).toMatchObject({ width: 100, height: 80 });

    await relay.saveDay({ date: '2026-12-23', text: '直した', previous: day!.entry, newPhoto: { blob: tinyJpeg(300, 200, 2), width: 300, height: 200 } });
    day = await relay.getDay('2026-12-23');
    // 本物の DriveApp と同じくゴミ箱の古い写真も見える偽物で、新しい写真が返ること
    expect(gas.files.filter((f) => f.name === '2026-12-23.jpg')).toHaveLength(2);
    expect(day!.photo).toMatchObject({ width: 300, height: 200 });

    await relay.saveDay({ date: '2026-12-23', text: '写真なし', previous: day!.entry, removePhoto: true });
    day = await relay.getDay('2026-12-23');
    expect(day!.photo).toBeNull();
    expect(day!.entry.photoMeta).toBeNull();
    expect((await relay.listDays()).get('2026-12-23')!.hasPhoto).toBe(false);
  });

  it('削除するとゴミ箱に移り、一覧にも get にも出ない', async () => {
    const { gas, relay } = setup();
    await relay.saveDay({ date: '2026-12-22', text: '残す' });
    await relay.saveDay({ date: '2026-12-23', text: '消す', newPhoto: { blob: tinyJpeg(10, 10), width: 10, height: 10 } });
    await relay.deleteDay('2026-12-23');
    expect(gas.files.filter((f) => f.name.startsWith('2026-12-23')).every((f) => f.trashed)).toBe(true);
    expect([...(await relay.listDays()).keys()]).toEqual(['2026-12-22']);
    expect(await relay.getDay('2026-12-23')).toBeNull();
  });

  it('前の版（Drive API で直接保存していた頃）の JSON も読める。写真の大きさは JPEG から読む', async () => {
    const { gas, relay } = setup();
    gas.folders.push('写真日記');
    const old = { app: 'photo-diary', version: 1, date: '2026-12-01', text: '前の版', photo: { name: '2026-12-01.jpg', width: 1, height: 1 }, createdAt: 'c', updatedAt: 'u' };
    gas.files.push({ name: '2026-12-01.json', mimeType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify(old)), trashed: false, updated: new Date(), description: '前の版' });
    gas.files.push({ name: '2026-12-01.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array(await tinyJpeg(1600, 1200).arrayBuffer()), trashed: false, updated: new Date() });
    expect((await relay.listDays()).get('2026-12-01')).toMatchObject({ hasPhoto: true, excerpt: '前の版' });
    const day = await relay.getDay('2026-12-01');
    expect(day!.entry).toMatchObject({ text: '前の版', photoMeta: null, createdAt: 'c' });
    expect(day!.photo).toMatchObject({ width: 1600, height: 1200 });
  });

  it('中継の返事が JSON でない（URL の間違い・公開の設定もれ）時はわかる言葉で知らせる', async () => {
    const html = async () => new Response('<html>Sign in</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    const relay = new RelayClient({ url: URL_, token: 't' }, html as typeof fetch);
    await expect(relay.ping()).rejects.toMatchObject({ code: 'bad_response' });
    const offline = async () => { throw new TypeError('Failed to fetch'); };
    await expect(new RelayClient({ url: URL_, token: 't' }, offline as typeof fetch).listDays()).rejects.toBeInstanceOf(RelayError);
  });

  it('JPEG の大きさを読む', async () => {
    expect(readJpegSize(new Uint8Array(await tinyJpeg(2400, 1350).arrayBuffer()))).toEqual({ width: 2400, height: 1350 });
    expect(readJpegSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe('中継の設定', () => {
  it('端末に保存し、読み、消せる', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    expect(loadRelaySettings(storage)).toBeNull();
    saveRelaySettings({ url: ` ${URL_} `, token: 'abc' }, storage);
    expect(loadRelaySettings(storage)).toEqual({ url: URL_, token: 'abc' });
    clearRelaySettings(storage);
    expect(loadRelaySettings(storage)).toBeNull();
  });

  it('URL の形を確かめる', () => {
    expect(checkRelayUrl(URL_)).toBeNull();
    expect(checkRelayUrl('https://script.google.com/macros/s/TEST/dev')).toMatch('/exec');
    expect(checkRelayUrl('http://example.com/exec')).toMatch('https');
    expect(checkRelayUrl('こんにちは')).toMatch('形');
  });
});

describe('カレンダーのサムネイル（中継 version 3）', () => {
  it('写真と一緒に送った小さな写真を返し、写真を消すと消える。古い記録は null', async () => {
    const { relay, gas } = setup();
    await relay.saveDay({ date: '2026-12-01', text: 'a', newPhoto: { blob: tinyJpeg(2400, 1800), width: 2400, height: 1800, thumb: tinyJpeg(240, 180, 7) } });
    await relay.saveDay({ date: '2026-12-02', text: 'b', newPhoto: { blob: tinyJpeg(2400, 1800), width: 2400, height: 1800 } });
    await relay.saveDay({ date: '2026-12-03', text: 'c' });
    const t = await relay.thumbs(['2026-12-01', '2026-12-02', '2026-12-03']);
    expect(readJpegSize(t.get('2026-12-01')!)).toEqual({ width: 240, height: 180 });
    expect(t.get('2026-12-02')).toBeNull();
    expect(t.get('2026-12-03')).toBeNull();
    // 一覧にはサムネイルのファイルが混ざらない
    expect([...(await relay.listDays()).keys()]).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    await relay.saveDay({ date: '2026-12-01', text: 'a', removePhoto: true });
    expect(gas.file('2026-12-01.thumb.jpg')).toBeUndefined();
    expect((await relay.thumbs(['2026-12-01'])).get('2026-12-01')).toBeNull();
    await relay.saveDay({ date: '2026-12-02', text: 'b', newPhoto: { blob: tinyJpeg(100, 100), width: 100, height: 100, thumb: tinyJpeg(24, 24) } });
    await relay.deleteDay('2026-12-02');
    expect(gas.file('2026-12-02.thumb.jpg')).toBeUndefined();
  });
});

describe('日ごとのフォントの保存', () => {
  it('font を JSON に入れて読み戻す。入れなければ項目なし（前の版の JSON と同じ）', async () => {
    const { relay, gas } = setup();
    await relay.saveDay({ date: '2026-12-05', text: 'a', font: 'aiko' });
    expect((await relay.getDay('2026-12-05'))!.entry.font).toBe('aiko');
    expect(JSON.parse(new TextDecoder().decode(gas.file('2026-12-05.json')!.bytes)).font).toBe('aiko');
    // 一覧にもフォントが出る（説明欄の区切りのあと）。文章の先頭は区切りの前だけ
    expect((await relay.listDays()).get('2026-12-05')).toMatchObject({ excerpt: 'a', font: 'aiko' });
    await relay.saveDay({ date: '2026-12-05', text: 'b', font: null });
    expect((await relay.getDay('2026-12-05'))!.entry.font).toBeUndefined();
    expect((await relay.listDays()).get('2026-12-05')!.font).toBeUndefined();
    expect((await relay.listDays()).get('2026-12-05')!.excerpt).toBe('b');
  });
});

describe('一覧のカードの文章（100字まで、中継 version 4）', () => {
  it('説明欄に文章の先頭101字（Unicode の1字ずつ）を入れ、フォントは区切りのあとのまま', async () => {
    const { gas, relay } = setup();
    const text = 'あ😀'.repeat(60) + 'おわり';
    await relay.saveDay({ date: '2026-12-01', text, font: 'aiko' });
    const [head, font] = gas.file('2026-12-01.json')!.description!.split('\u001f');
    expect(Array.from(head)).toHaveLength(101);
    expect(head).toBe(Array.from(text).slice(0, 101).join(''));
    expect(font).toBe('aiko');
    const day = (await relay.listDays()).get('2026-12-01')!;
    expect(day).toMatchObject({ excerpt: head, font: 'aiko' });
    expect(excerptOf(text)).toBe(head);
  });

  it('カードには100字まで。超える分は「…」。先頭（101字）からでも全体からでも同じ。改行はそのまま', () => {
    const long = '一行目\n' + 'い'.repeat(150);
    expect(cardExcerpt(long)).toBe('一行目\n' + 'い'.repeat(96) + '…');
    expect(cardExcerpt(excerptOf(long))).toBe(cardExcerpt(long));
    const just = 'う'.repeat(100);
    expect(cardExcerpt(just)).toBe(just);
    expect(cardExcerpt(excerptOf(just))).toBe(just);
    expect(cardExcerpt('短い\n\n')).toBe('短い');
    // 絵文字の組は途中で切らない
    expect(cardExcerpt('え'.repeat(99) + '👨‍👩‍👧' + 'お')).toBe('え'.repeat(99) + '…');
  });

  it('前の版の中継の40字の先頭は、続きがあるかもしれないとわかる。texts で文章の全体を読める（写真は読まない）', async () => {
    const { gas, relay } = setup();
    const text = 'か'.repeat(120);
    await relay.saveDay({ date: '2026-12-02', text });
    await relay.saveDay({ date: '2026-12-03', text: '短い日' });
    // 前の版が書いた説明欄（40字）にする
    gas.file('2026-12-02.json')!.description = text.slice(0, 40);
    const days = await relay.listDays();
    expect(excerptMaybeCut(days.get('2026-12-02')!.excerpt)).toBe(true);
    expect(excerptMaybeCut(days.get('2026-12-03')!.excerpt)).toBe(false);
    const got = await relay.texts(['2026-12-02', '2026-12-03', '2026-12-04']);
    expect(got.get('2026-12-02')).toBe(text);
    expect(got.get('2026-12-03')).toBe('短い日');
    expect(got.get('2026-12-04')).toBeNull();
  });
});
