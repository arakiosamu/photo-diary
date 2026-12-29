import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pjoin, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { RelayClient } from '../src/relay';
import {
  COMMENTS_DATE, MAX_COMMENT_PHOTOS, commentPhotoDate, freeCommentSlots, mergeComments, parseCommentPhotoDate, parseComments,
  samePhotos, withComment, type CommentMap,
} from '../src/comments';
import { isYmd } from '../src/dates';
import { parseSlotDate, slotDate } from '../src/photoSlots';
import { commentPhotoName, makeBackupParts, readBackupAll } from '../src/backup';
import * as cli from '../scripts/put-comment.mjs';
import { GasSandbox } from './gasSandbox';
import { jpegWithExif, hasExif, jpegWithMeta } from '../e2e/helpers';

const URL_ = 'https://script.google.com/macros/s/TEST/exec';

function setup() {
  const gas = new GasSandbox();
  const relay = new RelayClient({ url: URL_, token: gas.token }, gas.fetch);
  const env = { PHOTO_DIARY_RELAY_URL: URL_, PHOTO_DIARY_RELAY_TOKEN: gas.token };
  return { gas, relay, env, cliRelay: { url: URL_, token: gas.token } };
}

function join(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** 1年分（うるう年）の日付 */
function allDays(year = 2028): string[] {
  const out: string[] = [];
  for (let d = new Date(Date.UTC(year, 0, 1)); d.getUTCFullYear() === year; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

const jpg = (w: number, h: number, o = 1) => new Uint8Array(jpegWithExif(w, h, o));

/** 小さな PNG（半透明あり） */
function png(w: number, h: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * (w * 4 + 1) + 1 + x * 4; raw[i] = 0; raw[i + 1] = 0; raw[i + 2] = 200; raw[i + 3] = x < w / 2 ? 255 : 0; }
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

describe('コメントの写真の置き場（暦にない日付）', () => {
  it('1年の全部の日・4つの置き場で、行き来でき、本当の日付・日記の2〜4枚目の置き場・コメントの置き場と重ならない', () => {
    const taken = new Set<string>([COMMENTS_DATE]);
    for (const d of allDays()) { taken.add(d); for (const s of [2, 3, 4]) taken.add(slotDate(d, s)); }
    const mine = new Set<string>();
    for (const d of allDays()) {
      for (let s = 1; s <= MAX_COMMENT_PHOTOS; s++) {
        const p = commentPhotoDate(d, s);
        expect(p).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(isYmd(p)).toBe(false);
        expect(taken.has(p), p).toBe(false);
        expect(mine.has(p), p).toBe(false);
        mine.add(p);
        expect(parseCommentPhotoDate(p)).toEqual({ date: d, slot: s });
        // 日記の写真の置き場とは見分けられる
        expect(parseSlotDate(p)).toBeNull();
        // ボットのスクリプトも同じ日付を使う
        expect(cli.commentPhotoDate(d, s)).toBe(p);
      }
      expect(parseCommentPhotoDate(d)).toBeNull();
      for (const s of [2, 3, 4]) expect(parseCommentPhotoDate(slotDate(d, s))).toBeNull();
    }
    expect(commentPhotoDate('2026-03-15', 1)).toBe('2026-75-15');
    expect(commentPhotoDate('2026-03-15', 2)).toBe('2026-75-55');
    expect(commentPhotoDate('2026-12-31', 4)).toBe('2026-96-71');
    expect(parseCommentPhotoDate(COMMENTS_DATE)).toBeNull();
    expect(parseCommentPhotoDate('2026-74-30')).toBeNull(); // 2月30日
    expect(() => commentPhotoDate('2026-03-15', 5)).toThrow();
  });
  it('新しい写真は、今の JSON が指していない置き場を先に使う。4枚を超えると断る', () => {
    expect(freeCommentSlots([], [], 2)).toEqual([1, 2]);
    expect(freeCommentSlots([2], [1, 2], 2)).toEqual([3, 4]);
    expect(freeCommentSlots([2], [1, 2], 3)).toEqual([3, 4, 1]);
    expect(() => freeCommentSlots([1, 2, 3], [1, 2, 3], 2)).toThrow(/4枚/);
  });
});

describe('コメントの形（写真つき）', () => {
  const P = [{ slot: 1, width: 800, height: 600 }, { slot: 3, width: 600, height: 800 }];
  it('文面だけ書き換えても写真は残る。写真だけのコメントもある。文面も写真もなくなれば消える', () => {
    let m: CommentMap = withComment(new Map(), '2026-12-27', 'はじめ', new Date(), P);
    m = withComment(m, '2026-12-27', '書き直した');
    expect(m.get('2026-12-27')).toMatchObject({ text: '書き直した', photos: P });
    m = withComment(m, '2026-12-27', '');
    expect(m.get('2026-12-27')).toMatchObject({ text: '', photos: P });
    m = withComment(m, '2026-12-27', '', new Date(), []);
    expect(m.has('2026-12-27')).toBe(false);
    expect(() => withComment(new Map(), '2026-12-27', 'x', new Date(), [...P, ...P, P[0]])).toThrow(/4枚/);
  });
  it('読む: 写真だけの日も読み、形の違う写真の情報・同じ置き場の2つ目は落とす', () => {
    const got = parseComments({ comments: {
      '2026-12-01': { text: '', photos: [{ slot: 2, width: 10, height: 20 }, { slot: 2, width: 1, height: 1 }, { slot: 9 }, 'x'] },
      '2026-12-02': { text: '', photos: [] },
    } });
    expect([...got]).toEqual([['2026-12-01', { text: '', updatedAt: '', photos: [{ slot: 2, width: 10, height: 20 }] }]]);
    expect(samePhotos(P, P.map((p) => ({ ...p })))).toBe(true);
    expect(samePhotos(P, [P[0]])).toBe(false);
    expect(samePhotos(undefined, [])).toBe(true);
  });
  it('復元で合わせる: 変わった日を返す。写真の枚数が違えば、上書きの時は変わったとみなす', () => {
    const base: CommentMap = new Map([['2026-12-01', { text: 'a', updatedAt: '', photos: [P[0]] }]]);
    const inc: CommentMap = new Map([['2026-12-01', { text: 'a', updatedAt: '', photos: P }], ['2026-12-02', { text: '', updatedAt: '', photos: [P[0]] }]]);
    expect(mergeComments(base, inc, false).dates).toEqual(['2026-12-02']);
    expect(mergeComments(base, inc, true).dates).toEqual(['2026-12-01', '2026-12-02']);
  });
});

describe('中継（gas/Code.gs をそのまま）でのコメントの写真', () => {
  it('写真は置き場に1枚ずつ置き、日記の一覧に出ない。開いた時に1枚ずつ読める。外した置き場はゴミ箱へ', async () => {
    const { gas, relay } = setup();
    await relay.saveDay({ date: '2026-12-27', text: '雪だるま' });
    const a = jpg(40, 30);
    const b = jpg(30, 40);
    const s1 = await relay.storeCommentPhotos('2026-12-27', [
      { blob: new Blob([a as BlobPart], { type: 'image/jpeg' }), width: 40, height: 30 },
      { blob: new Blob([b as BlobPart], { type: 'image/jpeg' }), width: 30, height: 40 },
    ]);
    expect(s1).toEqual({ photos: [{ slot: 1, width: 40, height: 30 }, { slot: 2, width: 30, height: 40 }], remove: [] });
    await relay.saveComments(withComment(new Map(), '2026-12-27', 'みたよ', new Date(), s1.photos));
    expect(gas.file('2026-84-27.jpg')).toBeTruthy();
    expect(gas.file('2026-84-67.jpg')).toBeTruthy();
    expect([...(await relay.listDays()).keys()]).toEqual(['2026-12-27']);
    const c = (await relay.getComments()).get('2026-12-27')!;
    expect(c.photos).toEqual(s1.photos);
    expect(await relay.getCommentPhoto('2026-12-27', 2)).toEqual(b);
    expect(await relay.getCommentPhoto('2026-12-27', 3)).toBeNull();
    // 日記の JSON・写真には混ざらない
    const day = await relay.getDay('2026-12-27');
    expect(day!.photos).toHaveLength(0);
    // 1枚目を外して、新しい1枚を足す: 新しい写真は今使っていない置き場（3）へ。外した置き場（1）は保存のあとで消す
    const s2 = await relay.storeCommentPhotos('2026-12-27', [c.photos![1], { blob: new Blob([a as BlobPart], { type: 'image/jpeg' }), width: 40, height: 30 }], c.photos);
    expect(s2).toEqual({ photos: [{ slot: 2, width: 30, height: 40 }, { slot: 3, width: 40, height: 30 }], remove: [1] });
    expect(gas.file('2026-84-27.jpg')).toBeTruthy();
    await relay.saveComments(withComment(await relay.getComments(), '2026-12-27', 'みたよ', new Date(), s2.photos));
    await relay.deleteCommentPhotos('2026-12-27', s2.remove);
    expect(gas.file('2026-84-27.jpg')).toBeUndefined();
    expect(gas.file('2026-96-27.jpg')).toBeTruthy();
    expect([...(await relay.listDays()).keys()]).toEqual(['2026-12-27']);
  });
});

describe('ボットのスクリプトで写真を付ける・外す（scripts/put-comment.mjs）', () => {
  it('--image を2回: 向きを直して縮めた JPEG（EXIF なし）を置く。文面だけ書き換えても写真は消えない。--remove-images で外す', async () => {
    const { gas, relay, env } = setup();
    const files: Record<string, Uint8Array> = {
      'big.jpg': new Uint8Array(jpegWithMeta(3200, 2400, { orientation: 6, gps: true })),
      'small.png': png(60, 40),
    };
    const logs: string[] = [];
    const opts = { env, fetchImpl: gas.fetch, log: (s: string) => logs.push(s), readBytes: (p: string) => files[p] };
    await cli.main(['--date', '2026-12-27', '--text', 'みてね', '--image', 'big.jpg', '--image', 'small.png'], opts);
    expect(logs.at(-1)).toBe('2026-12-27 のコメントを保存しました（3字、写真2枚）。');
    let c = (await relay.getComments()).get('2026-12-27')!;
    // 縦向き（Orientation 6）の 3200×2400 → 長辺 1600 の 1200×1600
    expect(c.photos).toEqual([{ slot: 1, width: 1200, height: 1600 }, { slot: 2, width: 60, height: 40 }]);
    const big = (await relay.getCommentPhoto('2026-12-27', 1))!;
    expect(hasExif(big)).toBe(false);
    const dec = jpeg.decode(big);
    expect([dec.width, dec.height]).toEqual([1200, 1600]);
    // PNG の透明なところは白
    const p2 = jpeg.decode((await relay.getCommentPhoto('2026-12-27', 2))!);
    const px = (x: number) => [...p2.data.subarray((20 * 60 + x) * 4, (20 * 60 + x) * 4 + 3)];
    expect(px(50).every((v) => v > 240)).toBe(true);
    expect(px(5)[2]).toBeGreaterThan(150);

    // 文面だけ書き換える: 写真はそのまま
    await cli.main(['--date', '2026-12-27', '--text', '書き直したよ'], opts);
    c = (await relay.getComments()).get('2026-12-27')!;
    expect(c.text).toBe('書き直したよ');
    expect(c.photos).toHaveLength(2);
    // 写真だけ足す: 文面はそのまま
    await cli.main(['--date', '2026-12-27', '--image', 'small.png'], opts);
    c = (await relay.getComments()).get('2026-12-27')!;
    expect(c.text).toBe('書き直したよ');
    expect(c.photos!.map((p) => p.slot)).toEqual([1, 2, 3]);
    // 4枚を超えると、何も書き込まずに断る
    const saves = gas.calls.filter((x) => x.action === 'save').length;
    await expect(cli.main(['--date', '2026-12-27', '--image', 'small.png', '--image', 'small.png'], opts)).rejects.toThrow(/4枚まで/);
    expect(gas.calls.filter((x) => x.action === 'save').length).toBe(saves);
    // --show
    await cli.main(['--date', '2026-12-27', '--show'], opts);
    expect(logs.at(-1)).toBe('書き直したよ\n（写真3枚）');
    // 入れ替える（--remove-images と --image）
    await cli.main(['--date', '2026-12-27', '--remove-images', '--image', 'small.png'], opts);
    c = (await relay.getComments()).get('2026-12-27')!;
    expect(c.photos).toEqual([{ slot: 4, width: 60, height: 40 }]);
    expect(['2026-84-27', '2026-84-67', '2026-96-27'].map((d) => gas.file(`${d}.jpg`))).toEqual([undefined, undefined, undefined]);
    // 外す: 文面は残る
    await cli.main(['--date', '2026-12-27', '--remove-images'], opts);
    c = (await relay.getComments()).get('2026-12-27')!;
    expect(c).toMatchObject({ text: '書き直したよ' });
    expect(c.photos).toBeUndefined();
    expect(gas.file('2026-96-67.jpg')).toBeUndefined();
    // 写真だけのコメント → --delete で写真ごと消す
    await cli.main(['--date', '2026-12-28', '--image', 'small.png'], opts);
    expect((await relay.getComments()).get('2026-12-28')).toMatchObject({ text: '', photos: [{ slot: 1 }] });
    await cli.main(['--date', '2026-12-28', '--delete'], opts);
    expect((await relay.getComments()).has('2026-12-28')).toBe(false);
    expect(gas.file('2026-84-28.jpg')).toBeUndefined();
    expect(gas.files.filter((f) => !f.trashed && /^2026-(7[3-9]|8\d|9[0-6])-/.test(f.name))).toEqual([]);
    expect((await relay.listDays()).size).toBe(0);
  });
  it('向きの直し方: 8つの向きで、元の左上（赤）が正しいところに来る', async () => {
    // jpegWithExif は左上が赤・右上が緑・下が青。向きを直した後の、赤い角の位置
    const where: Record<number, string> = { 1: 'tl', 2: 'tr', 3: 'br', 4: 'bl', 5: 'tl', 6: 'tr', 7: 'br', 8: 'bl' };
    for (let o = 1; o <= 8; o++) {
      const r = await cli.processImage(jpg(80, 40, o));
      expect([r.width, r.height]).toEqual(o >= 5 ? [40, 80] : [80, 40]);
      const d = jpeg.decode(r.bytes);
      const red = (x: number, y: number) => { const i = (y * d.width + x) * 4; return d.data[i] > 150 && d.data[i + 2] < 120; };
      const corner = { tl: red(3, 3), tr: red(d.width - 4, 3), bl: red(3, d.height - 4), br: red(d.width - 4, d.height - 4) };
      expect(Object.entries(corner).filter(([, v]) => v).map(([k]) => k), `orientation ${o}`).toEqual([where[o]]);
      expect(cli.jpegOrientation(jpg(8, 8, o))).toBe(o);
    }
  });
  it('JPEG・PNG でないファイル（HEIC など）は、何も書き込まずに断る', async () => {
    const { gas, env } = setup();
    const opts = { env, fetchImpl: gas.fetch, log: () => {}, readBytes: () => new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]) };
    await expect(cli.main(['--date', '2026-12-27', '--text', 'x', '--image', 'a.heic'], opts)).rejects.toThrow(/a\.heic: 写真は JPEG か PNG/);
    expect(gas.calls.filter((c) => c.action === 'save')).toHaveLength(0);
    expect(() => cli.parseArgs(['--image', 'a', '--image', 'b', '--image', 'c', '--image', 'd', '--image', 'e'])).toThrow(/4回まで/);
    await expect(cli.main(['--date', '2026-12-27', '--delete', '--image', 'a.jpg'], opts)).rejects.toThrow(/一緒に/);
  });
  it('別名（シンボリックリンク）の通るパスから実行しても動く', () => {
    const real = realpathSync(resolve('scripts'));
    const dir = mkdtempSync(pjoin(tmpdir(), 'put-comment-'));
    try {
      const link = pjoin(dir, 'scripts-link');
      symlinkSync(real, link);
      const out = execFileSync(process.execPath, [pjoin(link, 'put-comment.mjs'), '--help'], { encoding: 'utf8' });
      expect(out).toMatch(/使い方/);
      // 中身も動く（環境変数がないので、書き込まずにエラーで終わる）
      let err = '';
      try {
        execFileSync(process.execPath, [pjoin(link, 'put-comment.mjs'), '--date', '2026-12-27', '--text', 'x'], { encoding: 'utf8', env: { PATH: process.env.PATH }, stdio: 'pipe' });
      } catch (e) {
        err = String((e as { stderr?: string }).stderr);
      }
      expect(err).toMatch(/PHOTO_DIARY_RELAY_URL/);
      expect(cli.isMain(pjoin(link, 'put-comment.mjs'), new URL(`file://${real}/put-comment.mjs`).href)).toBe(true);
      expect(cli.isMain(pjoin(dir, 'other.mjs'), new URL(`file://${real}/put-comment.mjs`).href)).toBe(false);
      expect(cli.isMain(undefined)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('バックアップ（ZIP）のコメントの写真', () => {
  it('comment-YYYY-MM-DD_N.jpg に並び順で入れ、読み戻す。前の版の ZIP には写真がない', async () => {
    const a = jpg(20, 10);
    const b = jpg(10, 20);
    const comments: CommentMap = new Map([
      ['2026-12-01', { text: 'みたよ', updatedAt: '', photos: [{ slot: 3, width: 20, height: 10 }, { slot: 1, width: 10, height: 20 }] }],
      ['2026-12-02', { text: '文字だけ', updatedAt: '' }],
    ]);
    const zip = join(makeBackupParts([], new Date(), comments, new Map([['2026-12-01', [a, b]]])));
    const got = await readBackupAll(zip);
    expect(got.comments.get('2026-12-01')!.photos).toHaveLength(2);
    const list = got.commentPhotos.get('2026-12-01')!;
    expect(await Promise.all(list.map((r) => r()))).toEqual([a, b]);
    expect(got.commentPhotos.has('2026-12-02')).toBe(false);
    expect(commentPhotoName('2026-12-01', 0)).toBe('comment-2026-12-01_1.jpg');
    // 日記の写真（YYYY-MM-DD.jpg）と取り違えない
    expect(got.days).toEqual([]);
  });
});
