import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { estimateLines, findUnprintable } from '../src/checks';
import { readJpegDateTaken } from '../src/exif';
import { planPages, splitVolumes } from '../src/pagination';
import { crc32, makeZipParts, readZip } from '../src/zip';
import { makeBackupParts, readBackup } from '../src/backup';
import { buildDiaryPdf, checkBook, mergePdfs } from '../src/pdf';
import { addDays } from '../src/dates';
import { sampleEntries } from '../scripts/sample-data';
import type { DiaryEntryJson } from '../src/types';

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** EXIF（IFD0 → Exif IFD の DateTimeOriginal）だけを持つ JPEG の頭 */
function exifJpeg(dateTime: string, little = true): Uint8Array {
  const tiff: number[] = [];
  const u16 = (v: number) => (little ? [v & 0xff, v >> 8] : [v >> 8, v & 0xff]);
  const u32 = (v: number) => (little ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24] : [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  const str = [...dateTime].map((c) => c.charCodeAt(0)).concat(0);
  tiff.push(...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8));
  // IFD0: 1件（ExifIFD へのポインタ）
  tiff.push(...u16(1), ...u16(0x8769), ...u16(4), ...u32(1), ...u32(26), ...u32(0));
  // Exif IFD（26）: 1件（DateTimeOriginal、文字列は 44 から）
  tiff.push(...u16(1), ...u16(0x9003), ...u16(2), ...u32(str.length), ...u32(44), ...u32(0));
  tiff.push(...str);
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff, ...app1, 0xff, 0xd9]);
}

describe('保存の時の確かめ', () => {
  it('絵にできない絵文字・制御文字・外字を見つける。絵にできる絵文字・ふつうの字・記号は通す', () => {
    // 絵にできる絵文字（Noto Color Emoji の絵がある）は、PDF にカラーの絵で入るので知らせない
    expect(findUnprintable('今日は晴れ😀。家族👨‍👩‍👧で🇯🇵 👍🏽 1️⃣ ❤️')).toEqual([]);
    // 絵のない並び（Noto にない ZWJ の組）・制御文字・外字は知らせる
    expect(findUnprintable('ねこ🐈‍🍊と\u0007と')).toEqual(['🐈‍🍊', '\u0007', '']);
    expect(findUnprintable('ABC、①②〜※©™「」…\n改行')).toEqual([]);
  });
  it('行数の目安: 200字は11ptで8行に入る。多い日は8.5ptまで小さくし、改行が多いとあふれる', () => {
    expect(estimateLines('あ'.repeat(200))).toMatchObject({ lines: 7, maxLines: 8, overflow: false, size: 11 });
    expect(estimateLines(Array.from({ length: 9 }, (_, i) => `${i + 1}行目`).join('\n'))).toMatchObject({ lines: 9, maxLines: 9, overflow: false, size: 10.5 });
    expect(estimateLines('あ'.repeat(400))).toMatchObject({ overflow: false });
    expect(estimateLines(Array.from({ length: 12 }, (_, i) => `${i + 1}行目`).join('\n'))).toMatchObject({ lines: 12, maxLines: 11, overflow: true, size: 8.5 });
    expect(estimateLines('一行\n\n\n').lines).toBe(1);
  });
});

describe('撮影日（EXIF）', () => {
  it('DateTimeOriginal を YYYY-MM-DD で読む（両方のバイト順）', () => {
    expect(readJpegDateTaken(exifJpeg('2026:12:20 09:15:00'))).toBe('2026-12-20');
    expect(readJpegDateTaken(exifJpeg('2025:01:02 23:59:59', false))).toBe('2025-01-02');
  });
  it('日付がない・0000 なら null', () => {
    expect(readJpegDateTaken(exifJpeg('0000:00:00 00:00:00'))).toBeNull();
    expect(readJpegDateTaken(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
    expect(readJpegDateTaken(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
});

describe('分冊の提案', () => {
  const days = (n: number, start = '2025-01-01') => Array.from({ length: n }, (_, i) => addDays(start, i));
  it('500ページに収まれば1冊', () => {
    expect(splitVolumes(days(366), 'perfect', true)).toEqual([{ from: '2025-01-01', to: '2026-01-01', days: 366 }]);
  });
  it('2年分（730日）は月の境で2冊に分け、どの冊も条件を満たす', () => {
    const v = splitVolumes(days(730), 'perfect', true);
    expect(v).toHaveLength(2);
    expect(v.reduce((a, b) => a + b.days, 0)).toBe(730);
    expect(v[0].to.slice(8)).toMatch(/^(28|29|30|31)$/); // 月末で切る
    for (const x of v) expect(() => planPages(x.days, 'perfect', true)).not.toThrow();
  });
  it('中綴じは48ページずつ', () => {
    const v = splitVolumes(days(100), 'saddle', true);
    expect(v.length).toBe(3);
    for (const x of v) expect(() => planPages(x.days, 'saddle', true)).not.toThrow();
  });
});

describe('ZIP とバックアップ', () => {
  it('CRC32 が正しい', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
  it('書いた ZIP を読み戻せる（日本語のファイル名も）', async () => {
    const zip = join(makeZipParts([{ name: 'a/日記.txt', data: new TextEncoder().encode('こんにちは') }, { name: 'b.bin', data: new Uint8Array([1, 2, 3]) }]));
    const files = readZip(zip);
    expect(files.map((f) => f.name)).toEqual(['a/日記.txt', 'b.bin']);
    expect(new TextDecoder().decode(await files[0].read())).toBe('こんにちは');
    expect([...(await files[1].read())]).toEqual([1, 2, 3]);
  });
  it('壊れた ZIP はエラー', async () => {
    const zip = join(makeZipParts([{ name: 'x', data: new Uint8Array([9, 9, 9]) }]));
    zip[30 + 1] = 0; // 中身を壊す
    await expect(readZip(zip)[0].read()).rejects.toThrow(/壊れて/);
    expect(() => readZip(new Uint8Array(10))).toThrow();
  });
  it('バックアップ: 文章と写真を入れて、読み戻す', async () => {
    const entry = (date: string, text: string): DiaryEntryJson => ({ app: 'photo-diary', version: 1, date, text, photoMeta: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z' });
    const zip = join(makeBackupParts([
      { date: '2026-12-02', entry: entry('2026-12-02', '二日目\n改行'), photo: null },
      { date: '2026-12-01', entry: entry('2026-12-01', '一日目'), photo: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
    ]));
    const days = await readBackup(zip);
    expect(days.map((d) => [d.date, d.text, !!d.photo])).toEqual([['2026-12-01', '一日目', true], ['2026-12-02', '二日目\n改行', false]]);
    expect([...(await days[0].photo!())]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    expect(days[0].createdAt).toBe('2026-01-01T00:00:00Z');
  });
  it('日記が入っていない ZIP は断る', async () => {
    await expect(readBackup(join(makeZipParts([{ name: 'x.txt', data: new Uint8Array(1) }])))).rejects.toThrow(/日記が入っていません/);
  });
});

const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
const base = { title: '写真日記', from: '2026-12-01', to: '2027-01-31', folio: true, fontBytes: font, subsetWasm, binding: 'perfect' as const, covers: true };

describe('書き出し前のチェック', () => {
  it('あふれ・印刷できない字・300dpi 未満・印刷面積率を、PDF と同じ計算で出す', async () => {
    const entries = sampleEntries(6);
    entries[1] = { ...entries[1], text: Array.from({ length: 12 }, (_, i) => `${i + 1}`).join('\n') };
    entries[2] = { ...entries[2], text: '絵文字😀あり' };
    entries[3] = { ...entries[3], photo: { ...entries[3].photo!, width: 800, height: 600 } };
    const check = await checkBook({ ...base, entries });
    expect(check.overflow).toEqual([{ date: entries[1].date, lines: 12, maxLines: 11 }]);
    expect(check.unprintable).toEqual([{ date: entries[2].date, chars: ['😀'] }]);
    expect(check.lowDpi).toEqual([{ date: entries[3].date, dpi: 172 }]);
    expect(check.days.map((d) => d.bodyPage)).toEqual([1, 2, 3, 4, 5, 6]);
    const built = await buildDiaryPdf({ ...base, entries });
    expect(check.areaRatio).toBeCloseTo(built.report.areaRatio, 6);
    expect(check.overflow).toEqual(built.report.overflow);
  }, 60_000);
});

describe('月ごとの書き出しと結合', () => {
  it('部分ごとに作ってつなぐと、まとめて作ったのと同じページ数・ページ番号になる', async () => {
    const entries = sampleEntries(25);
    const whole = await buildDiaryPdf({ ...base, entries });
    const months = [entries.filter((e) => e.date < '2027-01-01'), entries.filter((e) => e.date >= '2027-01-01')];
    expect(months[0].length).toBeGreaterThan(0);
    expect(months[1].length).toBeGreaterThan(0);
    const parts: Uint8Array[] = [];
    let start = 1;
    for (const [index, m] of months.entries()) {
      const r = await buildDiaryPdf({ ...base, entries: m, part: { index, count: months.length, bodyStart: start, totalDiary: entries.length } });
      parts.push(r.bytes);
      start += m.length;
    }
    const first = await PDFDocument.load(parts[0]);
    expect(first.getPageCount()).toBe(1 + months[0].length); // 表紙＋その月
    const merged = await PDFDocument.load(await mergePdfs(parts, '写真日記'));
    const all = await PDFDocument.load(whole.bytes);
    expect(merged.getPageCount()).toBe(all.getPageCount());
    expect(merged.getPageCount()).toBe(whole.plan.totalPages);
  }, 60_000);
});

describe('日ごとの文章のフォント', () => {
  it('その日のフォントで文章を描く（ない日は本全体のフォント）。古い Mac のかなフォントも', async () => {
    const extra = (f: string) => new Uint8Array(readFileSync(`public/fonts/extra/${f}`));
    const entries = sampleEntries(3).map((e, i) => ({ ...e, text: 'きょうは あめ でした。', font: ['aiko', 'amayadori', undefined][i] }));
    const dayFonts = { aiko: { bytes: extra('AikoWeb.otf') }, amayadori: { bytes: extra('AMAYA48.TTF'), legacy: { map: 'amayadori' as const } } };
    const { bytes } = await buildDiaryPdf({ ...base, covers: false, binding: 'saddle', entries, dayFonts });
    const doc = await PDFDocument.load(bytes);
    const xobjects = (i: number) => {
      const xo = doc.getPage(i).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
      return xo ? xo.keys().length : 0;
    };
    // 1・2ページ目はアウトライン（Form XObject）で字を描く。3ページ目は Noto Sans JP（埋め込みフォント）だけ
    expect(xobjects(0)).toBeGreaterThan(0);
    expect(xobjects(1)).toBeGreaterThan(0);
    expect(xobjects(2)).toBe(1); // 写真だけ
    // 同じ字でもフォントが違えば別の字形になる
    const check = await checkBook({ ...base, covers: false, binding: 'saddle', entries, dayFonts });
    expect(check.days.map((d) => d.lines.length)).toEqual([1, 1, 1]);
  }, 60_000);
});

