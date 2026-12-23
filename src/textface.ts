import { PDFDocument, PDFFont, PDFPage, PDFRef, TextRenderingMode, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, setFillingColor, setLineWidth, setStrokingColor, setTextRenderingMode, type RGB, type Degrees } from 'pdf-lib';

/**
 * 文字を描く仕組み。選んだフォント（表紙用・本文用）の字はアウトライン（図形）にして描き、
 * そのフォントにない字は1文字ずつ Noto Sans JP（埋め込みフォント）で補う。
 *
 * アウトラインにする理由: 選べるフォントは CFF の OpenType で、pdf-lib はこれを CID フォントとして
 * 正しく埋め込めない（種類が食い違い、印刷所の機械で問題になるおそれがある）。製本直送.com も
 * 埋め込めないフォントはアウトライン化するよう求めている。同じ字は1回だけ Form XObject にして使い回す。
 */
export interface TextFace {
  width(text: string, size: number): number;
  draw(page: PDFPage, text: string, o: { x: number; y: number; size: number; color: RGB; rotate?: Degrees }): void;
}

interface PathCommand { command: string; args: number[] }
export interface OutlineGlyph {
  id: number;
  advanceWidth: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  path: { commands: PathCommand[] };
}
export interface OutlineFont {
  unitsPerEm: number;
  /** OS/2 の太さ（400 が標準、700 が太字）。わかれば補う字の太さを合わせる */
  weightClass?: number;
  hasGlyphForCodePoint(cp: number): boolean;
  glyphForCodePoint(cp: number): OutlineGlyph;
}
/** 補う側のフォントの寸法を測るため（fontkit で開いた Noto Sans JP） */
export type MetricFont = OutlineFont;

/** 埋め込みフォント（Noto Sans JP）だけで描く。 */
export function pdfFontFace(font: PDFFont): TextFace {
  return {
    width: (t, s) => font.widthOfTextAtSize(t, s),
    draw: (page, t, o) => page.drawText(t, { x: o.x, y: o.y, size: o.size, font, color: o.color, rotate: o.rotate }),
  };
}

const n = (v: number) => (Math.round(v * 10) / 10).toString();

/** 字形の輪郭を PDF の描画命令にする（座標はフォントの単位、y は上向き）。 */
export function glyphToOps(cmds: PathCommand[]): string {
  const out: string[] = [];
  let cx = 0;
  let cy = 0;
  for (const c of cmds) {
    const a = c.args;
    switch (c.command) {
      case 'moveTo': out.push(`${n(a[0])} ${n(a[1])} m`); cx = a[0]; cy = a[1]; break;
      case 'lineTo': out.push(`${n(a[0])} ${n(a[1])} l`); cx = a[0]; cy = a[1]; break;
      case 'quadraticCurveTo': {
        // 2次ベジエを3次に直す
        const [qx, qy, x, y] = a;
        const c1x = cx + (2 / 3) * (qx - cx), c1y = cy + (2 / 3) * (qy - cy);
        const c2x = x + (2 / 3) * (qx - x), c2y = y + (2 / 3) * (qy - y);
        out.push(`${n(c1x)} ${n(c1y)} ${n(c2x)} ${n(c2y)} ${n(x)} ${n(y)} c`);
        cx = x; cy = y;
        break;
      }
      case 'bezierCurveTo': out.push(`${a.map(n).join(' ')} c`); cx = a[4]; cy = a[5]; break;
      case 'closePath': out.push('h'); break;
    }
  }
  if (out.length) out.push('f');
  return out.join('\n');
}

/** 字形ごとの Form XObject をドキュメントに1回だけ作る。 */
export class GlyphCache {
  private refs = new Map<string, PDFRef | null>();
  count = 0;
  constructor(private doc: PDFDocument) {}

  get(key: string, g: OutlineGlyph): PDFRef | null {
    if (this.refs.has(key)) return this.refs.get(key)!;
    const ops = glyphToOps(g.path.commands);
    let ref: PDFRef | null = null;
    if (ops) {
      const b = g.bbox;
      const stream = this.doc.context.flateStream(ops, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [Math.floor(b.minX), Math.floor(b.minY), Math.ceil(b.maxX), Math.ceil(b.maxY)],
        Resources: {},
      });
      ref = this.doc.context.register(stream);
      this.count++;
    }
    this.refs.set(key, ref);
    return ref;
  }
}

/** 補う字の大きさとベースラインの調整（選んだフォントのかな・英字の字面に合わせる）。 */
export interface FallbackFit {
  scale: number;
  dy: number;
  /** 補う字に付ける縁取りの太さ（文字の大きさに対する割合）。太いフォントに合わせて太らせる */
  stroke: number;
}

export function fallbackFit(primary: OutlineFont, metric: MetricFont): FallbackFit {
  const w = primary.weightClass ?? 400;
  const stroke = Math.max(0, Math.min(0.04, ((w - 400) / 300) * 0.028));
  for (const ch of ['あ', 'の', 'ア', 'a', 'x', 'A']) {
    const cp = ch.codePointAt(0)!;
    if (!primary.hasGlyphForCodePoint(cp) || !metric.hasGlyphForCodePoint(cp)) continue;
    const p = primary.glyphForCodePoint(cp).bbox;
    const m = metric.glyphForCodePoint(cp).bbox;
    const ph = (p.maxY - p.minY) / primary.unitsPerEm;
    const mh = (m.maxY - m.minY) / metric.unitsPerEm;
    if (ph <= 0 || mh <= 0) continue;
    const scale = Math.min(1.15, Math.max(0.85, ph / mh));
    // 字面の上下の中心をそろえる
    const pc = (p.maxY + p.minY) / 2 / primary.unitsPerEm;
    const mc = ((m.maxY + m.minY) / 2 / metric.unitsPerEm) * scale;
    return { scale, dy: Math.max(-0.12, Math.min(0.12, pc - mc)), stroke };
  }
  return { scale: 1, dy: 0, stroke };
}

/**
 * 選んだフォント（primary）で描き、ない字は fallback（埋め込みの Noto Sans JP）で補う。
 * primary が null なら fallback だけ。
 */
export function mixedFace(
  primary: OutlineFont | null,
  fallback: PDFFont,
  metric: MetricFont,
  cache: GlyphCache,
  cacheKey: string,
): TextFace {
  if (!primary) return pdfFontFace(fallback);
  const fit = fallbackFit(primary, metric);
  const has = (cp: number) => cp > 0x20 && primary.hasGlyphForCodePoint(cp);
  type Run = { outline: boolean; text: string };
  const runs = (text: string): Run[] => {
    const out: Run[] = [];
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      // 空白は選んだフォントにあればそちらの幅を使う
      const outline = cp === 0x20 || cp === 0x3000 ? primary.hasGlyphForCodePoint(cp) : has(cp);
      const last = out[out.length - 1];
      if (last && last.outline === outline) last.text += ch;
      else out.push({ outline, text: ch });
    }
    return out;
  };
  const upm = primary.unitsPerEm;
  const runWidth = (r: Run, size: number) => {
    if (!r.outline) return fallback.widthOfTextAtSize(r.text, size * fit.scale);
    let w = 0;
    for (const ch of r.text) w += primary.glyphForCodePoint(ch.codePointAt(0)!).advanceWidth;
    return (w * size) / upm;
  };
  return {
    width: (text, size) => runs(text).reduce((w, r) => w + runWidth(r, size), 0),
    draw(page, text, o) {
      const vertical = !!o.rotate && o.rotate.type === 'degrees' && o.rotate.angle === -90;
      let x = o.x;
      let y = o.y;
      for (const r of runs(text)) {
        if (r.outline) {
          const s = o.size / upm;
          for (const ch of r.text) {
            const g = primary.glyphForCodePoint(ch.codePointAt(0)!);
            const ref = cache.get(`${cacheKey}:${g.id}`, g);
            if (ref) {
              const name = page.node.newXObject('G', ref);
              // 縦書きの長音記号など（-90度回転）は [0 -s s 0] で回す
              const m = vertical ? [0, -s, s, 0, x, y] : [s, 0, 0, s, x, y];
              page.pushOperators(pushGraphicsState(), setFillingColor(o.color), concatTransformationMatrix(m[0], m[1], m[2], m[3], m[4], m[5]), drawObject(name), popGraphicsState());
            }
            const adv = g.advanceWidth * s;
            if (vertical) y -= adv;
            else x += adv;
          }
        } else {
          const fs = o.size * fit.scale;
          const off = fit.dy * o.size;
          if (fit.stroke > 0) {
            // 塗りと縁取りで太らせる（文字は文字のまま。Tr はテキスト状態なので q/Q で戻す）
            page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.FillAndOutline), setLineWidth(fit.stroke * o.size), setStrokingColor(o.color));
          }
          page.drawText(r.text, { x: vertical ? x + off : x, y: vertical ? y : y + off, size: fs, font: fallback, color: o.color, rotate: o.rotate });
          if (fit.stroke > 0) page.pushOperators(popGraphicsState());
          const w = fallback.widthOfTextAtSize(r.text, fs);
          if (vertical) y -= w;
          else x += w;
        }
      }
    },
  };
}

