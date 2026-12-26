import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFStream } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { buildDiaryPdf } from '../src/pdf';
import { embeddableKind } from '../src/textface';
import { openBodyOutline } from '../src/bodyFont';
import { outlineFace } from '../src/svgText';
import { collectionFace, faceByPostScriptName, isCollection, postScriptName } from '../src/fontFile';
import { BODY_FONTS, FALLBACK_FONTS, TITLE_FONTS, findFont } from '../src/titleFonts';
import { sampleEntries } from '../scripts/sample-data';
import type { OutlineFont } from '../src/textface';

const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
const extra = (f: string) => new Uint8Array(readFileSync(`public/fonts/extra/${f}`));
const base = { title: '写真日記', from: '2026-12-10', to: '2026-12-12', folio: true, fontBytes: font, subsetWasm, binding: 'saddle' as const, covers: false };
const noto = fontkit.create(font as any) as unknown as OutlineFont;
const shippori = extra('ShipporiMincho-Regular.ttf');
const kamome = extra('KamomeMincho-Free.ttf');
const HIRAGINO = '/System/Library/Fonts/ヒラギノ明朝 ProN.ttc';

/** PDF に埋め込んだフォントの一覧（名前・CIDFont の種類・FontFile の種類） */
async function fontsOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const out: { name: string; sub: string; file: string; fileSub?: string; cidToGid: boolean }[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type')) !== PDFName.of('Font')) continue;
    const fd = obj.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
    if (!fd) continue;
    const file = ['FontFile', 'FontFile2', 'FontFile3'].find((k) => fd.has(PDFName.of(k)))!;
    const stream = fd.lookup(PDFName.of(file)) as PDFStream;
    out.push({
      name: String(fd.get(PDFName.of('FontName'))).slice(1),
      sub: String(obj.get(PDFName.of('Subtype'))).slice(1),
      file,
      fileSub: stream.dict.get(PDFName.of('Subtype'))?.toString().slice(1),
      cidToGid: obj.has(PDFName.of('CIDToGIDMap')),
    });
  }
  return out;
}

describe('明朝体のフォント', () => {
  it('本文とタイトルの両方で選べ、どれにも特徴の1文がある。ヒラギノ明朝はファイルを持たない', () => {
    for (const id of ['shippori', 'bizudp', 'kamome', 'hiragino']) {
      expect(BODY_FONTS.some((f) => f.id === id)).toBe(true);
      expect(TITLE_FONTS.some((f) => f.id === id)).toBe(true);
    }
    for (const f of [...BODY_FONTS, ...TITLE_FONTS]) {
      expect(f.note.length).toBeLessThanOrEqual(40);
      // 説明は見た目の言葉で（出所や技術的な言い方は書かない）
      expect(f.note).not.toMatch(/古いMac|1バイト|標準|Chrome|OFL/);
      // 補いの注記（「漢字は○○」など）も書かない
      expect(f.note).not.toMatch(/補|Noto|漢字は|漢字と|以外は|PDF/);
    }
    const hira = BODY_FONTS.find((f) => f.id === 'hiragino')!;
    expect(hira.file).toBeNull();
    expect(hira.system).toEqual({ family: 'Hiragino Mincho ProN', postscript: 'HiraMinProN-W3' });
    expect(BODY_FONTS.find((f) => f.id === 'kamome')!.fallbackId).toBe('shippori');
  });

  it('しっぽり明朝・BIZ UDP明朝・かもめ明朝は埋め込める TrueType', () => {
    for (const f of ['ShipporiMincho-Regular.ttf', 'BIZUDPMincho-Regular.ttf', 'KamomeMincho-Free.ttf']) expect(embeddableKind(extra(f))).toBe('truetype');
    // CFF（Aiko）は、頼まれた時だけ埋め込む（ふだんは輪郭で描く）
    expect(embeddableKind(extra('AikoWeb.otf'))).toBe('cff');
  });

  it('PDF: 明朝体は輪郭ではなく、使った字だけのフォントとして埋め込む。かもめ明朝にない字は、しっぽり明朝で補う', async () => {
    const text = 'かもめ明朝で書く。　2026年12月21日、雨。ABC 全角スペースも';
    const entries = sampleEntries(3).map((e, i) => ({ ...e, text, font: ['kamome', 'bizudp', undefined][i] }));
    const { bytes } = await buildDiaryPdf({
      ...base,
      entries,
      bodyFontBytes: shippori,
      dayFonts: { kamome: { bytes: kamome, fallback: shippori }, bizudp: { bytes: extra('BIZUDPMincho-Regular.ttf') } },
    });
    const fonts = await fontsOf(bytes);
    const names = fonts.map((f) => f.name);
    for (const n of ['ShipporiMincho', 'BIZUDPMincho', 'Kamome']) expect(names.some((x) => new RegExp(`^[A-Z]{6}\\+${n}`, 'i').test(x))).toBe(true);
    expect(fonts.every((f) => f.file === 'FontFile2' && f.sub === 'CIDFontType2')).toBe(true);
    // 字は輪郭（Form XObject）で描かない
    const doc = await PDFDocument.load(bytes);
    for (let i = 0; i < 3; i++) expect(doc.getPage(i).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.keys().length ?? 0).toBe(1);
    // しっぽり明朝（約8.7MB）を丸ごと入れない
    expect(bytes.length).toBeLessThan(3 * 1024 * 1024);
  }, 120_000);

  it('画面: かもめ明朝にない字（漢字・数字・英字）は、しっぽり明朝の字形で描く', async () => {
    const k = (await openBodyOutline(kamome, null))!;
    const s = (await openBodyOutline(shippori, null))!;
    const face = outlineFace(k, noto, { font: s, face: outlineFace(s, noto) });
    const keys = face.layout('か雨2A', 10).map((g) => g.key);
    expect(keys[0]).toBe(`p${k.glyphForCodePoint('か'.codePointAt(0)!).id}`);
    expect(keys.slice(1)).toEqual(['雨', '2', 'A'].map((c) => `sp${s.glyphForCodePoint(c.codePointAt(0)!).id}`));
  }, 60_000);
});

describe('フォントファイルの道具（TTC）', () => {
  it('単独のフォントは PostScript 名で見分ける', () => {
    expect(isCollection(shippori)).toBe(false);
    expect(postScriptName(shippori)).toBe('ShipporiMincho-Regular');
    expect(faceByPostScriptName(shippori, 'ShipporiMincho-Regular')).toBe(shippori);
    expect(faceByPostScriptName(shippori, 'HiraMinProN-W3')).toBeNull();
  });

  it('TTC から1書体を取り出せる（2書体の TTC を作って確かめる）', () => {
    const a = kamome;
    const b = extra('BIZUDPMincho-Regular.ttf');
    const ttc = makeTtc([a, b]);
    expect(isCollection(ttc)).toBe(true);
    expect(postScriptName(collectionFace(ttc, 1))).toBe(postScriptName(b));
    const got = faceByPostScriptName(ttc, postScriptName(a)!)!;
    expect(embeddableKind(got)).toBe('truetype');
    expect((fontkit.create(got as any) as any).numGlyphs).toBe((fontkit.create(a as any) as any).numGlyphs);
  });

  // ヒラギノ明朝のファイルはリポジトリに入れない。この Mac にある時だけ確かめる（CI では飛ばす）
  it.skipIf(!existsSync(HIRAGINO))('ヒラギノ明朝（この Mac のファイル）: W3 を取り出し、CFF のまま使った字だけ埋め込む（CIDFontType0・FontFile3/OpenType）', async () => {
    const face = faceByPostScriptName(new Uint8Array(readFileSync(HIRAGINO)), 'HiraMinProN-W3')!;
    expect(face).not.toBeNull();
    expect(embeddableKind(face)).toBe('cff');
    const entries = sampleEntries(2).map((e) => ({ ...e, text: 'ヒラギノ明朝で書く。2026年12月21日、雨。' }));
    const { bytes } = await buildDiaryPdf({ ...base, entries, bodyFontBytes: face, embedCff: [face] });
    const hira = (await fontsOf(bytes)).find((f) => f.name.includes('HiraMinProN-W3'))!;
    expect(hira).toMatchObject({ sub: 'CIDFontType0', file: 'FontFile3', fileSub: 'OpenType', cidToGid: false });
    expect(hira.name).toMatch(/^[A-Z]{6}\+/);
    expect(bytes.length).toBeLessThan(2 * 1024 * 1024);
  }, 120_000);
});

/** 試し用に、フォントを並べた TTC を作る */
function makeTtc(fonts: Uint8Array[]): Uint8Array {
  const header = 12 + fonts.length * 4;
  let size = header;
  const offsets: number[] = [];
  for (const f of fonts) { offsets.push(size); size += (f.length + 3) & ~3; }
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out.set([0x74, 0x74, 0x63, 0x66]);
  dv.setUint32(4, 0x00010000);
  dv.setUint32(8, fonts.length);
  fonts.forEach((f, i) => {
    dv.setUint32(12 + i * 4, offsets[i]);
    // テーブルの位置を、TTC の先頭からの位置に直す
    const copy = f.slice();
    const cd = new DataView(copy.buffer);
    const num = cd.getUint16(4);
    for (let t = 0; t < num; t++) cd.setUint32(12 + t * 16 + 8, cd.getUint32(12 + t * 16 + 8) + offsets[i]);
    out.set(copy, offsets[i]);
  });
  return out;
}

describe('同じフォントを本文と表紙に', () => {
  it('1つの埋め込みを分け合い、本文の字も表紙の字も入る', async () => {
    const entries = sampleEntries(2).map((e) => ({ ...e, photo: undefined, text: '本文だけの字。　鬱蒼' }));
    const { bytes } = await buildDiaryPdf({ ...base, covers: true, title: '表題の字', entries, bodyFontBytes: shippori, titleFontBytes: shippori });
    const names = (await fontsOf(bytes)).map((f) => f.name);
    expect(names.filter((n) => n.includes('ShipporiMincho'))).toHaveLength(1);
  }, 120_000);
});

describe('漢字のないフォントの補い（見た目の近いフォントで）', () => {
  it('補い先はどれも、漢字入りで埋め込める TrueType。補うためだけのフォントは一覧に出さない', () => {
    const expected: Record<string, string> = { flop: 'zenmaru', aiko: 'hachimaru', cookieB: 'mochiy', amayadori: 'zenmaru', cinetime: 'klee', sakura: 'mochiy', cookie: 'mochiy', kohaku: 'yusei', kamome: 'shippori' };
    for (const [id, fb] of Object.entries(expected)) {
      const def = findFont(id)!;
      expect(def.fallbackId).toBe(fb);
      const target = findFont(fb)!;
      expect(embeddableKind(extra(target.file!))).toBe('truetype');
    }
    for (const f of FALLBACK_FONTS) {
      expect(BODY_FONTS.some((b) => b.id === f.id) || TITLE_FONTS.some((t) => t.id === f.id)).toBe(false);
      expect(embeddableKind(extra(f.file!))).toBe('truetype');
    }
    for (const id of ['zenmaru', 'hachimaru', 'yusei']) {
      expect(BODY_FONTS.some((f) => f.id === id)).toBe(true);
      expect(TITLE_FONTS.some((f) => f.id === id)).toBe(true);
    }
  });

  it('PDF: 輪郭で描くフォント（クッキー B）にない漢字は、もちポップのサブセットで描く（Noto Sans JP の字ではなく）', async () => {
    const entries = sampleEntries(1).map((e) => ({ ...e, photo: undefined, text: 'きょうは雪の日。' }));
    const { bytes } = await buildDiaryPdf({ ...base, entries, bodyFontBytes: extra('CookieandCream-B.otf'), bodyFontFallback: extra('MochiyPopOne-Regular.ttf') });
    expect((await fontsOf(bytes)).some((f) => /^[A-Z]{6}\+MochiyPopOne/.test(f.name))).toBe(true);
  }, 120_000);

  it('PDF: 古い Mac のかなフォント（CinemaTime）の、かな以外は Klee One で描く', async () => {
    const entries = sampleEntries(1).map((e) => ({ ...e, photo: undefined, text: 'きょうは雪。カタカナ 12' }));
    const { bytes } = await buildDiaryPdf({ ...base, entries, bodyFontBytes: extra('CINETIME.TTF'), bodyLegacy: { map: 'cinetime' }, bodyFontFallback: extra('KleeOne-Regular.ttf') });
    expect((await fontsOf(bytes)).some((f) => /^[A-Z]{6}\+KleeOne/.test(f.name))).toBe(true);
  }, 120_000);
});
