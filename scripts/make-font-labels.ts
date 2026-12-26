// フォントを選ぶ一覧で、名前をそのフォントで見せるための輪郭を作る: npm run font-labels
//   src/fontLabels.ts … フォントの id ごとに、名前を描いた SVG の path（1em = 100）
// フォントのファイル全部を画面で読まずに済むよう、名前の字だけを前もって輪郭にしておく。
// OS のフォント（ヒラギノ明朝）はデータを使わない（画面では CSS の文字で描く）。
import { readFileSync, writeFileSync } from 'node:fs';
import { BODY_FONTS, TITLE_FONTS, findFont, type TitleFontDef } from '../src/titleFonts';
import { openBodyOutline } from '../src/bodyFont';
import { openOutlineFont } from '../src/hbfont';
import { outlineFace, type OutlineFace } from '../src/svgText';
import type { OutlineFont } from '../src/textface';

const read = (rel: string) => new Uint8Array(readFileSync(new URL(rel, import.meta.url)));
const fontFile = (file: string) => read(`../public/fonts/extra/${file}`);
const SIZE = 100;
const ASCENT = 116;
const r = (v: number) => Math.round(v);

const main = async () => {
  const noto = await openOutlineFont(read('../public/fonts/NotoSansJP-Regular.ttf'));
  const all = new Map<string, TitleFontDef>();
  for (const f of [...TITLE_FONTS, ...BODY_FONTS]) if (f.file && !all.has(f.id)) all.set(f.id, f);
  const faces = new Map<string, { face: OutlineFace; font: OutlineFont | null }>();
  const faceOf = async (def: TitleFontDef): Promise<{ face: OutlineFace; font: OutlineFont | null }> => {
    const got = faces.get(def.id);
    if (got) return got;
    const extra = def.legacy?.extra;
    const font = await openBodyOutline(fontFile(def.file!), def.legacy ? { map: def.legacy.map, extra: extra ? { bytes: fontFile(extra.file), map: extra.map } : undefined } : null);
    const fb = def.fallbackId ? findFont(def.fallbackId) : undefined;
    let face: OutlineFace;
    if (fb && font) {
      const s = await faceOf(fb);
      face = outlineFace(font, noto, { font: s.font!, face: s.face });
    } else face = outlineFace(font, noto);
    const out = { face, font };
    faces.set(def.id, out);
    return out;
  };
  const labels: Record<string, { w: number; d: string }> = {};
  for (const def of all.values()) {
    const { face, font } = await faceOf(def);
    // 名前の字がそのフォントにない時（古い Mac のかなフォントの英字の名前など）は、かなの見本を添える
    const own = [...def.label].filter((c) => c.trim() && font?.hasGlyphForCodePoint(c.codePointAt(0)!)).length;
    const text = own * 2 >= [...def.label].filter((c) => c.trim()).length ? def.label : `${def.label} あいうえお`;
    const parts: string[] = [];
    for (const g of face.layout(text, SIZE)) {
      const cmds = g.glyph.path.commands;
      if (!cmds.length) continue;
      const p = (x: number, y: number) => `${r(g.x + x * g.scale)} ${r(ASCENT - g.dy - y * g.scale)}`;
      for (const c of cmds) {
        const a = c.args;
        switch (c.command) {
          case 'moveTo': parts.push(`M${p(a[0], a[1])}`); break;
          case 'lineTo': parts.push(`L${p(a[0], a[1])}`); break;
          case 'quadraticCurveTo': parts.push(`Q${p(a[0], a[1])} ${p(a[2], a[3])}`); break;
          case 'bezierCurveTo': parts.push(`C${p(a[0], a[1])} ${p(a[2], a[3])} ${p(a[4], a[5])}`); break;
          case 'closePath': parts.push('Z'); break;
        }
      }
    }
    labels[def.id] = { w: r(face.width(text, SIZE)), d: parts.join('') };
  }
  const body = Object.entries(labels).map(([id, v]) => `  ${JSON.stringify(id)}: { w: ${v.w}, d: ${JSON.stringify(v.d)} },`).join('\n');
  writeFileSync(
    new URL('../src/fontLabels.ts', import.meta.url),
    `// npm run font-labels で作るファイル（手で直さない）。フォントの名前を、そのフォントで描いた輪郭（1em = 100、高さ 150）\nexport const FONT_LABEL_HEIGHT = 150;\nexport const FONT_LABELS: Record<string, { w: number; d: string }> = {\n${body}\n};\n`,
  );
  console.log(Object.entries(labels).map(([id, v]) => `${id}: ${v.d.length} bytes`).join('\n'));
};
void main();
