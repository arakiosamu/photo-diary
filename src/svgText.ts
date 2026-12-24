import { fallbackFit, type OutlineFont, type OutlineGlyph } from './textface';
import { wrapText } from './wrap';
import { CONTENT_W, DIARY, FONT_ASCENT, maxTextLines, mm } from './layout';
import { normalizeText, sanitizeForFont } from './text';

/**
 * 画面で、その日の文章を PDF と同じ描き方で見せる（SVG）。
 * 選んだフォントの字は、PDF と同じ対応表を通した字形の輪郭で描き、そのフォントにない字（漢字など）は Noto Sans JP の輪郭で補う。
 * 補う字の大きさ・高さ・太らせ方も PDF（src/textface.ts の mixedFace）と同じ。折り返しも PDF と同じ（幅118mm・10pt・ぶら下げなし）。
 */
export interface OutlineFace {
  width(text: string, size: number): number;
  /** 1行分の字形（x は pt、y はベースラインからのずれ） */
  layout(text: string, size: number): { glyph: OutlineGlyph; key: string; x: number; dy: number; scale: number; stroke: number }[];
  /** Noto Sans JP にない字を「〓」にする（PDF と同じ） */
  sanitize(text: string): string;
}

export function outlineFace(primary: OutlineFont | null, noto: OutlineFont): OutlineFace {
  const fit = primary ? fallbackFit(primary, noto) : { scale: 1, dy: 0, stroke: 0 };
  const usePrimary = (cp: number) =>
    !!primary && (cp === 0x20 || cp === 0x3000 ? primary.hasGlyphForCodePoint(cp) : cp > 0x20 && primary.hasGlyphForCodePoint(cp));
  const each = (text: string, size: number, fn: (g: OutlineGlyph, key: string, adv: number, dy: number, scale: number, stroke: number) => void) => {
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (usePrimary(cp)) {
        const g = primary!.glyphForCodePoint(cp);
        fn(g, `p${g.id}`, (g.advanceWidth * size) / primary!.unitsPerEm, 0, size / primary!.unitsPerEm, 0);
      } else {
        const g = noto.glyphForCodePoint(cp);
        const fs = size * fit.scale;
        fn(g, `n${g.id}`, (g.advanceWidth * fs) / noto.unitsPerEm, fit.dy * size, fs / noto.unitsPerEm, fit.stroke * size);
      }
    }
  };
  return {
    width(text, size) {
      let w = 0;
      each(text, size, (_g, _k, adv) => { w += adv; });
      return w;
    },
    layout(text, size) {
      const out: ReturnType<OutlineFace['layout']> = [];
      let x = 0;
      each(text, size, (glyph, key, adv, dy, scale, stroke) => {
        out.push({ glyph, key, x, dy, scale, stroke });
        x += adv;
      });
      return out;
    },
    sanitize: (text) => sanitizeForFont(text, (cp) => noto.hasGlyphForCodePoint(cp)),
  };
}

const r = (v: number) => Math.round(v * 10) / 10;

/** 字形の輪郭を SVG の path にする（フォントの単位のまま。y は上向きなので、使う側で反転する）。 */
export function glyphPath(g: OutlineGlyph): string {
  const out: string[] = [];
  for (const c of g.path.commands) {
    const a = c.args.map(r);
    switch (c.command) {
      case 'moveTo': out.push(`M${a[0]} ${a[1]}`); break;
      case 'lineTo': out.push(`L${a[0]} ${a[1]}`); break;
      case 'quadraticCurveTo': out.push(`Q${a.join(' ')}`); break;
      case 'bezierCurveTo': out.push(`C${a.join(' ')}`); break;
      case 'closePath': out.push('Z'); break;
    }
  }
  return out.join('');
}

/** PDF の本文と同じ折り返し（src/pdf.ts の layoutText と同じ条件） */
export function wrapLikePdf(text: string, face: OutlineFace): { lines: string[]; maxLines: number } {
  const size = DIARY.textSize;
  const lines = wrapText(face.sanitize(normalizeText(text)), mm(CONTENT_W), (s) => face.width(s, size), { hang: false });
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return { lines, maxLines: maxTextLines() };
}

/**
 * 行を SVG のマークアップにする。座標は pt。同じ字形は <defs> に1回だけ置いて使い回す。
 * overflowFrom 行目以降は色を変える（枠に入らず印刷されない行）。
 */
export function linesSvg(
  lines: string[],
  face: OutlineFace,
  opts: { width: number; height: number; size?: number; lineGap?: number; overflowFrom?: number; boxLine?: number; label?: string; color?: string },
): string {
  const size = opts.size ?? DIARY.textSize;
  const gap = opts.lineGap ?? DIARY.lineGap;
  const defs = new Map<string, string>();
  const body: string[] = [];
  lines.forEach((line, i) => {
    const base = size * FONT_ASCENT + i * gap;
    const over = opts.overflowFrom !== undefined && i >= opts.overflowFrom;
    const parts: string[] = [];
    for (const g of face.layout(line, size)) {
      if (!g.glyph.path.commands.length) continue;
      if (!defs.has(g.key)) defs.set(g.key, glyphPath(g.glyph));
      const stroke = g.stroke ? ` stroke="currentColor" stroke-width="${r(g.stroke / g.scale)}"` : '';
      parts.push(`<use href="#${g.key}" transform="translate(${r(g.x)} ${r(base - g.dy)}) scale(${g.scale.toFixed(5)} ${(-g.scale).toFixed(5)})"${stroke}/>`);
    }
    body.push(`<g${over ? ' class="over"' : ''}>${parts.join('')}</g>`);
  });
  const ids = `t${Math.random().toString(36).slice(2, 8)}`;
  // id はページの中で重ならないようにする
  const defsMarkup = [...defs].map(([k, d]) => `<path id="${ids}${k}" d="${d}"/>`).join('');
  const bodyMarkup = body.join('').replaceAll('href="#', `href="#${ids}`);
  const boxLine = opts.boxLine !== undefined ? `<line class="box-line" x1="0" x2="${r(opts.width)}" y1="${r(opts.boxLine)}" y2="${r(opts.boxLine)}"/>` : '';
  const label = opts.label ? ` role="img" aria-label="${opts.label.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}"` : ' aria-hidden="true"';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r(opts.width)} ${r(opts.height)}" fill="${opts.color ?? 'currentColor'}"${label}><defs>${defsMarkup}</defs>${boxLine}${bodyMarkup}</svg>`;
}
