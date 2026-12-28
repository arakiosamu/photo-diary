import { describe, expect, it } from 'vitest';
import { RelayClient } from '../src/relay';
import { COMMENTS_DATE, MAX_COMMENT_CHARS, commentsEntry, mergeComments, normalizeComment, parseComments, withComment, type CommentMap } from '../src/comments';
import { makeBackupParts, readBackup, readBackupAll } from '../src/backup';
import { makeZipParts } from '../src/zip';
import * as cli from '../scripts/put-comment.mjs';
import { GasSandbox } from './gasSandbox';
import type { DiaryEntryJson } from '../src/types';

const URL_ = 'https://script.google.com/macros/s/TEST/exec';
const MAMA = 'りょうちゃん、今日もがんばったね❤️\n\nあしたは雪かな？☃️';

function setup() {
  const gas = new GasSandbox();
  const relay = new RelayClient({ url: URL_, token: gas.token }, gas.fetch);
  return { gas, relay, cliRelay: { url: URL_, token: gas.token } };
}

function join(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

describe('ママからのコメントの形（src/comments.ts）', () => {
  it('改行・絵文字はそのまま。CRLF をそろえ、前後の空行だけ落とす', () => {
    expect(normalizeComment(`\r\n${MAMA.replace(/\n/g, '\r\n')}\r\n\r\n`)).toBe(MAMA);
    expect(normalizeComment('  字下げ\n  も残す  ')).toBe('  字下げ\n  も残す');
  });
  it('入れる・消す・形の違うものは読まない', () => {
    let m: CommentMap = new Map();
    m = withComment(m, '2026-12-27', MAMA, new Date('2026-12-27T12:00:00Z'));
    expect(m.get('2026-12-27')).toEqual({ text: MAMA, updatedAt: '2026-12-27T12:00:00.000Z' });
    expect(withComment(m, '2026-12-27', '  \n').has('2026-12-27')).toBe(false);
    expect(() => withComment(m, '2026-02-30', 'x')).toThrow(/日付/);
    expect(() => withComment(m, '2026-12-27', 'あ'.repeat(MAX_COMMENT_CHARS + 1))).toThrow(/長すぎ/);
    const parsed = parseComments({ comments: { '2026-12-01': 'ふるい形', '2026-12-02': { text: 'x', updatedAt: 'u' }, bad: 'x', '2026-12-03': 5, '2026-12-04': { text: '' } } });
    expect([...parsed]).toEqual([['2026-12-01', { text: 'ふるい形', updatedAt: '' }], ['2026-12-02', { text: 'x', updatedAt: 'u' }]]);
    expect(parseComments(null).size).toBe(0);
    expect(Object.keys(commentsEntry(new Map([['2026-12-02', { text: 'b', updatedAt: '' }], ['2026-12-01', { text: 'a', updatedAt: '' }]])).comments as object)).toEqual(['2026-12-01', '2026-12-02']);
  });
  it('復元で合わせる: とばすなら今あるコメントを残し、上書きなら ZIP の内容にする', () => {
    const base: CommentMap = new Map([['2026-12-01', { text: '今の', updatedAt: '' }]]);
    const inc: CommentMap = new Map([['2026-12-01', { text: 'ZIP', updatedAt: '' }], ['2026-12-02', { text: '新しい', updatedAt: '' }]]);
    const skip = mergeComments(base, inc, false);
    expect(skip.changed).toBe(1);
    expect(skip.map.get('2026-12-01')!.text).toBe('今の');
    const over = mergeComments(base, inc, true);
    expect(over.changed).toBe(2);
    expect(over.map.get('2026-12-01')!.text).toBe('ZIP');
  });
});

describe('中継（gas/Code.gs をそのまま）でのコメントの保存', () => {
  it('コメントは 0000-00-00.json に置き、日記の一覧には出ない。日記を上書きしてもコメントは消えない', async () => {
    const { gas, relay } = setup();
    await relay.saveDay({ date: '2026-12-27', text: '雪だるまを作った。' });
    await relay.saveComments(withComment(new Map(), '2026-12-27', MAMA));
    expect(gas.file(`${COMMENTS_DATE}.json`)).toBeTruthy();
    const days = await relay.listDays();
    expect([...days.keys()]).toEqual(['2026-12-27']);
    await relay.saveDay({ date: '2026-12-27', text: '書き直した。' });
    expect((await relay.getComments()).get('2026-12-27')!.text).toBe(MAMA);
    // 日記の JSON にはコメントが入らない（印刷の材料に混ざらない）
    const day = await relay.getDay('2026-12-27');
    expect(JSON.stringify(day!.entry)).not.toContain('りょうちゃん');
  });
  it('まだコメントがなければ空', async () => {
    const { relay } = setup();
    expect((await relay.getComments()).size).toBe(0);
  });
});

describe('ボットが入れるスクリプト（scripts/put-comment.mjs）', () => {
  it('日付と文面を渡すとドライブに保存し、ページ（RelayClient）から同じ文面で読める。ほかの日は変えない', async () => {
    const { gas, relay } = setup();
    await relay.saveComments(withComment(new Map(), '2026-12-26', '前の日のコメント'));
    const logs: string[] = [];
    const code = await cli.main(['--date', '2026-12-27', '--text-file', 'comment.txt'], {
      env: { PHOTO_DIARY_RELAY_URL: URL_, PHOTO_DIARY_RELAY_TOKEN: gas.token },
      fetchImpl: gas.fetch,
      readText: (p) => { expect(p).toBe('comment.txt'); return `${MAMA.replace(/\n/g, '\r\n')}\r\n`; },
      log: (s) => logs.push(s),
    });
    expect(code).toBe(0);
    expect(logs[0]).toMatch(/2026-12-27 のコメントを保存しました/);
    const got = await relay.getComments();
    expect(got.get('2026-12-27')!.text).toBe(MAMA);
    expect(got.get('2026-12-26')!.text).toBe('前の日のコメント');
    // 日記の一覧には出ない
    expect((await relay.listDays()).size).toBe(0);
    expect(cli.COMMENTS_DATE).toBe(COMMENTS_DATE);
    expect(cli.MAX_COMMENT_CHARS).toBe(MAX_COMMENT_CHARS);
  });
  it('--text・--show・--delete', async () => {
    const { gas, cliRelay } = setup();
    const env = { PHOTO_DIARY_RELAY_URL: URL_, PHOTO_DIARY_RELAY_TOKEN: gas.token };
    const logs: string[] = [];
    const run = (...a: string[]) => cli.main(a, { env, fetchImpl: gas.fetch, log: (s) => logs.push(s) });
    await run('--date', '2026-12-28', '--text', 'ありがとう😊');
    await run('--date', '2026-12-28', '--show');
    expect(logs.at(-1)).toBe('ありがとう😊');
    await run('--date', '2026-12-28', '--delete');
    expect(await cli.getComments(cliRelay, gas.fetch)).toEqual({});
  });
  it('間違いは書き込まずに断る（日付・空の文面・URL と合言葉なし・合言葉違い）', async () => {
    const { gas } = setup();
    const env = { PHOTO_DIARY_RELAY_URL: URL_, PHOTO_DIARY_RELAY_TOKEN: gas.token };
    const opts = { env, fetchImpl: gas.fetch, log: () => {} };
    await expect(cli.main(['--date', '2026-13-01', '--text', 'x'], opts)).rejects.toThrow(/--date/);
    await expect(cli.main(['--date', '2026-12-27', '--text', ' \n '], opts)).rejects.toThrow(/空/);
    await expect(cli.main(['--date', '2026-12-27'], opts)).rejects.toThrow(/--text-file/);
    await expect(cli.main(['--date', '2026-12-27', '--bogus'], opts)).rejects.toThrow(/知らないオプション/);
    await expect(cli.main(['--date', '2026-12-27', '--text', 'x'], { ...opts, env: {} })).rejects.toThrow(/PHOTO_DIARY_RELAY_URL/);
    await expect(cli.main(['--date', '2026-12-27', '--text', 'x'], { ...opts, env: { ...env, PHOTO_DIARY_RELAY_TOKEN: 'wrong' } })).rejects.toThrow(/合言葉が違います/);
    expect(gas.calls.filter((c) => c.action === 'save')).toHaveLength(0);
  });
  it('本物と同じく text/plain の POST で送る（プリフライトなし）', async () => {
    const { gas, cliRelay } = setup();
    const seen: RequestInit[] = [];
    const spy: typeof fetch = async (u, init) => { seen.push(init!); return gas.fetch(u, init); };
    await cli.putComment(cliRelay, '2026-12-27', 'x', { fetchImpl: spy });
    expect(seen.every((i) => i.method === 'POST' && (i.headers as Record<string, string>)['Content-Type'].startsWith('text/plain') && i.redirect === 'follow')).toBe(true);
    expect(seen.map((i) => JSON.parse(i.body as string).action)).toEqual(['get', 'save', 'get']);
  });
});

describe('バックアップ（ZIP）のコメント', () => {
  const entry = (date: string, text: string): DiaryEntryJson => ({ app: 'photo-diary', version: 1, date, text, photoMeta: null, createdAt: '', updatedAt: '2026-01-02T00:00:00Z' });
  it('comments.json に入れて、読み戻す。日記の JSON には入れない', async () => {
    const comments: CommentMap = new Map([['2026-12-01', { text: MAMA, updatedAt: '2026-12-01T00:00:00Z' }]]);
    const zip = join(makeBackupParts([{ date: '2026-12-01', entry: entry('2026-12-01', '一日目'), photo: null }], new Date(), comments));
    const got = await readBackupAll(zip);
    expect(got.days.map((d) => d.date)).toEqual(['2026-12-01']);
    expect(got.comments.get('2026-12-01')!.text).toBe(MAMA);
    expect(new TextDecoder().decode(zip)).not.toMatch(/"comment"/);
    // 前の版の読み方（readBackup）も変わらない
    expect((await readBackup(zip)).map((d) => d.date)).toEqual(['2026-12-01']);
  });
  it('コメントのない ZIP（前の版）はコメントなし。コメントだけの ZIP も読める', async () => {
    const old = join(makeBackupParts([{ date: '2026-12-01', entry: entry('2026-12-01', 'a'), photo: null }]));
    expect((await readBackupAll(old)).comments.size).toBe(0);
    const only = join(makeZipParts([{ name: 'photo-diary-backup/comments.json', data: new TextEncoder().encode(JSON.stringify({ comments: { '2026-12-03': 'x' } })) }]));
    const got = await readBackupAll(only);
    expect(got.days).toEqual([]);
    expect(got.comments.get('2026-12-03')!.text).toBe('x');
  });
});
