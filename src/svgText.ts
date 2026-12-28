import { fallbackFit, type OutlineFont, type OutlineGlyph } from './textface';
import { planLine } from './spacing';
import { wrapText } from './wrap';
import { CONTENT_W, DIARY, FONT_ASCENT, maxTextLines, mm } from './layout';
import { normalizeText, sanitizeForFont } from './text';
import { emojiBox, emojiUrl, encodeEmoji, isEmojiPlaceholder, placeholderKey } from './emoji';

/**
 * 画面で、その日の文章を PDF と同じ描き方で見せる（SVG）。
 * 選んだフォントの字は、PDF と同じ対応表を通した字形の輪郭で描き、そのフォントにない字（漢字など）は Noto Sans JP の輪郭で補う。
 * 補う字の大きさ・高さ・太らせ方も PDF（src/textface.ts の mixedFace）と同じ。
 */
export interface OutlineFace {
  width(text: string, size: number): number;
  /** 1行分の字形（x は pt、y はベースラインからのずれ）。emoji は絵文字の絵（bottom はベースラインから絵の下端まで） */
  layout(text: string, size: number): LayoutItem[];
  /** 絵にできる絵文字を置き換えの1字にし（src/emoji.ts）、Noto Sans JP にない字を「〓」にする（PDF と同じ） */
  sanitize(text: string): string;
}

export interface LayoutItem {
  glyph: OutlineGlyph;
  key: string;
  x: number;
  dy: number;
  scale: number;
  stroke: number;
  emoji?: { key: string; bottom: number; side: number };
}

export function outlineFace(primary: OutlineFont | null, noto: OutlineFont, secondary?: { font: OutlineFont; face: OutlineFace }): OutlineFace {
  // 先に補うフォント（secondary）があれば、ない字はそちらの描き方（そこにもない字は Noto Sans JP）に任せる
  const fit = primary ? fallbackFit(primary, secondary?.font ?? noto) : { scale: 1, dy: 0, stroke: 0 };
  const usePrimary = (cp: number) =>
    !!primary && (cp === 0x20 || cp === 0x3000 ? primary.hasGlyphForCodePoint(cp) : cp > 0x20 && primary.hasGlyphForCodePoint(cp));
  const each = (text: string, size: number, fn: (g: OutlineGlyph, key: string, adv: number, dy: number, scale: number, stroke: number) => void) => {
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (usePrimary(cp)) {
        const g = primary!.glyphForCodePoint(cp);
        fn(g, `p${g.id}`, (g.advanceWidth * size) / primary!.unitsPerEm, 0, size / primary!.unitsPerEm, 0);
      } else if (secondary) {
        // 1字ずつ secondary で描き（送りは 0）、最後に secondary での幅だけ進める
        const fs = size * fit.scale;
        for (const it of secondary.face.layout(ch, fs)) fn(it.glyph, `s${it.key}`, 0, it.dy + fit.dy * size, it.scale, it.stroke);
        fn(EMPTY_GLYPH, 'sx', secondary.face.width(ch, fs), 0, 1, 0);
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
        if (glyph !== EMPTY_GLYPH) out.push({ glyph, key, x, dy, scale, stroke });
        x += adv;
      });
      return out;
    },
    sanitize: (text) => sanitizeForFont(encodeEmoji(text), (cp) => isEmojiPlaceholder(cp) || noto.hasGlyphForCodePoint(cp) || !!secondary?.font.hasGlyphForCodePoint(cp) || !!primary?.hasGlyphForCodePoint(cp)),
  };
}

/** 幅だけを進めるための空の字形（secondary に任せた字の送り） */
const EMPTY_GLYPH: OutlineGlyph = { id: -1, advanceWidth: 0, bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, path: { commands: [] } };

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

/** PDF の本文と同じ折り返し（src/pdf.ts の layoutText と同じ条件）。画面のプレビューの折り返しとは別で、あふれの確かめに使う */
export function wrapLikePdf(text: string, face: OutlineFace): { lines: string[]; maxLines: number } {
  const size = DIARY.textSize;
  const lines = wrapText(face.sanitize(normalizeText(text)), mm(CONTENT_W), (s) => face.width(s, size), { hang: false });
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return { lines, maxLines: maxTextLines() };
}

/**
 * 行を SVG のマークアップにする。同じ字形は <defs> に1回だけ置いて使い回す。
 */
export function linesSvg(
  lines: string[],
  face: OutlineFace,
  opts: { width: number; height: number; size?: number; lineGap?: number; label?: string; color?: string; emojiBase?: string },
): string {
  const size = opts.size ?? DIARY.textSize;
  const gap = opts.lineGap ?? DIARY.lineGap;
  const defs = new Map<string, string>();
  const body: string[] = [];
  lines.forEach((line, i) => {
    const base = size * FONT_ASCENT + i * gap;
    const parts: string[] = [];
    for (const g of face.layout(line, size)) {
      if (g.emoji) {
        const e = g.emoji;
        parts.push(`<image href="${emojiUrl(e.key, opts.emojiBase)}" x="${r(g.x)}" y="${r(base - e.bottom - e.side)}" width="${r(e.side)}" height="${r(e.side)}"/>`);
        continue;
      }
      if (!g.glyph.path.commands.length) continue;
      if (!defs.has(g.key)) defs.set(g.key, glyphPath(g.glyph));
      const stroke = g.stroke ? ` stroke="currentColor" stroke-width="${r(g.stroke / g.scale)}"` : '';
      parts.push(`<use href="#${g.key}" transform="translate(${r(g.x)} ${r(base - g.dy)}) scale(${g.scale.toFixed(5)} ${(-g.scale).toFixed(5)})"${stroke}/>`);
    }
    body.push(`<g>${parts.join('')}</g>`);
  });
  const ids = `t${Math.random().toString(36).slice(2, 8)}`;
  // id はページの中で重ならないようにする
  const defsMarkup = [...defs].map(([k, d]) => `<path id="${ids}${k}" d="${d}"/>`).join('');
  const bodyMarkup = body.join('').replaceAll('href="#', `href="#${ids}`);
  const label = opts.label ? ` role="img" aria-label="${opts.label.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}"` : ' aria-hidden="true"';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r(opts.width)} ${r(opts.height)}" fill="${opts.color ?? 'currentColor'}"${label}><defs>${defsMarkup}</defs>${bodyMarkup}</svg>`;
}

/** 見た目の大きさをそろえる倍率（src/fontSizes.ts）を掛けた字（画面。PDF の scaledFace と同じ） */
export function scaledOutlineFace(face: OutlineFace, k: number): OutlineFace {
  if (k === 1) return face;
  return {
    width: (text, size) => face.width(text, size * k),
    layout: (text, size) => face.layout(text, size * k),
    sanitize: face.sanitize,
  };
}

/** 字間をそろえた字（画面。PDF の spacedFace と同じ） */
export function spacedOutlineFace(face: OutlineFace, t: number): OutlineFace {
  return {
    width: (text, size) => planLine(text, (ch) => face.width(ch, size), size, t).reduce((w, p) => w + p.adv, 0),
    layout(text, size) {
      const out: ReturnType<OutlineFace['layout']> = [];
      let pen = 0;
      for (const p of planLine(text, (ch) => face.width(ch, size), size, t)) {
        for (const g of face.layout(p.ch, size)) out.push({ ...g, x: g.x + pen + p.off });
        pen += p.adv;
      }
      return out;
    },
    sanitize: face.sanitize,
  };
}

/**
 * 絵にする絵文字（置き換えの1字）を絵で描く字（画面。PDF の emojiFace と同じ大きさと位置）。
 * 絵は linesSvg が <image> にする（使った絵文字の分だけ、ブラウザが public/emoji/ から読む）。
 */
export function emojiOutlineFace(face: OutlineFace, t: number): OutlineFace {
  const split = (text: string) => {
    const out: { emoji: boolean; text: string }[] = [];
    for (const ch of text) {
      const emoji = isEmojiPlaceholder(ch.codePointAt(0)!);
      const last = out[out.length - 1];
      if (last && !emoji && !last.emoji) last.text += ch;
      else out.push({ emoji, text: ch });
    }
    return out;
  };
  return {
    width: (text, size) => split(text).reduce((w, r) => w + (r.emoji ? size * t : face.width(r.text, size)), 0),
    layout(text, size) {
      const out: LayoutItem[] = [];
      let pen = 0;
      for (const r of split(text)) {
        if (r.emoji) {
          const b = emojiBox(size, size * t);
          out.push({ glyph: EMPTY_GLYPH, key: 'e', x: pen, dy: 0, scale: 1, stroke: 0, emoji: { key: placeholderKey(r.text.codePointAt(0)!), ...b } });
          pen += size * t;
        } else {
          for (const g of face.layout(r.text, size)) out.push({ ...g, x: g.x + pen });
          pen += face.width(r.text, size);
        }
      }
      return out;
    },
    sanitize: face.sanitize,
  };
}

/** 本文の字（画面）: 字間をそろえ（t）、見た目の大きさをそろえる（k）、絵文字は絵にする。PDF の bodyTextFace と同じ */
export function bodyOutlineFace(face: OutlineFace, k: number, t: number): OutlineFace {
  return scaledOutlineFace(spacedOutlineFace(emojiOutlineFace(face, t), t), k);
}
