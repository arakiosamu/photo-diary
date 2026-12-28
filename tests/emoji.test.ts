import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { buildDiaryPdf, checkBook, layoutText } from '../src/pdf';
import { emojiKey, emojiKeysIn, encodeEmoji, isEmojiPlaceholder } from '../src/emoji';
import { estimateLines, findUnprintable } from '../src/checks';
import { emojiFace, type TextFace } from '../src/textface';
import { bodyOutlineFace, linesSvg, type OutlineFace } from '../src/svgText';
import { loadEmojiFiles } from '../scripts/emoji-loader';
import type { PrintEntry } from '../src/types';

const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
const base = { title: '写真日記', from: '2026-12-10', to: '2026-12-11', folio: true, fontBytes: font, subsetWasm, binding: 'saddle' as const, covers: false };
const SAMPLE = ['🍊', '😀', '👍🏽', '👨‍👩‍👧', '🇯🇵', '1️⃣', '❤️'];

const hasPdftotext = (() => { try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();

/** PDF の中の絵文字の絵（/PhotoDiaryEmoji の印のある画像） */
function emojiImages(doc: PDFDocument): PDFDict[] {
  return doc.context.enumerateIndirectObjects()
    .map(([, o]) => o)
    .filter((o): o is PDFRawStream => o instanceof PDFRawStream && o.dict.get(PDFName.of('PhotoDiaryEmoji')) !== undefined)
    .map((o) => o.dict);
}

describe('絵文字の絵の名前（Noto Color Emoji）', () => {
  it('ZWJ の組・肌の色・国旗・キーキャップ・FE0F つきも、見た目の1文字で1つの絵', () => {
    expect(SAMPLE.map(emojiKey)).toEqual(['1f34a', '1f600', '1f44d_1f3fd', '1f468_200d_1f469_200d_1f467', '1f1ef_1f1f5', '0031_20e3', '2764']);
    for (const k of SAMPLE.map(emojiKey)) expect(readFileSync(`public/emoji/${k}.png`).subarray(1, 4).toString()).toBe('PNG');
  });
  it('ふだん文字の見た目の字（FE0F なしの ❤ ©、数字）と、FE0E つきは絵にしない', () => {
    expect(emojiKey('❤')).toBeNull();
    expect(emojiKey('©')).toBeNull();
    expect(emojiKey('1')).toBeNull();
    expect(emojiKey('❤︎')).toBeNull();
    expect(emojiKey('あ')).toBeNull();
  });
  it('置き換え: 絵文字は1字に、絵のない並びは「〓」1つに、もとからある私用領域の字は「〓」に', () => {
    const enc = encodeEmoji('a👨‍👩‍👧b🐈‍🍊c\u{F0001}');
    const chars = Array.from(enc);
    expect(chars).toHaveLength(6);
    expect(isEmojiPlaceholder(chars[1].codePointAt(0)!)).toBe(true);
    expect(chars.slice(3)).toEqual(['〓', 'c', '〓']);
    expect([...emojiKeysIn(enc)]).toEqual(['1f468_200d_1f469_200d_1f467']);
    // 読めなかった絵は「〓」
    expect(encodeEmoji('🍊', () => false)).toBe('〓');
  });
});

describe('折り返しと行数', () => {
  it('絵文字は全角の1字として折り返す（ZWJ の組も1字）', () => {
    const face: TextFace = { width: (t, s) => Array.from(t).length * s, draw: () => {} };
    const painter = { draw: () => {} };
    const ef = emojiFace(face, 1, painter);
    const kanji = layoutText('字'.repeat(100), face);
    const emoji = layoutText('👨‍👩‍👧'.repeat(100), { width: (t, s) => ef.width(encodeEmoji(t), s) });
    expect(emoji.lines.length).toBe(kanji.lines.length);
  });
  it('保存の時の行数の目安でも、絵文字は全角の1字', () => {
    expect(estimateLines('👨‍👩‍👧'.repeat(200)).lines).toBe(estimateLines('字'.repeat(200)).lines);
  });
  it('絵にできる絵文字は「印刷できない字」に入らない', () => {
    expect(findUnprintable(SAMPLE.join(''))).toEqual([]);
  });
});

describe('PDF の絵文字', () => {
  const entries: PrintEntry[] = [
    { date: '2026-12-10', text: `みかん${SAMPLE.join('')}おいしかった` },
    { date: '2026-12-11', text: 'もう一度🍊😀と、ねこ🐈‍🍊' },
  ];

  it('絵文字はカラーの絵（同じ絵は1回だけ、透明マスクなし、128px）で入り、ふつうの字はテキストのまま', async () => {
    const { bytes, report } = await buildDiaryPdf({ ...base, entries, loadEmoji: loadEmojiFiles });
    expect(report.emojiImages).toBe(SAMPLE.length);
    expect(report.missingEmoji).toEqual([{ date: '2026-12-11', chars: ['🐈‍🍊'] }]);
    const doc = await PDFDocument.load(bytes);
    const imgs = emojiImages(doc);
    expect(imgs).toHaveLength(SAMPLE.length);
    for (const d of imgs) {
      expect(d.get(PDFName.of('Subtype'))).toBe(PDFName.of('Image'));
      expect(d.get(PDFName.of('ColorSpace'))).toBe(PDFName.of('DeviceRGB'));
      expect(d.get(PDFName.of('SMask'))).toBeUndefined();
      expect(d.get(PDFName.of('Width'))?.toString()).toBe('128');
    }
    if (hasPdftotext) {
      const dir = mkdtempSync(join(tmpdir(), 'emoji-'));
      writeFileSync(join(dir, 'a.pdf'), bytes);
      const text = execFileSync('pdftotext', [join(dir, 'a.pdf'), '-'], { encoding: 'utf8' });
      expect(text).toContain('みかん');
      expect(text).toContain('おいしかった');
      expect(text).toContain('もう一度');
      // 絵にできた絵文字は「〓」にならない（絵のない並びの1つだけ）
      expect(text.match(/〓/g)?.length).toBe(1);
    }
  }, 60_000);

  it('絵を読めなかった絵文字は「〓」にして、報告で知らせる', async () => {
    const { report, bytes } = await buildDiaryPdf({ ...base, entries: entries.slice(0, 1), loadEmoji: async (keys) => loadEmojiFiles(keys.filter((k) => k !== '1f34a')) });
    expect(report.missingEmoji).toEqual([{ date: '2026-12-10', chars: ['🍊'] }]);
    expect(emojiImages(await PDFDocument.load(bytes))).toHaveLength(SAMPLE.length - 1);
  }, 60_000);

  it('書き出し前のチェック: 絵にできる絵文字は印刷できない字に入れず、絵は読まない', async () => {
    let loads = 0;
    const check = await checkBook({ ...base, entries, loadEmoji: async (k) => { loads++; return loadEmojiFiles(k); } });
    expect(loads).toBe(0);
    expect(check.unprintable).toEqual([{ date: '2026-12-11', chars: ['🐈‍🍊'] }]);
    // 1行目: みかん＋絵文字7つ＋おいしかった（全角で16字分）は1行に入る
    expect(check.days[0].lines).toHaveLength(1);
  }, 60_000);
});

describe('画面の絵文字（SVG）', () => {
  it('絵にできる絵文字は public/emoji/ の絵（<image>）で、字間と大きさは PDF と同じ', () => {
    const inner: OutlineFace = {
      width: (t, s) => Array.from(t).length * s,
      layout: () => [],
      sanitize: (t) => encodeEmoji(t),
    };
    const face = bodyOutlineFace(inner, 1.1, 0.9);
    const line = face.sanitize('あ🍊');
    // 全角の箱（11pt × 1.1 × 0.9）の幅
    expect(face.width(line, 11) - face.width('あ', 11)).toBeCloseTo(11 * 1.1 * 0.9, 5);
    const svg = linesSvg([line], face, { width: 100, height: 20 });
    expect(svg).toMatch(/<image href="\.\/emoji\/1f34a\.png" x="[\d.]+" y="[\d.-]+" width="10\.9" height="10\.9"\/>/);
  });
});
