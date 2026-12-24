import { describe, expect, it } from 'vitest';
import { graphemeCount, remaining, MAX_GRAPHEMES, normalizeText } from '../src/text';
import { addDays, formatJa, isYmd, monthBounds } from '../src/dates';
import { readJpegOrientation, orientationTransform, swapsDimensions } from '../src/exif';
import { planPages, satisfiesRule, PageCountError } from '../src/pagination';
import { wrapText } from '../src/wrap';
import { brightenLut, applyLut } from '../src/color';
import { CONTENT_W, DIARY, contentLeft, effectiveDpi, fitPhoto, MAX_LONG_EDGE, TARGET_DPI, PAGE_W, PAGE_H, mm } from '../src/layout';
import { targetSize } from '../src/image';
import { loadConfig } from '../src/config';

describe('文字数（書記素）', () => {
  it('絵文字や結合文字を1文字と数える', () => {
    expect(graphemeCount('あいう')).toBe(3);
    expect(graphemeCount('👨‍👩‍👧')).toBe(1);
    expect(graphemeCount('🇯🇵')).toBe(1);
    expect(graphemeCount('が')).toBe(1); // か + 結合濁点
    expect(graphemeCount('👍🏽')).toBe(1);
    expect(graphemeCount('葛󠄀')).toBe(1); // 異体字セレクタ付き
  });
  it('残り文字数', () => {
    expect(MAX_GRAPHEMES).toBe(200);
    expect(remaining('')).toBe(200);
    expect(remaining('あ'.repeat(200))).toBe(0);
    expect(remaining('🍊'.repeat(201))).toBe(-1);
  });
  it('改行コードをそろえる', () => {
    expect(normalizeText('a\r\nb\rc')).toBe('a\nb\nc');
    expect(graphemeCount('a\r\nb')).toBe(3);
  });
});

describe('日付', () => {
  it('形式と表示', () => {
    expect(isYmd('2026-12-23')).toBe(true);
    expect(isYmd('2026-02-30')).toBe(false);
    expect(formatJa('2026-12-23')).toBe('2026年12月23日（水）');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(monthBounds(2026, 1)).toEqual({ first: '2026-02-01', last: '2026-02-28' });
  });
});

/** テスト用: EXIF の向きだけを持つ JPEG のヘッダーを作る */
function jpegWithOrientation(o: number, little: boolean): Uint8Array {
  const tiff: number[] = little
    ? [0x49, 0x49, 0x2a, 0x00, 0x08, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, o, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    : [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 0x08, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0, 0, 0];
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = app1.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xe1, len >> 8, len & 0xff, ...app1, 0xff, 0xda, 0, 2]);
}

describe('EXIF の向き', () => {
  it('リトルエンディアン・ビッグエンディアンの両方を読む', () => {
    for (let o = 1; o <= 8; o++) {
      expect(readJpegOrientation(jpegWithOrientation(o, true))).toBe(o);
      expect(readJpegOrientation(jpegWithOrientation(o, false))).toBe(o);
    }
  });
  it('EXIF がなければ 1、JPEG でなければ 1', () => {
    expect(readJpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1);
    expect(readJpegOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
    expect(readJpegOrientation(new Uint8Array([]))).toBe(1);
  });
  it('変換行列が画素を正しい位置に運ぶ', () => {
    // 幅3・高さ2の画像の左上(0,0)の画素が、表示後どこに来るか
    const apply = (o: number, x: number, y: number) => {
      const [a, b, c, d, e, f] = orientationTransform(o, 3, 2);
      return [a * x + c * y + e, b * x + d * y + f];
    };
    expect(apply(1, 0, 0)).toEqual([0, 0]);
    expect(apply(3, 0, 0)).toEqual([3, 2]); // 180度
    expect(apply(6, 0, 0)).toEqual([2, 0]); // 時計回り90度: 左上は右上へ（canvas は 2x3）
    expect(apply(8, 0, 0)).toEqual([0, 3]); // 反時計回り90度: 左上は左下へ
    expect(swapsDimensions(6)).toBe(true);
    expect(swapsDimensions(3)).toBe(false);
  });
});

describe('ページ数の条件', () => {
  it('無線綴じ: 本文20〜500ページ、2の倍数。表紙・裏表紙を足す', () => {
    const p = planPages(7, 'perfect', true);
    expect(p).toMatchObject({ bodyPages: 20, blankPages: 13, totalPages: 22 });
    expect(planPages(21, 'perfect', true)).toMatchObject({ bodyPages: 22, blankPages: 1, totalPages: 24 });
    expect(planPages(500, 'perfect', true).blankPages).toBe(0);
    expect(() => planPages(501, 'perfect', true)).toThrow(PageCountError);
    expect(() => planPages(5, 'perfect', false)).toThrow(/表紙が必要/);
  });
  it('中綴じ: 4〜48ページ、4の倍数', () => {
    expect(planPages(1, 'saddle', false)).toMatchObject({ bodyPages: 4, blankPages: 3, totalPages: 4 });
    expect(planPages(7, 'saddle', false)).toMatchObject({ bodyPages: 8, totalPages: 8 });
    expect(planPages(7, 'saddle', true)).toMatchObject({ bodyPages: 8, totalPages: 10 });
    expect(planPages(48, 'saddle', false).blankPages).toBe(0);
    expect(() => planPages(49, 'saddle', false)).toThrow(/48ページまで/);
    expect(() => planPages(0, 'saddle', false)).toThrow(/日記がありません/);
  });
  it('どの日数でも条件を満たす', () => {
    for (let n = 1; n <= 500; n++) {
      expect(satisfiesRule(planPages(n, 'perfect', true))).toBe(true);
      if (n <= 48) {
        expect(satisfiesRule(planPages(n, 'saddle', false))).toBe(true);
        expect(satisfiesRule(planPages(n, 'saddle', true))).toBe(true);
      }
    }
  });
});

describe('折り返し', () => {
  const measure = (s: string) => Array.from(s).reduce((w, ch) => w + (/[ -~]/.test(ch) ? 0.5 : 1), 0);
  it('1文字単位で折り返す', () => {
    expect(wrapText('あいうえおかきくけこ', 4, measure)).toEqual(['あいうえ', 'おかきく', 'けこ']);
  });
  it('句読点を行頭に置かない（ぶら下げ）', () => {
    const lines = wrapText('あいうえ。かきく', 4, measure);
    expect(lines[1]?.[0]).not.toBe('。');
    expect(lines.every((l) => !/^[、。」]/.test(l))).toBe(true);
  });
  it('開き括弧を行末に置かない', () => {
    const lines = wrapText('あいう「えお」', 4, measure);
    expect(lines.every((l) => !l.endsWith('「'))).toBe(true);
  });
  it('英単語は分けない、改行は残す', () => {
    expect(wrapText('ab Takao', 3, measure)).toEqual(['ab', 'Takao']);
    const lines = wrapText('あいう Takao', 4, measure);
    expect(lines).toContain('Takao');
    expect(wrapText('一\n\n二', 10, measure)).toEqual(['一', '', '二']);
  });
});

describe('明るさ補正', () => {
  it('黒と白は変えず、中間調を明るくする', () => {
    const lut = brightenLut(0.12);
    expect(lut[0]).toBe(0);
    expect(lut[255]).toBe(255);
    expect(lut[128]).toBeGreaterThan(134);
    for (let i = 1; i < 256; i++) expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]);
    const px = new Uint8ClampedArray([128, 64, 200, 77]);
    applyLut(px, lut);
    expect(px[3]).toBe(77);
    expect(px[0]).toBe(lut[128]);
    expect(Array.from(brightenLut(0))).toEqual(Array.from({ length: 256 }, (_, i) => i));
  });
});

describe('解像度とレイアウト', () => {
  it('ページは塗り足し込み 154x216mm', () => {
    expect(PAGE_W).toBeCloseTo(mm(154), 5);
    expect(PAGE_H).toBeCloseTo(mm(216), 5);
  });
  it('余白はノド18・小口12mm。本文の奇数ページはノドが左、偶数ページはノドが右', () => {
    expect(CONTENT_W).toBe(118);
    expect(contentLeft(1)).toBe(18);
    expect(contentLeft(2)).toBe(12);
    expect(contentLeft(3)).toBe(18);
    expect(DIARY.photo).toMatchObject({ w: 118, h: 118 });
    expect(DIARY.text.y + DIARY.text.h).toBe(210 - 14);
  });
  it('写真枠 118x118mm に縦横比を保って収める（contain）', () => {
    for (const [w, h] of [[2400, 1800], [1800, 2400], [2400, 2400], [2400, 1000]]) {
      const f = fitPhoto(w, h);
      expect(f.width / f.height).toBeCloseTo(w / h, 6);
      expect(Math.max(f.width, f.height)).toBeCloseTo(mm(118), 6);
    }
  });
  it('長辺 2400px に縮小すれば、どの縦横比でも写真枠で 300dpi 以上', () => {
    for (const [w, h] of [[4000, 3000], [3000, 4000], [4000, 4000], [6000, 2000], [2000, 6000], [4032, 1816]]) {
      const t = targetSize(w, h);
      expect(Math.max(t.width, t.height)).toBe(MAX_LONG_EDGE);
      expect(effectiveDpi(t.width, t.height)).toBeGreaterThanOrEqual(TARGET_DPI);
    }
  });
  it('小さい写真は拡大しない（解像度不足は画面で警告）', () => {
    expect(targetSize(1200, 900)).toEqual({ width: 1200, height: 900 });
    expect(effectiveDpi(1200, 900)).toBeLessThan(TARGET_DPI);
  });
});

describe('config.json', () => {
  it('フォントの置き場所を読み、なくても動く', async () => {
    const ok = async () => new Response(JSON.stringify({ fontBaseUrl: '/f/', titleFonts: { asago: 'https://example.com/a.otf' } }));
    expect(await loadConfig(ok as typeof fetch)).toEqual({ fontBaseUrl: '/f/', titleFonts: { asago: 'https://example.com/a.otf' } });
    const missing = async () => new Response('not found', { status: 404 });
    expect(await loadConfig(missing as typeof fetch)).toEqual({ fontBaseUrl: undefined, titleFonts: undefined });
    const broken = async () => { throw new Error('offline'); };
    expect(await loadConfig(broken as typeof fetch)).toEqual({ fontBaseUrl: undefined, titleFonts: undefined });
  });
});
