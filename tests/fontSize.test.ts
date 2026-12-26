import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { BODY_FONTS } from '../src/titleFonts';
import { FONT_SIZE_ADJUST, sizeAdjust } from '../src/fontSizes';
import { DIARY, maxTextLines } from '../src/layout';
import { pdfFontFace, scaledFace, fallbackFit } from '../src/textface';
import { outlineFace, scaledOutlineFace, wrapLikePdf } from '../src/svgText';
import { openOutlineFont } from '../src/hbfont';
import { openBodyOutline } from '../src/bodyFont';

const rd = (p: string) => new Uint8Array(readFileSync(p));

describe('本文の字の大きさ（11pt・フォントごとの倍率）', () => {
  it('基準は 11pt・行送り17pt で、枠は8行のまま', () => {
    expect(DIARY.textSize).toBe(11);
    expect(DIARY.lineGap).toBe(17);
    expect(maxTextLines()).toBe(8);
    // いちばん大きい倍率（12.5pt 相当）でも8行
    expect(maxTextLines(12.5)).toBe(8);
  });

  it('本文のフォントにはどれも倍率があり、9〜12.5pt 相当の範囲', () => {
    for (const f of BODY_FONTS) {
      const k = FONT_SIZE_ADJUST[f.id];
      expect(k, f.id).toBeDefined();
      expect(DIARY.textSize * k).toBeGreaterThanOrEqual(9);
      expect(DIARY.textSize * k).toBeLessThanOrEqual(12.5);
    }
    expect(sizeAdjust('default')).toBe(1);
    expect(sizeAdjust('cinetime')).toBeGreaterThan(1.1);
    expect(sizeAdjust('hachimaru')).toBeLessThan(1);
    expect(sizeAdjust('ない')).toBe(1);
  });

  it('倍率は、字の幅と描く大きさだけに掛かる（PDF と画面で同じ）', async () => {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const noto = rd('public/fonts/NotoSansJP-Regular.ttf');
    const face = pdfFontFace(await doc.embedFont(noto, { subset: false }));
    expect(scaledFace(face, 1.1).width('雪の日', 11)).toBeCloseTo(face.width('雪の日', 12.1), 5);
    expect(scaledFace(face, 1)).toBe(face);
    const o = outlineFace(null, await openOutlineFont(noto));
    const s = scaledOutlineFace(o, 1.13);
    expect(s.width('雪の日', 11)).toBeCloseTo(o.width('雪の日', 11 * 1.13), 5);
    // 大きくすると、PDF と同じ折り返しで行が増えることがある（あふれの確かめも新しい大きさで）
    const text = 'あ'.repeat(200);
    expect(wrapLikePdf(text, s).lines.length).toBeGreaterThanOrEqual(wrapLikePdf(text, o).lines.length);
  }, 60_000);

  it('補う字は、小さいかなのフォントにも合わせて小さくする（同じ行で字の大きさが跳ねない）', async () => {
    const cine = (await openBodyOutline(rd('public/fonts/extra/CINETIME.TTF'), { map: 'cinetime' }))!;
    const klee = await openOutlineFont(rd('public/fonts/extra/KleeOne-Regular.ttf'));
    const fit = fallbackFit(cine, klee);
    expect(fit.scale).toBeLessThan(0.85);
    expect(fit.scale).toBeGreaterThanOrEqual(0.7);
  }, 60_000);
});
