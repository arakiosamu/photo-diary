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

describe('本文の字間（フォントごとの全角の箱）', () => {
  it('本文のフォントにはどれも字間があり、0.8〜1 の範囲。本に近いフォントは 1', async () => {
    const { FONT_TRACKING } = await import('../src/fontSizes');
    for (const f of BODY_FONTS) {
      const t = FONT_TRACKING[f.id];
      expect(t, f.id).toBeDefined();
      expect(t).toBeGreaterThanOrEqual(0.8);
      expect(t).toBeLessThanOrEqual(1);
    }
    for (const id of ['default', 'shippori', 'zenmaru', 'hachimaru']) expect(FONT_TRACKING[id]).toBe(1);
  });

  it('全角の字は箱の幅で送り、かなは中央・閉じる約物は左・開く約物は右に置く。英数字はそのまま', async () => {
    const { placeChar } = await import('../src/spacing');
    expect(placeChar('あ', 6, 10, 0.9)).toEqual({ adv: 9, off: 1.5 });
    expect(placeChar('、', 3, 10, 0.9)).toEqual({ adv: 9, off: 0 });
    expect(placeChar('「', 3, 10, 0.9)).toEqual({ adv: 9, off: 6 });
    expect(placeChar('A', 6.5, 10, 0.9)).toEqual({ adv: 6.5, off: 0 });
    expect(placeChar('゙', 0, 10, 0.9)).toEqual({ adv: 0, off: 0 });
  });

  it('字幅がまちまちのフォント（CinemaTime）も、補う字（Klee One）も、全角の字は同じ送りになる。PDF と画面で幅が同じ', async () => {
    const { spacedOutlineFace } = await import('../src/svgText');
    const { spacedFace } = await import('../src/textface');
    const noto = await openOutlineFont(rd('public/fonts/NotoSansJP-Regular.ttf'));
    const klee = await openBodyOutline(rd('public/fonts/extra/KleeOne-Regular.ttf'), null);
    const cine = await openBodyOutline(rd('public/fonts/extra/CINETIME.TTF'), { map: 'cinetime' });
    const face = spacedOutlineFace(outlineFace(cine, noto, { font: klee!, face: outlineFace(klee, noto) }), 0.8);
    // し・ア・、（CinemaTime）と、雪（Klee One で補う字）
    for (const ch of ['し', 'ア', '、', '雪']) expect(face.width(ch, 10), ch).toBeCloseTo(8, 6);
    // 字の並びも送りの通り（2字目は 8pt 先の箱の中）
    const xs = face.layout('しし', 10).map((g) => g.x);
    expect(xs[1] - xs[0]).toBeCloseTo(8, 6);
    // PDF の側も同じ幅
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(rd('public/fonts/NotoSansJP-Regular.ttf'), { subset: true });
    const pdfFace = spacedFace(pdfFontFace(font), 0.8);
    expect(pdfFace.width('あいA', 10)).toBeCloseTo(16 + font.widthOfTextAtSize('A', 10), 6);
  });
});

describe('行の端の字', () => {
  it('箱より送りの広い字は、行頭では箱の左端、行末では箱の右端にそろえ、行の外に出さない', async () => {
    const { planLine } = await import('../src/spacing');
    const p = planLine('あいう', () => 10, 10, 0.88);
    expect(p[0].off).toBe(0);
    expect(p[1].off).toBeCloseTo(-0.6, 6);
    expect(p[2].off + p[2].inner).toBeCloseTo(p[2].adv, 6);
    expect(p.reduce((w, c) => w + c.adv, 0)).toBeCloseTo(26.4, 6);
  });
});
