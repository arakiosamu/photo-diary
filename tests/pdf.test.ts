import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFArray, PDFNumber } from 'pdf-lib';
import { buildDiaryPdf, layoutText, sanitizeForFont } from '../src/pdf';
import { pdfFontFace } from '../src/textface';
import { CONTENT_W, PAGE_H, PAGE_W, maxTextLines, mm } from '../src/layout';
import { COVER_ARTS, coverArt } from '../src/coverDesign';
import { sampleEntries } from '../scripts/sample-data';
import type { PrintEntry } from '../src/types';

const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
const base = { title: '写真日記', from: '2026-12-10', to: '2026-12-16', folio: true, fontBytes: font, subsetWasm };

const box = (page: any, key: string) => {
  const arr = page.node.lookup(PDFName.of(key), PDFArray) as PDFArray;
  return arr.asArray().map((n) => (n as PDFNumber).asNumber());
};

describe('PDF 書き出し', () => {
  it('無線綴じ・表紙あり: 塗り足し込みのページ、表紙・本文20ページ・裏表紙', async () => {
    const entries = sampleEntries();
    const art = (k: string) => coverArt(k, new Uint8Array(readFileSync(`public/covers/${COVER_ARTS[k].file}`)));
    const { bytes, plan } = await buildDiaryPdf({ ...base, entries, binding: 'perfect', covers: true, coverArt: { front: art('E'), back: art('D') } });
    expect(plan).toMatchObject({ totalPages: 22, bodyPages: 20 });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(22);
    for (const page of doc.getPages()) {
      expect(page.getWidth()).toBeCloseTo(PAGE_W, 3);
      expect(page.getHeight()).toBeCloseTo(PAGE_H, 3);
      const trim = box(page, 'TrimBox');
      expect(trim[0]).toBeCloseTo(mm(3), 3);
      expect(trim[2]).toBeCloseTo(PAGE_W - mm(3), 3);
      expect(box(page, 'BleedBox')[2]).toBeCloseTo(PAGE_W, 3);
    }
  }, 60_000);

  it('中綴じ・表紙なし: 4の倍数にそろえる', async () => {
    const entries = sampleEntries().slice(0, 5);
    const { bytes } = await buildDiaryPdf({ ...base, entries, binding: 'saddle', covers: false });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(8);
  }, 60_000);

  it('写真を加工する関数（明るさ補正）を写真ごとに1回呼ぶ', async () => {
    const entries = sampleEntries().slice(0, 3);
    let calls = 0;
    await buildDiaryPdf({ ...base, entries, binding: 'saddle', covers: false, transformPhoto: async (b) => { calls++; return b; } });
    expect(calls).toBe(entries.filter((e) => e.photo).length);
  }, 60_000);

  it('期間外の上限を超えるとエラー', async () => {
    const entries: PrintEntry[] = Array.from({ length: 49 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, text: 'x' }));
    await expect(buildDiaryPdf({ ...base, entries, binding: 'saddle', covers: false })).rejects.toThrow(/48ページまで/);
  });

  it('フォントにない文字は〓に、異体字セレクタは捨てる', () => {
    const has = (cp: number) => cp < 0x1f000;
    expect(sanitizeForFont('みかん🍊です', has)).toBe('みかん〓です');
    expect(sanitizeForFont('葛\u{E0100}', has)).toBe('葛');
    expect(sanitizeForFont('a\nb', has)).toBe('a\nb');
  });

  it('入る日は11pt・行送り17pt・8行。入らない日は0.5ptずつ8.5ptまで小さくし、それでもあふれる日は知らせる', async () => {
    const doc = await PDFDocument.create();
    const fontkit = (await import('@pdf-lib/fontkit')).default;
    doc.registerFontkit(fontkit);
    const f = await doc.embedFont(font, { subset: true });
    const face = pdfFontFace(f);
    expect(maxTextLines()).toBe(8);
    const normal = layoutText('あ'.repeat(200), face);
    expect(normal).toMatchObject({ size: 11, lineGap: 17, overflow: false });
    expect(normal.lines.length).toBeLessThanOrEqual(7);
    // 行は枠の幅（118mm）の内側に収まる（句読点もぶら下げない）
    for (const l of layoutText('あ。'.repeat(100), face).lines) expect(face.width(l, 11)).toBeLessThanOrEqual(mm(CONTENT_W) + 0.01);
    expect(layoutText(Array.from({ length: 8 }, () => 'あ').join('\n'), face).overflow).toBe(false);
    // 9行は10.5pt（9行）、10行は9.5pt（10行）、11行は8.5pt（11行）。行送りも同じ割合
    expect(layoutText(Array.from({ length: 9 }, () => 'あ').join('\n'), face)).toMatchObject({ size: 10.5, lineGap: (17 * 10.5) / 11, maxLines: 9, overflow: false });
    expect(layoutText(Array.from({ length: 10 }, () => 'あ').join('\n'), face)).toMatchObject({ size: 9.5, maxLines: 10, overflow: false });
    expect(layoutText(Array.from({ length: 11 }, () => 'あ').join('\n'), face)).toMatchObject({ size: 8.5, maxLines: 11, overflow: false });
    const many = layoutText(Array.from({ length: 12 }, () => 'あ').join('\n'), face);
    expect(many).toMatchObject({ overflow: true, maxLines: 11, size: 8.5 });
    expect(many.lines).toHaveLength(12);
    // 長い文: 400字は8.5pt までのどこかで入る。字を小さくすると1行に入る字が増える
    const long = layoutText('あ'.repeat(400), face);
    expect(long.overflow).toBe(false);
    expect(long.size).toBeLessThan(11);
    for (const l of long.lines) expect(face.width(l, long.size)).toBeLessThanOrEqual(mm(CONTENT_W) + 0.01);
  }, 60_000);

  it('あふれた日と印刷面積率の見積もりを返す。ページ番号は本文の1ページ目から', async () => {
    const entries: PrintEntry[] = [
      { date: '2026-12-10', text: 'ふつうの日。' },
      { date: '2026-12-11', text: Array.from({ length: 12 }, (_, i) => `${i + 1}行目`).join('\n') },
    ];
    const { report, bytes } = await buildDiaryPdf({ ...base, entries, binding: 'saddle', covers: false });
    expect(report.overflow).toEqual([{ date: '2026-12-11', lines: 12, maxLines: 11 }]);
    expect(report.areaRatio).toBeGreaterThan(0);
    expect(report.areaRatio).toBeLessThan(0.5);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(4);
  }, 60_000);
});
