import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { glyphToOps, fallbackFit } from '../src/textface';
import { openOutlineFont, readWeightClass } from '../src/hbfont';
import { titleFontUrl, TITLE_FONTS, BODY_FONTS } from '../src/titleFonts';

const bytes = (f: string) => new Uint8Array(readFileSync(f));

describe('アウトライン', () => {
  it('2次ベジエを3次に直して PDF の命令にする', () => {
    const ops = glyphToOps([
      { command: 'moveTo', args: [0, 0] },
      { command: 'quadraticCurveTo', args: [30, 30, 60, 0] },
      { command: 'closePath', args: [] },
    ]);
    expect(ops).toBe('0 0 m\n20 20 40 20 60 0 c\nh\nf');
    expect(glyphToOps([])).toBe('');
  });

  it('輪郭が空の字は「ない字」として Noto Sans JP で補う（フロップデザインフォントWEB の漢字）', async () => {
    const f = await openOutlineFont(bytes('public/fonts/extra/flop-design-web.otf'));
    expect(f.hasGlyphForCodePoint('あ'.codePointAt(0)!)).toBe(true);
    expect(f.hasGlyphForCodePoint('朝'.codePointAt(0)!)).toBe(false);
    expect(f.hasGlyphForCodePoint('。'.codePointAt(0)!)).toBe(false);
    expect(f.glyphForCodePoint('あ'.codePointAt(0)!).path.commands.length).toBeGreaterThan(0);
  });

  it('補う字の大きさ・ベースライン・太さを選んだフォントに合わせる', async () => {
    const noto = await openOutlineFont(bytes('public/fonts/NotoSansJP-Regular.ttf'));
    const cookieB = await openOutlineFont(bytes('public/fonts/extra/CookieandCream-B.otf'));
    expect(readWeightClass(bytes('public/fonts/extra/CookieandCream-B.otf'))).toBe(700);
    const fit = fallbackFit(cookieB, noto);
    expect(fit.scale).toBeGreaterThanOrEqual(0.85);
    expect(fit.scale).toBeLessThanOrEqual(1.15);
    expect(Math.abs(fit.dy)).toBeLessThanOrEqual(0.12);
    expect(fit.stroke).toBeGreaterThan(0);
    expect(fallbackFit(noto, noto)).toEqual({ scale: 1, dy: 0, stroke: 0 });
  });

  it('フォントファイルの場所', () => {
    const asago = TITLE_FONTS.find((f) => f.id === 'asago')!;
    expect(titleFontUrl(asago)).toBe('./fonts/extra/asago-honmaru-gothic.otf');
    expect(titleFontUrl(asago, { titleFonts: { asago: 'https://example.com/a.otf' } })).toBe('https://example.com/a.otf');
    expect(titleFontUrl(asago, { fontBaseUrl: '/f' })).toBe('/f/asago-honmaru-gothic.otf');
    expect(titleFontUrl(TITLE_FONTS[0])).toBeNull();
    for (const f of [...TITLE_FONTS, ...BODY_FONTS]) if (f.file) expect(() => readFileSync(`public/fonts/extra/${f.file}`)).not.toThrow();
  });
});
