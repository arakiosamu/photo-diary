import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName } from 'pdf-lib';
import { layoutCandidates, layoutPhotos, PHOTO_GAP_MM, TEMPLATES, type Rect } from '../src/photoLayout';
import { parseSlotDate, photoMetas, planSlots, slotDate } from '../src/photoSlots';
import { DIARY, fitPhoto, mm, photoDpis, photoRects, TARGET_DPI } from '../src/layout';
import { RelayClient } from '../src/relay';
import { makeBackupParts, readBackupAll } from '../src/backup';
import { buildDiaryPdf, checkBook } from '../src/pdf';
import { printPhotos, type DiaryEntryJson, type PrintEntry } from '../src/types';
import { makePhoto } from '../scripts/sample-data';
import { GasSandbox } from './gasSandbox';
import { isYmd } from '../src/dates';

const L = { width: 2400, height: 1800 };
const P = { width: 1800, height: 2400 };
const S = { width: 2400, height: 2400 };
const W = DIARY.photo.w;

const inside = (r: Rect) => r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.width <= W + 1e-9 && r.y + r.height <= W + 1e-9;
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.width - 1e-6 && b.x < a.x + a.width - 1e-6 && a.y < b.y + b.height - 1e-6 && b.y < a.y + a.height - 1e-6;
/** 2つの写真の間のすき間（横か縦に並んでいる時） */
const gapBetween = (a: Rect, b: Rect) => Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), b.y - (a.y + a.height), a.y - (b.y + b.height));

describe('写真の並べ方（写真枠 118×118mm の中に1〜4枚）', () => {
  it('1枚は今までどおり（枠に収めて真ん中。fitPhoto と同じ大きさ）', () => {
    for (const s of [L, P, S, { width: 2400, height: 1000 }]) {
      const [r] = photoRects([s]);
      const f = fitPhoto(s.width, s.height);
      expect(mm(r.width)).toBeCloseTo(f.width, 6);
      expect(mm(r.height)).toBeCloseTo(f.height, 6);
      expect(r.x + r.width / 2).toBeCloseTo(W / 2, 6);
      expect(r.y + r.height / 2).toBeCloseTo(W / 2, 6);
    }
  });

  const mixes: Record<string, { width: number; height: number }[]> = {
    LL: [L, L], PP: [P, P], LP: [L, P], LLL: [L, L, L], PPP: [P, P, P], PLL: [P, L, L], LPL: [L, P, L],
    LLLL: [L, L, L, L], PPPP: [P, P, P, P], LPLP: [L, P, L, P], PLLL: [P, L, L, L], SSSS: [S, S, S, S],
  };

  it('どの候補も: 枠からはみ出さず、重ならず、写真の縦横比を保つ（切らない）。すき間は細く2mm', () => {
    for (const [k, sizes] of Object.entries(mixes)) {
      for (const c of layoutCandidates(sizes, W, W)) {
        c.rects.forEach((r, i) => {
          expect(inside(r), `${k} ${c.template.id} ${i}`).toBe(true);
          expect(r.width / r.height).toBeCloseTo(sizes[i].width / sizes[i].height, 6);
        });
        for (let i = 0; i < c.rects.length; i++) for (let j = i + 1; j < c.rects.length; j++) {
          expect(overlap(c.rects[i], c.rects[j]), `${k} ${c.template.id} ${i}-${j}`).toBe(false);
          // 重ならず、少なくとも 2mm 離れている
          expect(gapBetween(c.rects[i], c.rects[j])).toBeGreaterThanOrEqual(PHOTO_GAP_MM - 1e-6);
        }
        // まとまりは真ん中、枠の縦か横いっぱい
        const x0 = Math.min(...c.rects.map((r) => r.x)), x1 = Math.max(...c.rects.map((r) => r.x + r.width));
        const y0 = Math.min(...c.rects.map((r) => r.y)), y1 = Math.max(...c.rects.map((r) => r.y + r.height));
        expect((x0 + x1) / 2).toBeCloseTo(W / 2, 6);
        expect((y0 + y1) / 2).toBeCloseTo(W / 2, 6);
        expect(Math.max(x1 - x0, y1 - y0)).toBeCloseTo(W, 6);
      }
    }
  });

  it('写真の縦横に合わせて選ぶ: 横長2枚は上下、縦長2枚は左右、3枚は大1+小2、4枚は2×2', () => {
    const pick = (s: { width: number; height: number }[]) => layoutPhotos(s, W, W)!.template.id;
    expect(pick([L, L])).toBe('2-col');
    expect(pick([P, P])).toBe('2-row');
    expect(pick([L, L, L])).toBe('3-big-top');
    expect(pick([P, P, P])).toBe('3-big-left');
    expect(pick([P, L, L])).toBe('3-big-left');
    expect(pick([L, P, P])).toBe('3-big-top');
    expect(pick([L, L, L, L])).toMatch(/^4-grid/);
    expect(pick([P, P, P, P])).toMatch(/^4-grid/);
    expect(pick([L, P, L, P])).toMatch(/^4-grid/);
    expect(pick([S, S, S, S])).toMatch(/^4-grid/);
    // 3枚は1枚目がいちばん大きい
    for (const s of [[L, L, L], [P, P, P], [P, L, L]]) {
      const r = layoutPhotos(s, W, W)!.rects;
      const a = r.map((x) => x.width * x.height);
      expect(a[0]).toBeGreaterThan(Math.max(a[1], a[2]));
    }
  });

  it('候補はどの枚数にもある（写真の順番を全部使う）', () => {
    for (const n of [1, 2, 3, 4]) {
      for (const t of TEMPLATES[n]) {
        const seen: number[] = [];
        const walk = (node: typeof t.tree): void => { if (typeof node === 'number') seen.push(node); else node.items.forEach(walk); };
        walk(t.tree);
        expect(seen.sort()).toEqual(Array.from({ length: n }, (_, i) => i));
      }
    }
  });

  it('長辺2400pxの写真なら、小さく並べてもどの写真も 300dpi 以上', () => {
    for (const sizes of Object.values(mixes)) {
      for (const d of photoDpis(sizes)) expect(d).toBeGreaterThanOrEqual(TARGET_DPI);
    }
    // 1200px の写真4枚でも 2×2 なら 300dpi 以上（1枚だと 300dpi 未満）
    expect(Math.min(...photoDpis([{ width: 1200, height: 900 }]))).toBeLessThan(TARGET_DPI);
    expect(Math.min(...photoDpis(Array(4).fill({ width: 1200, height: 900 })))).toBeGreaterThanOrEqual(TARGET_DPI);
  });
});

describe('2枚目〜4枚目の写真の置き場（中継を変えずに、暦にない日付に置く）', () => {
  it('slot k は月に 20×(k-1) を足した日付。本当の日付・ほかの置き場・コメントの置き場と重ならない', () => {
    expect(slotDate('2026-03-15', 1)).toBe('2026-03-15');
    expect(slotDate('2026-03-15', 2)).toBe('2026-23-15');
    expect(slotDate('2026-12-31', 3)).toBe('2026-52-31');
    expect(slotDate('2026-01-01', 4)).toBe('2026-61-01');
    expect(() => slotDate('2026-01-01', 5)).toThrow();
    const seen = new Set<string>();
    for (let m = 1; m <= 12; m++) for (const slot of [1, 2, 3, 4]) {
      const d = slotDate(`2028-${String(m).padStart(2, '0')}-29`, slot);
      expect(/^\d{4}-\d{2}-\d{2}$/.test(d)).toBe(true);
      expect(seen.has(d)).toBe(false);
      seen.add(d);
      if (slot > 1) {
        expect(isYmd(d)).toBe(false);
        expect(parseSlotDate(d)).toEqual({ date: `2028-${String(m).padStart(2, '0')}-29`, slot });
      } else {
        expect(parseSlotDate(d)).toBeNull();
      }
    }
    expect(parseSlotDate('0000-00-00')).toBeNull();
    expect(parseSlotDate('2026-13-01')).toBeNull();
    expect(parseSlotDate('2026-80-01')).toBeNull();
  });

  it('置き場の決め方: 1枚目は slot 1。並べ替えは送り直さず、1枚目が変わる時だけ送る', () => {
    // 新しく4枚
    expect(planSlots([undefined, undefined, undefined, undefined], [])).toEqual({ slots: [1, 2, 3, 4], upload: [0, 1, 2, 3], remove: [] });
    // 2枚目と3枚目を入れ替え: 何も送らない
    expect(planSlots([1, 3, 2], [1, 2, 3])).toEqual({ slots: [1, 3, 2], upload: [], remove: [] });
    // 3枚目を1枚目に: その写真を slot 1 に、前の1枚目を空いた置き場（slot 3）へ送る
    expect(planSlots([3, 2, 1], [1, 2, 3])).toEqual({ slots: [1, 2, 3], upload: [0, 2], remove: [] });
    // 2枚目を外す
    expect(planSlots([1, 3], [1, 2, 3])).toEqual({ slots: [1, 3], upload: [], remove: [2] });
    // 全部外す
    expect(planSlots([], [1, 2])).toEqual({ slots: [], upload: [], remove: [1, 2] });
    // 1枚目を外す: 2枚目が1枚目になる（slot 1 に送り直す）
    expect(planSlots([2], [1, 2])).toEqual({ slots: [1], upload: [0], remove: [2] });
    expect(() => planSlots([1, 2, 3, 4, undefined], [])).toThrow();
  });

  it('前の版の JSON（photos がない）は photoMeta の1枚', () => {
    expect(photoMetas({ photoMeta: { name: 'a.jpg', width: 1, height: 1 } })).toEqual([{ name: 'a.jpg', width: 1, height: 1, slot: 1 }]);
    expect(photoMetas({ photoMeta: null })).toEqual([]);
    expect(photoMetas(null)).toEqual([]);
  });
});

const URL_ = 'https://script.google.com/macros/s/TEST/exec';
function tinyJpeg(w: number, h: number, tag = 0): Blob {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, tag, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 1, 1, 0x11, 0, 0xff, 0xd9]);
  return new Blob([bytes], { type: 'image/jpeg' });
}
const tagOf = async (b: Blob | Uint8Array) => (b instanceof Blob ? new Uint8Array(await b.arrayBuffer()) : b)[6];

describe('中継（gas/Code.gs そのまま）で1日に4枚まで保存する', () => {
  const setup = () => {
    const gas = new GasSandbox();
    return { gas, relay: new RelayClient({ url: URL_, token: gas.token }, gas.fetch) };
  };

  it('4枚を保存し、一覧（置き場は日記に出さず、枚数を数える）と読み込みで同じ並びに戻る', async () => {
    const { gas, relay } = setup();
    const photos = [tinyJpeg(2400, 1800, 1), tinyJpeg(1800, 2400, 2), tinyJpeg(2400, 2400, 3), tinyJpeg(2400, 1600, 4)].map((blob, i) => ({ blob, width: [2400, 1800, 2400, 2400][i], height: [1800, 2400, 2400, 1600][i], originalName: `IMG_${i}.jpg`, thumb: i === 0 ? tinyJpeg(200, 150, 9) : null }));
    const r = await relay.saveDay({ date: '2026-03-15', text: '4枚', photos });
    expect(r.info).toMatchObject({ hasPhoto: true, photoCount: 4 });
    // ドライブ: その日の JSON と1枚目・小さな写真、置き場3つ
    expect(gas.files.filter((f) => !f.trashed).map((f) => f.name).sort()).toEqual([
      '2026-03-15.jpg', '2026-03-15.json', '2026-03-15.thumb.jpg', '2026-23-15.jpg', '2026-23-15.json', '2026-43-15.jpg', '2026-43-15.json', '2026-63-15.jpg', '2026-63-15.json',
    ]);
    const json = JSON.parse(new TextDecoder().decode(gas.file('2026-03-15.json')!.bytes)) as DiaryEntryJson;
    expect(json.photoMeta).toEqual({ name: '2026-03-15.jpg', width: 2400, height: 1800, originalName: 'IMG_0.jpg' });
    expect(json.photos!.map((p) => [p.slot, p.name])).toEqual([[1, '2026-03-15.jpg'], [2, '2026-23-15.jpg'], [3, '2026-43-15.jpg'], [4, '2026-63-15.jpg']]);
    // 置き場の JSON は文章なし（説明欄も空）
    expect(gas.file('2026-23-15.json')!.description).toBe('');
    const days = await relay.listDays();
    expect([...days.keys()]).toEqual(['2026-03-15']);
    expect(days.get('2026-03-15')).toMatchObject({ hasPhoto: true, photoCount: 4, excerpt: '4枚' });
    const day = (await relay.getDay('2026-03-15'))!;
    expect(day.photos.map((p) => [p.width, p.height, p.slot])).toEqual([[2400, 1800, 1], [1800, 2400, 2], [2400, 2400, 3], [2400, 1600, 4]]);
    expect(await Promise.all(day.photos.map((p) => tagOf(p.bytes)))).toEqual([1, 2, 3, 4]);
    expect(day.photo).toBe(day.photos[0]);
    expect(await tagOf(gas.file('2026-03-15.thumb.jpg')!.bytes)).toBe(9);
  });

  it('並べ替えは JSON だけ書き換える。1枚目を替えると slot 1 に送り直し、外した置き場はゴミ箱へ', async () => {
    const { gas, relay } = setup();
    const mk = (tag: number) => ({ blob: tinyJpeg(100 + tag, 80, tag), width: 100 + tag, height: 80 });
    await relay.saveDay({ date: '2026-03-15', text: 'a', photos: [mk(1), mk(2), mk(3)] });
    let day = (await relay.getDay('2026-03-15'))!;
    const asSave = (d: typeof day) => d.photos.map((p) => ({ blob: p.blob, width: p.width, height: p.height, slot: p.slot }));
    // 2枚目と3枚目を入れ替え
    let s = asSave(day);
    gas.calls.length = 0;
    await relay.saveDay({ date: '2026-03-15', text: 'a', previous: day.entry, photos: [s[0], s[2], s[1]] });
    expect(gas.calls.map((c) => `${c.action}:${c.date}`)).toEqual(['save:2026-03-15']);
    day = (await relay.getDay('2026-03-15'))!;
    expect(await Promise.all(day.photos.map((p) => tagOf(p.bytes)))).toEqual([1, 3, 2]);
    // 3枚目（tag 2）を1枚目に
    s = asSave(day);
    gas.calls.length = 0;
    await relay.saveDay({ date: '2026-03-15', text: 'a', previous: day.entry, photos: [s[2], s[0], s[1]], makeThumb: async () => tinyJpeg(20, 16, 77) });
    day = (await relay.getDay('2026-03-15'))!;
    expect(await Promise.all(day.photos.map((p) => tagOf(p.bytes)))).toEqual([2, 1, 3]);
    expect(await tagOf(gas.file('2026-03-15.thumb.jpg')!.bytes)).toBe(77);
    // 送ったのは: 前の1枚目を空いた置き場へ1回、その日の JSON と新しい1枚目を1回
    expect(gas.calls.filter((c) => c.action === 'save')).toHaveLength(2);
    // 2枚目を外す → 2枚
    s = asSave(day);
    await relay.saveDay({ date: '2026-03-15', text: 'a', previous: day.entry, photos: [s[0], s[2]] });
    day = (await relay.getDay('2026-03-15'))!;
    expect(await Promise.all(day.photos.map((p) => tagOf(p.bytes)))).toEqual([2, 3]);
    expect((await relay.listDays()).get('2026-03-15')!.photoCount).toBe(2);
    // 1枚にすると、JSON は前の版と同じ形（photos がない）
    s = asSave(day);
    await relay.saveDay({ date: '2026-03-15', text: 'a', previous: day.entry, photos: [s[1]], makeThumb: async () => null });
    const json = JSON.parse(new TextDecoder().decode(gas.file('2026-03-15.json')!.bytes));
    expect(json.photos).toBeUndefined();
    expect(json.photoMeta).toMatchObject({ name: '2026-03-15.jpg', width: 103, height: 80 });
    expect(gas.files.filter((f) => !f.trashed && /^2026-[2-7]\d-15/.test(f.name))).toEqual([]);
    expect((await relay.listDays()).get('2026-03-15')).toMatchObject({ photoCount: 1 });
    // 文章だけ直しても写真はそのまま
    day = (await relay.getDay('2026-03-15'))!;
    await relay.saveDay({ date: '2026-03-15', text: 'b', previous: day.entry });
    expect(await tagOf((await relay.getDay('2026-03-15'))!.photos[0].bytes)).toBe(3);
  });

  it('前の版で保存した1枚の日はそのまま読め、写真を足すと2枚になる。削除は置き場も消す', async () => {
    const { gas, relay } = setup();
    await relay.saveDay({ date: '2026-12-01', text: '前の版', newPhoto: { blob: tinyJpeg(2400, 1800, 1), width: 2400, height: 1800 } });
    let day = (await relay.getDay('2026-12-01'))!;
    expect(day.photos).toHaveLength(1);
    expect(day.entry.photos).toBeUndefined();
    const s = day.photos.map((p) => ({ blob: p.blob, width: p.width, height: p.height, slot: p.slot }));
    await relay.saveDay({ date: '2026-12-01', text: '前の版', previous: day.entry, photos: [...s, { blob: tinyJpeg(1800, 2400, 2), width: 1800, height: 2400 }] });
    day = (await relay.getDay('2026-12-01'))!;
    expect(await Promise.all(day.photos.map((p) => tagOf(p.bytes)))).toEqual([1, 2]);
    await relay.deleteDay('2026-12-01', [2]);
    expect(gas.files.filter((f) => !f.trashed)).toEqual([]);
    expect(await relay.listDays()).toEqual(new Map());
  });
});

describe('ZIP のバックアップと復元（全部の写真）', () => {
  it('2枚目からは YYYY-MM-DD_2.jpg… に入れ、並び順どおり読み戻す。前の版の ZIP（1枚）も読める', async () => {
    const entry = (date: string): DiaryEntryJson => ({ app: 'photo-diary', version: 1, date, text: date, photoMeta: null, createdAt: '', updatedAt: '2026-01-02T00:00:00Z' });
    const b = (n: number) => new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]);
    const parts = makeBackupParts([
      { date: '2026-12-01', entry: entry('2026-12-01'), photo: b(1), photos: [b(1), b(2), b(3), b(4)] },
      { date: '2026-12-02', entry: entry('2026-12-02'), photo: b(5) },
      { date: '2026-12-03', entry: entry('2026-12-03'), photo: null, photos: [] },
    ]);
    const zip = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { zip.set(p, o); o += p.length; }
    const { days } = await readBackupAll(zip);
    const got = await Promise.all(days.map(async (d) => [d.date, await Promise.all(d.photos.map(async (f) => (await f())[2]))]));
    expect(got).toEqual([['2026-12-01', [1, 2, 3, 4]], ['2026-12-02', [5]], ['2026-12-03', []]]);
  });
});

describe('PDF: 1〜4枚の写真を写真枠の中に並べる', () => {
  const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
  const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
  const base = { title: '写真日記', from: '2026-12-01', to: '2026-12-04', folio: true, fontBytes: font, subsetWasm, binding: 'saddle' as const, covers: false };
  const ph = (w: number, h: number, seed: number) => ({ jpeg: makePhoto(w, h, seed), width: w, height: h });

  it('写真を全部入れ、加工（明るさ補正）は写真ごとに1回。チェックの dpi は並べた大きさで測る', async () => {
    const entries: PrintEntry[] = [
      { date: '2026-12-01', text: '1枚', photos: [ph(240, 180, 1)] },
      { date: '2026-12-02', text: '2枚', photos: [ph(240, 180, 2), ph(180, 240, 3)] },
      { date: '2026-12-03', text: '3枚', photos: [ph(240, 180, 4), ph(180, 240, 5), ph(240, 180, 6)] },
      { date: '2026-12-04', text: '4枚', photos: [ph(240, 180, 7), ph(180, 240, 8), ph(240, 240, 9), ph(240, 160, 10)] },
    ];
    let calls = 0;
    const { bytes } = await buildDiaryPdf({ ...base, entries, transformPhoto: async (b) => { calls++; return b; } });
    expect(calls).toBe(10);
    const doc = await PDFDocument.load(bytes);
    const counts = doc.getPages().slice(0, 4).map((p) => {
      const xo = p.node.Resources()!.lookup(PDFName.of('XObject'));
      return xo ? (xo as any).keys().length : 0;
    });
    expect(counts).toEqual([1, 2, 3, 4]);
    const check = await checkBook({ ...base, entries });
    for (const [i, d] of check.days.entries()) expect(d.dpi).toBeCloseTo(Math.min(...photoDpis(printPhotos(entries[i]))), 6);
  }, 60_000);
});


describe('書き出し前のチェック: PDF の大きさ', () => {
  it('写真の合計で見積もり、1GB を超えそうなら知らせる（写真は縮めない）', async () => {
    const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
    const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
    // 中身は読まないので、大きさだけの写真（1枚 70MB 相当 × 4枚 × 4日 ≒ 1.1GB）
    const big = { jpeg: { length: 70 * 1024 ** 2 } as Uint8Array, width: 2400, height: 1800 };
    const entries: PrintEntry[] = [1, 2, 3, 4].map((d) => ({ date: `2026-12-0${d}`, text: 'x', photos: [big, big, big, big] }));
    const c = await checkBook({ title: 't', from: '2026-12-01', to: '2026-12-04', folio: true, fontBytes: font, subsetWasm, binding: 'saddle', covers: false, entries });
    expect(c.estimatedBytes).toBeGreaterThan(1024 ** 3);
    const small = await checkBook({ title: 't', from: '2026-12-01', to: '2026-12-04', folio: true, fontBytes: font, subsetWasm, binding: 'saddle', covers: false, entries: entries.map((e) => ({ ...e, photos: [{ ...big, jpeg: { length: 1024 ** 2 } as Uint8Array }] })) });
    expect(small.estimatedBytes).toBeLessThan(10 * 1024 ** 2);
  });
});
