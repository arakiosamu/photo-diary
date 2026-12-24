import { PDFDict, PDFDocument, PDFFont, PDFName, PDFPage, degrees, rgb, type RGB } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { loadSubsetter } from './subset';
import { CONTENT_W, DIARY, FONT_ASCENT, FONT_DESCENT, PAGE_H, PAGE_W, SAFE_MM, TRIM_BOX, contentLeft, fitPhoto, maxTextLines, mm, trimTopLeftToPdf } from './layout';
import { formatJa, formatJaShort } from './dates';
import { planPages, type Binding, type PagePlan } from './pagination';
import { normalizeText, sanitizeForFont } from './text';
export { sanitizeForFont };
import { wrapText } from './wrap';
import type { PrintEntry } from './types';
import type { CoverArt, Frame } from './coverDesign';
import { GlyphCache, mixedFace, type OutlineFont, type TextFace } from './textface';
import { openOutlineFont } from './hbfont';
import type { LegacyMapId } from './legacyKana';
import { openBodyOutline } from './bodyFont';

export interface BuildOptions {
  entries: PrintEntry[];
  binding: Binding;
  /** 表紙自動コース（1ページ目に表紙、最終ページに裏表紙） */
  covers: boolean;
  title: string;
  /** 表紙に書く期間 */
  from: string;
  to: string;
  /** 表紙・裏表紙の素材（なければ白地に文字だけ） */
  coverArt?: { front?: CoverArt; back?: CoverArt };
  /** ノンブル（ページ番号）を入れる */
  folio: boolean;
  /** Noto Sans JP（TrueType）全体 */
  fontBytes: Uint8Array;
  /** 表紙・裏表紙のタイトルと期間のフォント（OpenType/TrueType）。ない字は Noto Sans JP で補う */
  titleFontBytes?: Uint8Array | null;
  /** 日記の本文と日付のフォント。ない字は Noto Sans JP で補う */
  bodyFontBytes?: Uint8Array | null;
  /**
   * 本文のフォントが古い Mac のかなフォントのとき: 対応表（かな → 文字コード）と、2つ目のフォント
   * （SAKURA の英字など。bodyFontBytes の表にない字はこちら）。フォントとしては埋め込まず、アウトラインで描く
   */
  bodyLegacy?: { map: LegacyMapId; extra?: { bytes: Uint8Array; map: LegacyMapId } } | null;
  /**
   * 日ごとの文章のフォント（PrintEntry.font の id → フォント）。bytes が null なら Noto Sans JP だけ（「デフォルト」）。
   * 表にない id の日は、本全体の本文フォント（bodyFontBytes）で描く
   */
  dayFonts?: Record<string, { bytes: Uint8Array | null; legacy?: { map: LegacyMapId; extra?: { bytes: Uint8Array; map: LegacyMapId } } | null }>;
  /** harfbuzzjs の harfbuzz-subset.wasm */
  subsetWasm: Uint8Array | ArrayBuffer;
  /** 写真を埋め込む前に加工する（明るさ補正など）。JPEG を返す。 */
  transformPhoto?: (jpeg: Uint8Array) => Promise<Uint8Array>;
  onProgress?: (done: number, total: number) => void;
}

export interface BuildResult {
  bytes: Uint8Array;
  plan: PagePlan;
  report: BookReport;
}

/** 書き出したPDFについての見積もりと注意（書き出し前のチェックと同じ計算） */
export interface BookReport {
  /** 文章が枠に入りきらなかった日（入る行までだけ描いた） */
  overflow: { date: string; lines: number; maxLines: number }[];
  /** 印刷面積率の全ページ平均（0〜1）。docs/print-spec.md の「印刷面積率の見積もり」の測り方 */
  areaRatio: number;
}

const INK = rgb(0.13, 0.13, 0.13);
const SUB = rgb(0.4, 0.4, 0.4);

function setBoxes(page: PDFPage) {
  page.setMediaBox(0, 0, PAGE_W, PAGE_H);
  page.setBleedBox(0, 0, PAGE_W, PAGE_H);
  page.setTrimBox(TRIM_BOX.x, TRIM_BOX.y, TRIM_BOX.width, TRIM_BOX.height);
}

export interface TextLayout {
  size: number;
  lineGap: number;
  lines: string[];
  /** 枠に入る行数 */
  maxLines: number;
  /** 枠からあふれる（lines.length > maxLines） */
  overflow: boolean;
}

/** 文章を本文枠の幅で折り返す。文字は縮めない（10pt・行送り17pt）。あふれるかどうかも返す。 */
export function layoutText(text: string, face: Pick<TextFace, 'width'>): TextLayout {
  const size = DIARY.textSize;
  const lines = wrapText(text, mm(CONTENT_W), (s) => face.width(s, size), { hang: false });
  // 末尾の空行は数えない
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const maxLines = maxTextLines();
  return { size, lineGap: DIARY.lineGap, lines, maxLines, overflow: lines.length > maxLines };
}

function drawCentered(page: PDFPage, text: string, cf: TextFace, size: number, yFromTopMm: number, color = INK) {
  const w = cf.width(text, size);
  const p = trimTopLeftToPdf(0, yFromTopMm);
  cf.draw(page, text, { x: TRIM_BOX.x + (TRIM_BOX.width - w) / 2, y: p.y, size, color });
}

export async function buildDiaryPdf(opts: BuildOptions): Promise<BuildResult> {
  const entries = [...opts.entries].sort((a, b) => a.date.localeCompare(b.date));
  const plan = planPages(entries.length, opts.binding, opts.covers);

  // 使う文字を集めてフォントをサブセット化する
  const full = fontkit.create(opts.fontBytes as any) as unknown as { hasGlyphForCodePoint(cp: number): boolean };
  const hasGlyph = (cp: number) => full.hasGlyphForCodePoint(cp);
  const title = sanitizeForFont(opts.title || '写真日記', hasGlyph);
  const period = `${formatJaShort(opts.from)} 〜 ${formatJaShort(opts.to)}`;
  const texts = entries.map((e) => sanitizeForFont(normalizeText(e.text ?? ''), hasGlyph));
  const used = new Set<number>();
  const addChars = (s: string) => { for (const ch of s) used.add(ch.codePointAt(0)!); };
  addChars(title + period + '0123456789〓〜　 ');
  entries.forEach((e) => addChars(formatJa(e.date)));
  texts.forEach(addChars);
  const subset = await loadSubsetter(opts.subsetWasm as BufferSource);
  const fontBytes = subset(opts.fontBytes, used);

  // 表紙のフォント: 字はアウトライン（図形）にして描く。CFF の OpenType を CID フォントとして埋め込むと
  // 種類が食い違う（pdf-lib の制約）ため。製本直送.com も埋め込めないフォントはアウトライン化を求めている。
  // 選んだフォントは HarfBuzz で開いて、字形の輪郭を取り出す
  const titleOutline = opts.covers && opts.titleFontBytes ? await openOutlineFont(opts.titleFontBytes) : null;
  const bodyOutline = await openBodyOutline(opts.bodyFontBytes ?? null, opts.bodyLegacy ?? null);
  // 日ごとのフォント（記録の画面で選んだもの）
  const dayOutlines = new Map<string, OutlineFont | null>();
  for (const id of new Set(entries.map((e) => e.font).filter((f): f is string => !!f && !!opts.dayFonts?.[f]))) {
    const d = opts.dayFonts![id];
    dayOutlines.set(id, await openBodyOutline(d.bytes, d.legacy ?? null));
  }

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontBytes, { subset: false });
  const glyphs = new GlyphCache(doc);
  const metric = full as unknown as OutlineFont;
  const cf = mixedFace(titleOutline, font, metric, glyphs, 'title');
  const bf = mixedFace(bodyOutline, font, metric, glyphs, 'body');
  const dayFaces = new Map<string, TextFace>([...dayOutlines].map(([id, o]) => [id, mixedFace(o, font, metric, glyphs, `body:${id}`)]));
  /** その日の文章のフォント（選んでいない日は本全体の本文フォント） */
  const textFace = (e: PrintEntry) => (e.font && dayFaces.get(e.font)) || bf;
  doc.setTitle(opts.title || '写真日記');
  doc.setCreator('photo-diary');
  doc.setProducer('photo-diary (pdf-lib)');
  doc.setLanguage('ja-JP');

  const trimArea = TRIM_BOX.width * TRIM_BOX.height;
  const areas: number[] = [];
  const overflow: BookReport['overflow'] = [];
  const newPage = () => {
    const p = doc.addPage([PAGE_W, PAGE_H]);
    setBoxes(p);
    return p;
  };

  // 表紙
  if (opts.covers) {
    const cover = newPage();
    const front = opts.coverArt?.front;
    if (front) {
      const rect = await drawFullBleed(doc, cover, front);
      drawFrontText(cover, cf, title, period, rect, front);
      areas.push(1);
    } else {
      let size = 26;
      while (size > 12 && cf.width(title, size) > mm(118)) size -= 1;
      drawCentered(cover, title, cf, size, 88);
      drawCentered(cover, period, cf, 11, 102, SUB);
      areas.push((cf.width(title, size) * size * 1.45 + cf.width(period, 11) * 11 * 1.45) / trimArea);
    }
  }

  // 日記ページ（本文の1ページ目は奇数ページ。左綴じなので奇数はノドが左、偶数はノドが右）
  let done = 0;
  for (const [idx, entry] of entries.entries()) {
    const page = newPage();
    const bodyPage = idx + 1;
    const left = contentLeft(bodyPage);
    let area = 0;

    const dateText = formatJa(entry.date);
    const date = trimTopLeftToPdf(left, DIARY.dateBaseline);
    bf.draw(page, dateText, { x: date.x, y: date.y, size: DIARY.dateSize, color: INK });
    area += bf.width(dateText, DIARY.dateSize) * DIARY.dateSize * (FONT_ASCENT + FONT_DESCENT);

    if (entry.photo) {
      const bytes = opts.transformPhoto ? await opts.transformPhoto(entry.photo.jpeg) : entry.photo.jpeg;
      const img = await doc.embedJpg(bytes);
      const { width, height } = fitPhoto(img.width, img.height);
      const box = trimTopLeftToPdf(left, DIARY.photo.y);
      const x = box.x + (mm(DIARY.photo.w) - width) / 2;
      const y = box.y - mm(DIARY.photo.h) + (mm(DIARY.photo.h) - height) / 2;
      page.drawImage(img, { x, y, width, height });
      area += width * height;
    }

    const tf = textFace(entry);
    const t = layoutText(texts[idx], tf);
    if (t.overflow) overflow.push({ date: entry.date, lines: t.lines.length, maxLines: t.maxLines });
    const top = trimTopLeftToPdf(left, DIARY.text.y);
    const shown = t.lines.slice(0, t.maxLines);
    shown.forEach((line, i) => {
      if (!line) return;
      // 1行目のベースラインは、字面の上端（ascent）が枠の上端に来る位置
      tf.draw(page, line, { x: top.x, y: top.y - t.size * FONT_ASCENT - i * t.lineGap, size: t.size, color: INK });
    });
    if (shown.length) {
      const wMax = Math.max(...shown.map((l) => tf.width(l, t.size)));
      area += wMax * (t.size * (FONT_ASCENT + FONT_DESCENT) + (shown.length - 1) * t.lineGap);
    }

    if (opts.folio) area += drawFolio(page, font, bodyPage, left);
    areas.push(area / trimArea);
    done++;
    opts.onProgress?.(done, entries.length);
  }

  // 白紙（本文のページ数をそろえる）
  for (let i = 0; i < plan.blankPages; i++) { newPage(); areas.push(0); }

  // 裏表紙
  if (opts.covers) {
    const back = newPage();
    if (opts.coverArt?.back) {
      const rect = await drawFullBleed(doc, back, opts.coverArt.back);
      drawBackText(back, cf, opts.from, opts.to, rect, opts.coverArt.back);
      areas.push(1);
    } else {
      areas.push(0);
    }
  }

  doc.catalog.set(PDFName.of('PageLayout'), PDFName.of('TwoPageRight'));
  await doc.flush();
  markSubsetFont(doc, font, 0);
  const bytes = await doc.save({ useObjectStreams: false });
  const areaRatio = areas.reduce((a, b) => a + b, 0) / Math.max(1, areas.length);
  return { bytes, plan, report: { overflow, areaRatio } };
}

/** ページ番号（本文の何ページ目か）を地の余白の、内容の幅の中央に置く。描いた面積（pt²）を返す。 */
function drawFolio(page: PDFPage, font: PDFFont, n: number, left: number): number {
  const s = String(n);
  const w = font.widthOfTextAtSize(s, DIARY.folioSize);
  const p = trimTopLeftToPdf(left + CONTENT_W / 2, DIARY.folioBaseline);
  page.drawText(s, { x: p.x - w / 2, y: p.y, size: DIARY.folioSize, font, color: SUB });
  return w * DIARY.folioSize * (FONT_ASCENT + FONT_DESCENT);
}

/** サブセットしたフォントの名前に「ABCDEF+」形式のタグを付ける（PDF の決まり）。 */
function markSubsetFont(doc: PDFDocument, font: PDFFont, index: number) {
  const tag = 'PDIARY'.split('').map((c, i) => String.fromCharCode(65 + ((c.charCodeAt(0) + i * 7 + index * 3) % 26))).join('');
  const type0 = doc.context.lookup(font.ref, PDFDict);
  const rename = (dict: PDFDict, key: string) => {
    const v = dict.get(PDFName.of(key));
    if (v instanceof PDFName) {
      const name = v.decodeText();
      if (!/^[A-Z]{6}\+/.test(name)) dict.set(PDFName.of(key), PDFName.of(`${tag}+${name}`));
    }
  };
  rename(type0, 'BaseFont');
  const descendants = type0.lookup(PDFName.of('DescendantFonts')) as any;
  const cid = descendants.lookup(0, PDFDict) as PDFDict;
  rename(cid, 'BaseFont');
  const desc = cid.lookup(PDFName.of('FontDescriptor'), PDFDict);
  rename(desc, 'FontName');
  // pdf-lib は CFF の OpenType（.otf）をファイルごと入れるのに、種類を CIDFontType0C（生の CFF）と書く。
  // 中身に合わせて OpenType にする（PDF 1.6 以降の書き方）。
  const ff3 = desc.lookup(PDFName.of('FontFile3'));
  if (ff3 && 'dict' in (ff3 as any)) (ff3 as any).dict.set(PDFName.of('Subtype'), PDFName.of('OpenType'));
}

interface Rect { x: number; y: number; width: number; height: number }

/**
 * 素材画像を塗り足しまで全面に敷く（縦横比を保って、はみ出す分は左右か上下で切る）。
 * 文字を入れる枠の位置（PDF 座標）を返す。
 */
async function drawFullBleed(doc: PDFDocument, page: PDFPage, art: CoverArt): Promise<Rect> {
  const img = await doc.embedJpg(art.jpeg);
  const s = Math.max(PAGE_W / img.width, PAGE_H / img.height);
  const w = img.width * s;
  const h = img.height * s;
  const x = (PAGE_W - w) / 2;
  const y = (PAGE_H - h) / 2;
  page.drawImage(img, { x, y, width: w, height: h });
  const f: Frame = art.frame;
  return { x: x + f.x0 * w, y: y + (1 - f.y1) * h, width: (f.x1 - f.x0) * w, height: (f.y1 - f.y0) * h };
}

/** 安全域（仕上がり線の内側3mm）に収まるよう矩形を狭める。 */
function clampToSafe(r: Rect, pad: number): Rect {
  const lo = TRIM_BOX.x + mm(SAFE_MM) ;
  const x0 = Math.max(r.x + pad, lo);
  const y0 = Math.max(r.y + pad, TRIM_BOX.y + mm(SAFE_MM));
  const x1 = Math.min(r.x + r.width - pad, TRIM_BOX.x + TRIM_BOX.width - mm(SAFE_MM));
  const y1 = Math.min(r.y + r.height - pad, TRIM_BOX.y + TRIM_BOX.height - mm(SAFE_MM));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

const TEXT_COLORS = {
  navy: { main: rgb(0.13, 0.18, 0.38), sub: rgb(0.35, 0.37, 0.45) },
  gray: { main: rgb(0.22, 0.23, 0.27), sub: rgb(0.32, 0.33, 0.37) },
  white: { main: rgb(1, 1, 1), sub: rgb(0.9, 0.9, 0.92) },
};

function drawFrontText(page: PDFPage, cf: TextFace, title: string, period: string, frame: Rect, art: CoverArt) {
  const C = TEXT_COLORS[art.color];
  if (art.writing === 'vertical') return drawFrontVertical(page, cf, title, period, frame, C);
  const box = clampToSafe(frame, mm(7));
  const periodSize = 8.5;
  const gap = mm(4);
  let size = 26;
  let lines: string[] = [];
  const fits = (s: number) => (t: string) => cf.width(t, s);
  // 1行に入らなければ、空白で区切って行に分ける（語の途中で折り返さない）
  const words = title.split(/\s+/).filter(Boolean);
  for (; size >= 10; size -= 1) {
    lines = cf.width(title, size) <= box.width || size > 18 ? [title] : words;
    lines = lines.flatMap((l) => wrapText(l, box.width, fits(size)));
    const total = lines.length * size * 1.35 + gap + periodSize;
    if (total <= box.height && lines.length <= 3 && (lines.length === 1 || size <= 18)) break;
  }
  const blockH = lines.length * size * 1.35 - size * 0.35 + gap + periodSize;
  let y = box.y + (box.height + blockH) / 2 - size;
  const xOf = (t: string, s: number) => (art.align === 'left' ? box.x : box.x + (box.width - cf.width(t, s)) / 2);
  for (const l of lines) {
    cf.draw(page, l, { x: xOf(l, size), y, size, color: C.main });
    y -= size * 1.35;
  }
  y += size * 1.35 - gap - periodSize;
  cf.draw(page, period, { x: xOf(period, periodSize), y, size: periodSize, color: C.sub });
}

/**
 * 縦書きのタイトル。空白で区切った語を右から左へ列にする（2列目以降は小さく）。
 * 数字の連続は縦中横（1文字分の幅に横に並べる）。期間は枠の下に横書きで小さく入れる。
 */
function drawFrontVertical(page: PDFPage, cf: TextFace, title: string, period: string, frame: Rect, C: { main: RGB; sub: RGB }) {
  const box = clampToSafe(frame, mm(5));
  const periodSize = 7;
  const periodLines = period.split(' 〜 ').map((p, i) => (i ? '〜 ' + p : p));
  const periodH = periodLines.length * periodSize * 1.5 + mm(4);
  const columns = title.split(/\s+/).filter(Boolean);
  const colTokens = columns.map((c) => c.match(/[0-9A-Za-z]+|./gu) ?? []);
  const availH = box.height - periodH;
  // 1列目の文字の大きさ: 枠の幅と高さの両方に収まる最大
  const ratio = 0.62; // 2列目以降の大きさ
  const colGap = 0.35;
  const widthUnits = 1 + (columns.length - 1) * (ratio + colGap);
  let size = Math.min(30, box.width / widthUnits);
  const colHeight = (tokens: string[], s: number) => tokens.length * s * 1.08 + s * 0.3;
  while (size > 8 && colTokens.some((t, i) => colHeight(t, i ? size * ratio : size) > availH)) size -= 0.5;
  // 列を右から並べ、全体を枠の中央に置く
  const totalW = size * widthUnits;
  let xRight = box.x + (box.width + totalW) / 2;
  const top = box.y + box.height;
  colTokens.forEach((tokens, i) => {
    const s = i ? size * ratio : size;
    const cx = xRight - s / 2;
    let y = top - s * 1.2; // 1文字目のベースライン（字面の上端がフォントの ascent 分上に来る）
    for (const t of tokens) {
      if (/^[0-9A-Za-z]+$/.test(t)) {
        // 縦中横: 1文字分の幅に収める
        let ts = s;
        while (ts > 3 && cf.width(t, ts) > s * 0.95) ts -= 0.25;
        cf.draw(page, t, { x: cx - cf.width(t, ts) / 2, y: y + (s - ts) * 0.35, size: ts, color: C.main });
      } else {
        const rot = /[ー〜～—…‥]/.test(t);
        const w = cf.width(t, s);
        if (rot) {
          cf.draw(page, t, { x: cx - s * 0.35, y: y + s * 0.85, size: s, color: C.main, rotate: degrees(-90) });
        } else {
          cf.draw(page, t, { x: cx - w / 2, y, size: s, color: C.main });
        }
      }
      y -= s * 1.08;
    }
    xRight -= s + size * colGap;
  });
  let py = box.y + periodH - mm(4) - periodSize;
  for (const l of periodLines) {
    let ps = periodSize;
    while (ps > 5 && cf.width(l, ps) > box.width) ps -= 0.25;
    cf.draw(page, l, { x: box.x + (box.width - cf.width(l, ps)) / 2, y: py, size: ps, color: C.sub });
    py -= periodSize * 1.5;
  }
}

function drawBackText(page: PDFPage, cf: TextFace, from: string, to: string, frame: Rect, art: CoverArt) {
  if (frame.width <= 0 || frame.height <= 0) return; // 文字を入れない素材
  const box = clampToSafe(frame, mm(5));
  const oneLine = `${formatJaShort(from)} 〜 ${formatJaShort(to)}`;
  let lines = [oneLine];
  let size = 9;
  if (cf.width(oneLine, size) > box.width) lines = [formatJaShort(from), `〜 ${formatJaShort(to)}`];
  while (size > 6 && lines.some((l) => cf.width(l, size) > box.width)) size -= 0.5;
  const lh = size * 1.6;
  let y = box.y + (box.height + lines.length * lh - (lh - size)) / 2 - size;
  for (const l of lines) {
    const x = art.align === 'left' ? box.x : box.x + (box.width - cf.width(l, size)) / 2;
    cf.draw(page, l, { x, y, size, color: TEXT_COLORS[art.color].main });
    y -= lh;
  }
}
