// 本文のフォントを、画面と同じ描き方（src/svgText.ts）と、PDF に渡す形（BuildOptions の dayFonts）で開く（node 用。見本・測定・テストで使う）。
// ヒラギノ明朝は、この Mac にファイルがある時だけ（リポジトリには入れない）。
import { existsSync, readFileSync } from 'node:fs';
import { BODY_FONTS, findFont, type TitleFontDef } from '../src/titleFonts';
import { openBodyOutline } from '../src/bodyFont';
import { openOutlineFont } from '../src/hbfont';
import { bodyOutlineFace, outlineFace, type OutlineFace } from '../src/svgText';
import { sizeAdjust, trackingOf } from '../src/fontSizes';
import { faceByPostScriptName } from '../src/fontFile';
import type { OutlineFont } from '../src/textface';
import type { BuildOptions } from '../src/pdf';

const rd = (p: string) => new Uint8Array(readFileSync(p));
const fileCache = new Map<string, Uint8Array>();
export const fontFile = (f: string) => {
  if (!fileCache.has(f)) fileCache.set(f, rd(`public/fonts/extra/${f}`));
  return fileCache.get(f)!;
};
export const HIRAGINO = '/System/Library/Fonts/ヒラギノ明朝 ProN.ttc';
let hiragino: Uint8Array | null | undefined;
/** フォントのファイル（OS のフォントはこの Mac にあれば取り出す。なければ undefined） */
export function bodyFontBytes(def: TitleFontDef): Uint8Array | null | undefined {
  if (def.system) {
    if (!existsSync(HIRAGINO)) return undefined;
    if (hiragino === undefined) hiragino = faceByPostScriptName(rd(HIRAGINO), def.system.postscript);
    return hiragino ?? undefined;
  }
  return def.file ? fontFile(def.file) : null;
}

/** 本文のフォント（id）を PDF に渡す形（dayFonts の1つ分） */
export function dayFontOf(id: string): NonNullable<BuildOptions['dayFonts']>[string] {
  const def = BODY_FONTS.find((f) => f.id === id)!;
  const fb = def.fallbackId && !def.system ? findFont(def.fallbackId) : undefined;
  const ex = def.legacy?.extra;
  return {
    bytes: bodyFontBytes(def) ?? null,
    fallback: fb?.file ? fontFile(fb.file) : null,
    legacy: def.legacy ? { map: def.legacy.map, extra: ex ? { bytes: fontFile(ex.file), map: ex.map } : undefined } : null,
  };
}

let noto: Promise<OutlineFont> | null = null;
const raw = new Map<string, Promise<{ face: OutlineFace; font: OutlineFont | null }>>();
function rawOf(def: TitleFontDef): Promise<{ face: OutlineFace; font: OutlineFont | null }> {
  let p = raw.get(def.id);
  if (!p) {
    p = (async () => {
      noto ??= openOutlineFont(rd('public/fonts/NotoSansJP-Regular.ttf'));
      const n = await noto;
      let font: OutlineFont | null = null;
      if (def.system) font = await openOutlineFont(bodyFontBytes(def)!);
      else if (def.file) {
        const ex = def.legacy?.extra;
        font = await openBodyOutline(fontFile(def.file), def.legacy ? { map: def.legacy.map, extra: ex ? { bytes: fontFile(ex.file), map: ex.map } : undefined } : null);
      }
      const fb = def.fallbackId && !def.system ? findFont(def.fallbackId) : undefined;
      if (fb?.file && font) {
        const s = await rawOf(fb);
        return { face: outlineFace(font, n, { font: s.font!, face: s.face }), font };
      }
      return { face: outlineFace(font, n), font };
    })();
    raw.set(def.id, p);
  }
  return p;
}

/** 本文の字（画面と同じ。フォントごとの大きさと字間の補正、絵文字の絵つき） */
export async function bodyFaceOf(id: string): Promise<OutlineFace> {
  const def = BODY_FONTS.find((f) => f.id === id) ?? findFont(id)!;
  return bodyOutlineFace((await rawOf(def)).face, sizeAdjust(id), trackingOf(id));
}
