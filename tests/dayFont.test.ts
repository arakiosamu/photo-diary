import { encodeEmoji } from '../src/emoji';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { buildDiaryPdf, layoutText } from '../src/pdf';
import { pdfFontFace } from '../src/textface';
import { openBodyOutline } from '../src/bodyFont';
import { glyphPath, linesSvg, outlineFace, wrapLikePdf } from '../src/svgText';
import { sampleEntries } from '../scripts/sample-data';
import type { OutlineFont } from '../src/textface';

const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
const extra = (f: string) => new Uint8Array(readFileSync(`public/fonts/extra/${f}`));
const base = { title: '写真日記', from: '2026-12-10', to: '2026-12-12', folio: true, fontBytes: font, subsetWasm, binding: 'saddle' as const, covers: false };
const noto = fontkit.create(font as any) as unknown as OutlineFont;

describe('日ごとの文章のフォント（PDF）', () => {
  it('その日のフォントで文章を描く（ない日は本全体のフォント）。古い Mac のかなフォントも', async () => {
    const entries = sampleEntries(3).map((e, i) => ({ ...e, text: 'きょうは あめ でした。', font: ['aiko', 'amayadori', undefined][i] }));
    const dayFonts = { aiko: { bytes: extra('AikoWeb.otf') }, amayadori: { bytes: extra('AMAYA48.TTF'), legacy: { map: 'amayadori' as const } } };
    const { bytes } = await buildDiaryPdf({ ...base, entries, dayFonts });
    const doc = await PDFDocument.load(bytes);
    const xobjects = (i: number) => doc.getPage(i).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.keys().length ?? 0;
    // 1・2ページ目はアウトライン（Form XObject）で字を描く。3ページ目は Noto Sans JP（埋め込みフォント）と写真だけ
    expect(xobjects(0)).toBeGreaterThan(1);
    expect(xobjects(1)).toBeGreaterThan(1);
    expect(xobjects(2)).toBe(1);
  }, 60_000);

  it('前の版の記録（font の項目がない）は本全体のフォントで描く', async () => {
    const entries = sampleEntries(2).map((e) => ({ ...e, text: 'きょうは あめ' }));
    const { bytes } = await buildDiaryPdf({ ...base, entries, bodyFontBytes: extra('AikoWeb.otf') });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPage(0).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.keys().length).toBeGreaterThan(1);
  }, 60_000);
});

describe('画面の文章の描き方（SVG、PDF と同じ字形）', () => {
  it('Noto Sans JP だけの時、字の幅は PDF と同じ', async () => {
    const face = outlineFace(null, noto);
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const pdfFace = pdfFontFace(await doc.embedFont(font, { subset: false }));
    const line = '今日は朝から晴れて、近所の公園まで散歩に出かけた。Walking in the park.';
    expect(face.width(line, 10)).toBeCloseTo(pdfFace.width(line, 10), 3);
    // あふれの確かめに使う行数は、PDF の layoutText と同じ折り返しで数える
    const text = '今日は朝から晴れて、近所の公園まで散歩に出かけた。Walking in the park with friends.\n改行\n\n'.repeat(3);
    expect(wrapLikePdf(text, face).lines).toEqual(layoutText(text, pdfFace).lines);
  }, 60_000);

  it('古い Mac のかなフォント: かなは対応表どおりの字形、漢字は Noto Sans JP の字形で描く', async () => {
    const amayadori = await openBodyOutline(extra('AMAYA48.TTF'), { map: 'amayadori' });
    const face = outlineFace(amayadori, noto);
    const gs = face.layout('あ雪', 10);
    expect(gs[0].key).toBe(`p${amayadori!.glyphForCodePoint('あ'.codePointAt(0)!).id}`);
    expect(gs[1].key).toBe(`n${noto.glyphForCodePoint('雪'.codePointAt(0)!).id}`);
    const svg = linesSvg(['あ雪'], face, { width: 100, height: 20, label: 'あ雪' });
    expect(svg).toContain('aria-label="あ雪"');
    expect(svg.match(/<use /g)).toHaveLength(2);
    expect(glyphPath(gs[0].glyph)).toMatch(/^M/);
    // Noto Sans JP にない字は「〓」（PDF と同じ）。絵にできる絵文字は置き換えの1字（絵で描く）、絵のない並びは「〓」
    expect(face.sanitize('雨\u{F8FF}')).toBe('雨〓');
    expect(face.sanitize('雨😀')).toBe(`雨${encodeEmoji('😀')}`);
    expect(face.sanitize('雨🐈‍🍊')).toBe('雨〓');
  });
});
