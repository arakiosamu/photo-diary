import type { OutlineFont, OutlineGlyph } from './textface';

/**
 * HarfBuzz（harfbuzzjs）でフォントを開き、字形の輪郭を取り出す。
 * fontkit は CID 形式の CFF（漢字の多い日本語フォントによくある）の字形を読めないことがあるため。
 * harfbuzzjs は必要になった時だけ読み込む（wasm 約450KB）。
 */
export async function openOutlineFont(bytes: Uint8Array): Promise<OutlineFont> {
  const hb = await import('harfbuzzjs');
  const blob = new hb.Blob(bytes);
  const face = new hb.Face(blob, 0);
  const font = new hb.Font(face);
  const upem = face.upem;
  const cache = new Map<number, OutlineGlyph>();
  const gidOf = (cp: number) => font.nominalGlyph(cp);
  return {
    unitsPerEm: upem,
    weightClass: readWeightClass(bytes),
    // 字形の番号があっても輪郭が空の字（Web 用の版で漢字が抜いてあるフォントなど）は「ない字」として扱う。
    // 空白類だけは輪郭が空でもよい。
    hasGlyphForCodePoint: (cp) => {
      const g = gidOf(cp);
      if (g === undefined || g === 0) return false;
      if (cp === 0x20 || cp === 0x3000 || cp === 0xa0) return true;
      return font.glyphToJson(g).length > 0;
    },
    glyphForCodePoint(cp) {
      const id = gidOf(cp) ?? 0;
      const hit = cache.get(id);
      if (hit) return hit;
      const ext = font.glyphExtents(id);
      const cmds = font.glyphToJson(id).map((c) => ({
        command: { M: 'moveTo', L: 'lineTo', Q: 'quadraticCurveTo', C: 'bezierCurveTo', Z: 'closePath' }[c.type] ?? c.type,
        args: c.values,
      }));
      const g: OutlineGlyph = {
        id,
        advanceWidth: font.glyphHAdvance(id),
        bbox: ext
          ? { minX: ext.xBearing, maxX: ext.xBearing + ext.width, maxY: ext.yBearing, minY: ext.yBearing + ext.height }
          : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
        path: { commands: cmds },
      };
      cache.set(id, g);
      return g;
    },
  };
}

/** OS/2 テーブルの usWeightClass を読む（なければ undefined）。 */
export function readWeightClass(bytes: Uint8Array): number | undefined {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.byteLength < 12) return undefined;
  const numTables = v.getUint16(4);
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (rec + 16 > v.byteLength) return undefined;
    if (v.getUint32(rec) === 0x4f532f32) { // 'OS/2'
      const off = v.getUint32(rec + 8);
      return off + 6 <= v.byteLength ? v.getUint16(off + 4) : undefined;
    }
  }
  return undefined;
}
