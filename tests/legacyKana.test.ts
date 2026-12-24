import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openOutlineFont } from '../src/hbfont';
import { LEGACY_MAPS, legacySegments, remapFont, type LegacyMapId } from '../src/legacyKana';
import { BODY_FONTS } from '../src/titleFonts';

const open = (f: string) => openOutlineFont(new Uint8Array(readFileSync(`public/fonts/extra/${f}`)));
const cp = (s: string) => s.codePointAt(0)!;

const SEION = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん';
const DAKUON = 'がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽ';
const SMALL = 'ぁぃぅぇぉゃゅょっ';

describe('古い Mac のかなフォントの対応表', () => {
  const fonts: [LegacyMapId, string][] = [
    ['amayadori', 'AMAYA48.TTF'],
    ['cinetime', 'CINETIME.TTF'],
    ['sakuraKana', 'SAKURAh.TTF'],
    ['sakuraAlp', 'SAKURA.TTF'],
  ];

  it.each(fonts)('%s: 表の行き先の字形はどれも輪郭がある', async (id, file) => {
    const f = await open(file);
    for (const [uni, code] of LEGACY_MAPS[id]) {
      expect(f.hasGlyphForCodePoint(code), `U+${uni.toString(16)} → 0x${code.toString(16)}`).toBe(true);
    }
  });

  it.each(['amayadori', 'cinetime', 'sakuraKana'] as LegacyMapId[])('%s: ひらがな（清音・濁音・半濁音・小さいかな）と、ー、。がそろっている', (id) => {
    const m = LEGACY_MAPS[id];
    for (const ch of SEION + DAKUON + SMALL + 'ー、。') expect(m.has(cp(ch)), ch).toBe(true);
    // 表の行き先は重ならない（同じ字形に2つのかなを当てていない）。空白・濁点の重ね用だけは別
    const targets = [...m].filter(([u]) => u > 0x20 && u < 0x3099).map(([, c]) => c);
    expect(new Set(targets).size).toBe(targets.length);
  });

  it('JIS かなキーボードの配列どおり', () => {
    const m = LEGACY_MAPS.amayadori;
    expect(m.get(cp('ち'))).toBe(cp('a'));
    expect(m.get(cp('あ'))).toBe(cp('3'));
    expect(m.get(cp('ろ'))).toBe(cp('_'));
    expect(m.get(cp('ぶ'))).toBe(cp('"'));
    expect(m.get(cp('ー'))).toBe(cp('`'));
    expect(LEGACY_MAPS.sakuraKana.get(cp('ゔ'))).toBe(0xcd);
  });

  it('カタカナ・漢字・英数字はかなフォントでは描かない（Noto Sans JP で補う）', async () => {
    const f = remapFont([{ font: await open('AMAYA48.TTF'), map: LEGACY_MAPS.amayadori }]);
    expect(f.hasGlyphForCodePoint(cp('あ'))).toBe(true);
    for (const ch of 'カ朝a1A') expect(f.hasGlyphForCodePoint(cp(ch)), ch).toBe(false);
    // 「a」の位置の字形は「ち」として出てくる
    expect(f.glyphForCodePoint(cp('ち')).path.commands.length).toBeGreaterThan(0);
  });

  it('SAKURA はひらがなを SAKURAひらがな、英数字を SAKURA から取る（字形の番号は取り違えない）', async () => {
    const kana = await open('SAKURAh.TTF');
    const alp = await open('SAKURA.TTF');
    const f = remapFont([
      { font: kana, map: LEGACY_MAPS.sakuraKana },
      { font: alp, map: LEGACY_MAPS.sakuraAlp },
    ]);
    const a = f.glyphForCodePoint(cp('A'));
    expect(a.id).toBe(alp.glyphForCodePoint(cp('A')).id + 0x10000);
    expect(f.glyphForCodePoint(cp('ち')).id).toBe(kana.glyphForCodePoint(cp('a')).id);
    expect(f.hasGlyphForCodePoint(cp('１'))).toBe(true);
    expect(f.hasGlyphForCodePoint(cp('!'))).toBe(true);
    expect(f.hasGlyphForCodePoint(cp('カ'))).toBe(false);
    expect(f.hasGlyphForCodePoint(cp('「'))).toBe(false);
  });

  it('画面のプレビュー用に文字コードを置き換える', () => {
    const segs = legacySegments('あ漢Aち', [LEGACY_MAPS.sakuraKana, LEGACY_MAPS.sakuraAlp]);
    expect(segs).toEqual([
      { part: 0, text: '3' },
      { part: -1, text: '漢' },
      { part: 1, text: 'A' },
      { part: 0, text: 'a' },
    ]);
  });

  it('本文のフォントの候補に入っている', () => {
    expect(BODY_FONTS.filter((f) => f.legacy).map((f) => f.id)).toEqual(['amayadori', 'cinetime', 'sakura']);
    for (const f of BODY_FONTS) if (f.legacy?.extra) expect(() => readFileSync(`public/fonts/extra/${f.legacy!.extra!.file}`)).not.toThrow();
  });
});

