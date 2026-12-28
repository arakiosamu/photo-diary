import { PDFArray, PDFDict, PDFDocument, PDFFont, PDFName, PDFPage, PDFRef, TextRenderingMode, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, setFillingColor, setLineWidth, setStrokingColor, setTextRenderingMode, type RGB, type Degrees } from 'pdf-lib';
import { planLine } from './spacing';
import { emojiBox, isEmojiPlaceholder, placeholderKey } from './emoji';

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
    // 補う字が同じ行の中で跳ねないよう、かなの字面の高さに合わせる（古い Mac のかなフォントなど、小さいかなにも合わせられる範囲）
    const scale = Math.min(1.3, Math.max(0.7, ph / mh));
    // 字面の上下の中心をそろえる
    const pc = (p.maxY + p.minY) / 2 / primary.unitsPerEm;
    const mc = ((m.maxY + m.minY) / 2 / metric.unitsPerEm) * scale;
    return { scale, dy: Math.max(-0.12, Math.min(0.12, pc - mc)), stroke };
  }
  return { scale: 1, dy: 0, stroke };
}

/**
 * 字を埋め込めるフォントか。TrueType（glyf）か、CID で字形を選ぶ CFF の OpenType（ヒラギノ明朝など）で、
 * ライセンスが埋め込みを許す（OS/2 の fsType を見る）もの。
 * こういうフォントは、アウトラインにせず、使った字だけのサブセットを埋め込む。
 * 'cff' の時は埋め込んだあと fixCffFonts で PDF の辞書を直す（pdf-lib は TrueType として書くため）。
 */
export function embeddableKind(bytes: Uint8Array): 'truetype' | 'cff' | null {
  if (bytes.length < 12) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ver = dv.getUint32(0);
  if (ver !== 0x00010000 && ver !== 0x4f54544f) return null;
  const num = dv.getUint16(4);
  let glyf = false;
  let cff = false;
  let fsType = 0;
  for (let i = 0; i < num; i++) {
    const rec = 12 + i * 16;
    if (rec + 16 > bytes.length) return null;
    const tag = String.fromCharCode(bytes[rec], bytes[rec + 1], bytes[rec + 2], bytes[rec + 3]);
    if (tag === 'glyf') glyf = true;
    if (tag === 'CFF ') cff = true;
    if (tag === 'OS/2') {
      const off = dv.getUint32(rec + 8);
      if (off + 10 <= bytes.length) fsType = dv.getUint16(off + 8);
    }
  }
  // 0x0002: 埋め込み禁止（Restricted License）。0x0200: ビットマップのみ
  if ((fsType & 0x0002) !== 0 || (fsType & 0x0200) !== 0) return null;
  if (glyf) return 'truetype';
  if (cff && isCidKeyedCff(bytes)) return 'cff';
  return null;
}

/** 字を埋め込める TrueType か（embeddableKind の 'truetype'） */
export function canEmbedTrueType(bytes: Uint8Array): boolean {
  return embeddableKind(bytes) === 'truetype';
}

/** CFF が CID で字形を選ぶ形（ROS がある）か。名前で選ぶ形の CFF は、今までどおりアウトラインにする */
function isCidKeyedCff(bytes: Uint8Array): boolean {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const num = dv.getUint16(4);
  for (let i = 0; i < num; i++) {
    const rec = 12 + i * 16;
    if (String.fromCharCode(bytes[rec], bytes[rec + 1], bytes[rec + 2], bytes[rec + 3]) !== 'CFF ') continue;
    const off = dv.getUint32(rec + 8);
    // ヘッダ → Name INDEX → Top DICT INDEX の最初の DICT に ROS（12 30）があるか
    let p = off + bytes[off + 2];
    const skipIndex = () => {
      const count = dv.getUint16(p);
      if (count === 0) { p += 2; return null; }
      const offSize = bytes[p + 2];
      const readOff = (k: number) => { let v = 0; for (let j = 0; j < offSize; j++) v = (v << 8) | bytes[p + 3 + k * offSize + j]; return v; };
      const dataStart = p + 3 + (count + 1) * offSize - 1;
      const first = [dataStart + readOff(0), dataStart + readOff(1)];
      p = dataStart + readOff(count);
      return first;
    };
    skipIndex();
    const top = skipIndex();
    if (!top) return false;
    for (let k = top[0]; k < top[1] - 1; k++) if (bytes[k] === 12 && bytes[k + 1] === 30) return true;
    return false;
  }
  return false;
}

/**
 * pdf-lib は OpenType（CFF）のフォントも CIDFontType2 ＋ FontFile2（TrueType）として書く。
 * CID で字形を選ぶ CFF のフォントを、CIDFontType0 ＋ FontFile3（Subtype /OpenType）に直す。
 * サブセットは字形の番号を元のまま残して作る（番号＝CID。pdf-lib は字形の番号を文字コードにするため）。
 * doc.flush() のあと、save の前に呼ぶ。
 */
export function fixCffFonts(doc: PDFDocument, fonts: PDFFont[]): void {
  for (const f of fonts) {
    const type0 = doc.context.lookup(f.ref) as PDFDict | undefined;
    const desc = type0?.lookup(PDFName.of('DescendantFonts'), PDFArray)?.lookup(0, PDFDict);
    if (!desc || desc.get(PDFName.of('Subtype'))?.toString() !== '/CIDFontType2') continue;
    desc.set(PDFName.of('Subtype'), PDFName.of('CIDFontType0'));
    desc.delete(PDFName.of('CIDToGIDMap'));
    const fd = desc.lookup(PDFName.of('FontDescriptor'), PDFDict);
    const ref = fd.get(PDFName.of('FontFile2'));
    if (!ref) continue;
    fd.delete(PDFName.of('FontFile2'));
    fd.set(PDFName.of('FontFile3'), ref);
    const stream = doc.context.lookup(ref) as unknown as { dict: PDFDict };
    stream.dict.set(PDFName.of('Subtype'), PDFName.of('OpenType'));
  }
}

/**
 * 埋め込んだフォント（primaryFont、使った字だけのサブセット）で描き、ない字は fallback で補う
 * （Noto Sans JP、またはかもめ明朝に対するしっぽり明朝のように、別の埋め込みフォント）。
 * primary は字があるかどうかを見るのに使う（元のフォント全体）。fit は補う字の大きさと高さの合わせ方。
 */
export function embeddedMixedFace(primary: OutlineFont, primaryFont: PDFFont, fallback: TextFace, fit: FallbackFit): TextFace {
  type Run = { own: boolean; text: string };
  const runs = (text: string): Run[] => {
    const out: Run[] = [];
    for (const ch of text) {
      const own = primary.hasGlyphForCodePoint(ch.codePointAt(0)!);
      const last = out[out.length - 1];
      if (last && last.own === own) last.text += ch;
      else out.push({ own, text: ch });
    }
    return out;
  };
  const runWidth = (r: Run, size: number) => (r.own ? primaryFont.widthOfTextAtSize(r.text, size) : fallback.width(r.text, size * fit.scale));
  return {
    width: (text, size) => runs(text).reduce((w, r) => w + runWidth(r, size), 0),
    draw(page, text, o) {
      const vertical = !!o.rotate && o.rotate.type === 'degrees' && o.rotate.angle === -90;
      let x = o.x;
      let y = o.y;
      for (const r of runs(text)) {
        const w = runWidth(r, o.size);
        if (r.own) {
          page.drawText(r.text, { x, y, size: o.size, font: primaryFont, color: o.color, rotate: o.rotate });
        } else {
          const off = fit.dy * o.size;
          fallback.draw(page, r.text, { x: vertical ? x + off : x, y: vertical ? y : y + off, size: o.size * fit.scale, color: o.color, rotate: o.rotate });
        }
        if (vertical) y -= w;
        else x += w;
      }
    },
  };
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
  secondary?: { face: TextFace; font: OutlineFont },
): TextFace {
  if (!primary) return pdfFontFace(fallback);
  // 先に補うフォント（secondary。クッキー → もちポップ など）があれば、ない字はそちらで描く（太らせない）
  const fit = secondary ? { ...fallbackFit(primary, secondary.font), stroke: 0 } : fallbackFit(primary, metric);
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
    if (!r.outline) return secondary ? secondary.face.width(r.text, size * fit.scale) : fallback.widthOfTextAtSize(r.text, size * fit.scale);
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
          if (secondary) {
            secondary.face.draw(page, r.text, { x: vertical ? x + off : x, y: vertical ? y : y + off, size: fs, color: o.color, rotate: o.rotate });
            const w = secondary.face.width(r.text, fs);
            if (vertical) y -= w;
            else x += w;
            continue;
          }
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


/**
 * フォントの見た目の大きさをそろえる倍率（src/fontSizes.ts）を掛けた字。
 * 呼ぶ側は基準の大きさ（11pt）のまま使い、字の幅と描く大きさだけが k 倍になる（行送り・枠はそのまま）。
 */
export function scaledFace(face: TextFace, k: number): TextFace {
  if (k === 1) return face;
  return {
    width: (text, size) => face.width(text, size * k),
    draw: (page, text, o) => face.draw(page, text, { ...o, size: o.size * k }),
  };
}

/**
 * 字間をそろえた字（src/spacing.ts）。全角の字は「大きさ × t」の箱に入れ、補う字も同じ箱に入れる。
 * 送りも位置も変わらない字は、続けて1回で描く（Noto Sans JP などは今までと同じ描き方になる）。
 */
export function spacedFace(face: TextFace, t: number): TextFace {
  const plan = (text: string, size: number) => planLine(text, (ch) => face.width(ch, size), size, t);
  return {
    width: (text, size) => plan(text, size).reduce((w, p) => w + p.adv, 0),
    draw(page, text, o) {
      const vertical = !!o.rotate && o.rotate.type === 'degrees' && o.rotate.angle === -90;
      const at = (d: number) => (vertical ? { ...o, y: o.y - d } : { ...o, x: o.x + d });
      let pen = 0;
      let run = '';
      let runAt = 0;
      const flush = () => {
        if (run) face.draw(page, run, at(runAt));
        run = '';
      };
      for (const p of plan(text, o.size)) {
        if (Math.abs(p.off) < 1e-6 && Math.abs(p.adv - p.inner) < 1e-6) {
          if (!run) runAt = pen;
          run += p.ch;
        } else {
          flush();
          face.draw(page, p.ch, at(pen + p.off));
        }
        pen += p.adv;
      }
      flush();
    },
  };
}

/** 絵文字の絵を PDF に置く（src/emojiPdf.ts）。x・y は四角の左下、side は一辺（pt） */
export interface EmojiPainter {
  draw(page: PDFPage, key: string, x: number, y: number, side: number): void;
}

/**
 * 絵にする絵文字（src/emoji.ts で私用領域の1字に置き換えたもの）を絵で描き、ほかの字は face で描く。
 * 絵文字の送りは全角の箱の幅（大きさ × t）で、絵はその箱いっぱいの正方形にする。
 */
export function emojiFace(face: TextFace, t: number, painter: EmojiPainter): TextFace {
  type Run = { emoji: boolean; text: string };
  const runs = (text: string): Run[] => {
    const out: Run[] = [];
    for (const ch of text) {
      const emoji = isEmojiPlaceholder(ch.codePointAt(0)!);
      const last = out[out.length - 1];
      if (last && last.emoji === emoji && !emoji) last.text += ch;
      else out.push({ emoji, text: ch });
    }
    return out;
  };
  const runWidth = (r: Run, size: number) => (r.emoji ? size * t : face.width(r.text, size));
  return {
    width: (text, size) => runs(text).reduce((w, r) => w + runWidth(r, size), 0),
    draw(page, text, o) {
      const vertical = !!o.rotate && o.rotate.type === 'degrees' && o.rotate.angle === -90;
      let x = o.x;
      let y = o.y;
      for (const r of runs(text)) {
        const w = runWidth(r, o.size);
        if (r.emoji) {
          const b = emojiBox(o.size, w);
          painter.draw(page, placeholderKey(r.text.codePointAt(0)!), vertical ? x : x, vertical ? y - w : y + b.bottom, b.side);
        } else {
          face.draw(page, r.text, { ...o, x, y });
        }
        if (vertical) y -= w;
        else x += w;
      }
    },
  };
}

/** 本文の字: 字間をそろえ（t）、見た目の大きさをそろえる（k）。emoji があれば絵文字を絵で描く（大きさ・字間も同じ） */
export function bodyTextFace(face: TextFace, k: number, t: number, emoji?: EmojiPainter): TextFace {
  return scaledFace(spacedFace(emoji ? emojiFace(face, t, emoji) : face, t), k);
}
