import { PDFDict, PDFDocument, PDFFont, PDFName, PDFPage, degrees, rgb, type RGB } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { loadSubsetter } from './subset';
import { sizeAdjust, trackingOf } from './fontSizes';
import { CONTENT_W, DIARY, TARGET_DPI, FONT_ASCENT, FONT_DESCENT, PAGE_H, PAGE_W, SAFE_MM, TRIM_BOX, contentLeft, maxTextLines, mm, photoDpis, photoRects, trimTopLeftToPdf } from './layout';
import { formatJa, formatJaShort } from './dates';
import { planPages, type Binding, type PagePlan } from './pagination';
import { graphemes, normalizeText } from './text';
import { findUnprintable } from './checks';
import { emojiKey, emojiKeysIn, encodeEmoji, isEmojiLike, isEmojiPlaceholder } from './emoji';
import { EmojiImages } from './emojiPdf';
import { openBodyOutline } from './bodyFont';
import { sanitizeForFont } from './text';
export { sanitizeForFont };
import { wrapText } from './wrap';
import { printPhotos, type PrintEntry } from './types';
import type { CoverArt, Frame } from './coverDesign';
import { bodyTextFace, GlyphCache, embeddableKind, embeddedMixedFace, fixCffFonts, fallbackFit, mixedFace, pdfFontFace, type OutlineFont, type TextFace } from './textface';
import { openOutlineFont } from './hbfont';
import type { LegacyMapId } from './legacyKana';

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
  /** 本文のフォントの id（見た目の大きさをそろえる倍率を引く。src/fontSizes.ts） */
  bodyFontId?: string;
  /** タイトル・本文のフォントにない字を、Noto Sans JP より先に補うフォント（かもめ明朝 → しっぽり明朝）。埋め込める TrueType の時だけ使う */
  titleFontFallback?: Uint8Array | null;
  bodyFontFallback?: Uint8Array | null;
  /**
   * 字を埋め込む CFF（CID）の OpenType のフォント（ヒラギノ明朝）。ここにないCFFのフォント（かなだけの飾りフォントなど）は、
   * 今までどおりアウトラインにする。TrueType（明朝体）は、ここになくても埋め込める時は埋め込む
   */
  embedCff?: Uint8Array[];
  /**
   * 本文のフォントが古い Mac のかなフォントのとき: 対応表（かな → 文字コード）と、2つ目のフォント
   * （SAKURA の英字など。bodyFontBytes の表にない字はこちら）。フォントとしては埋め込まず、アウトラインで描く
   */
  bodyLegacy?: { map: LegacyMapId; extra?: { bytes: Uint8Array; map: LegacyMapId } } | null;
  /**
   * 日ごとの文章のフォント（PrintEntry.font の id → フォント）。bytes が null なら Noto Sans JP だけ（「デフォルト」）。
   * 表にない id の日は、本全体の本文フォント（bodyFontBytes）で描く
   */
  dayFonts?: Record<string, { bytes: Uint8Array | null; legacy?: { map: LegacyMapId; extra?: { bytes: Uint8Array; map: LegacyMapId } } | null; fallback?: Uint8Array | null }>;
  /**
   * 絵文字の絵（public/emoji/<名前>.png）を読む。名前の一覧を受け取り、読めた分を返す（読めなかった絵文字は「〓」になる）。
   * ない時は、絵文字はすべて「〓」（今までどおり）
   */
  loadEmoji?: (keys: string[]) => Promise<Map<string, Uint8Array>>;
  /** harfbuzzjs の harfbuzz-subset.wasm */
  subsetWasm: Uint8Array | ArrayBuffer;
  /** 写真を埋め込む前に加工する（明るさ補正など）。JPEG を返す。 */
  transformPhoto?: (jpeg: Uint8Array) => Promise<Uint8Array>;
  onProgress?: (done: number, total: number) => void;
  /**
   * 月ごとの書き出し: 本の一部分だけを作る（つなげると、まとめて作ったのと同じ本になる）。
   * index 0 だけに表紙、最後（count-1）だけに白紙と裏表紙を入れる。ページ番号と左右は bodyStart から数える。
   */
  part?: { index: number; count: number; bodyStart: number; totalDiary: number };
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
  /** 絵を読めず「〓」にした絵文字（日ごと） */
  missingEmoji: { date: string; chars: string[] }[];
  /** PDF に入れた絵文字の絵の数（同じ絵は1回） */
  emojiImages: number;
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

/** 文章を本文枠の幅で折り返す。文字は縮めない（11pt・行送り17pt。face はフォントごとの倍率を掛けたもの）。あふれるかどうかも返す。 */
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

/** 書き出しとチェックで共通の下ごしらえ（並べ替え・字の置き換え・フォントのサブセットと読み込み）。 */
async function prepare(opts: BuildOptions, mode: 'check' | 'build') {
  const entries = [...opts.entries].sort((a, b) => a.date.localeCompare(b.date));
  const plan = planPages(opts.part ? opts.part.totalDiary : entries.length, opts.binding, opts.covers);

  // 使う文字を集めてフォントをサブセット化する
  const full = fontkit.create(opts.fontBytes as any) as unknown as { hasGlyphForCodePoint(cp: number): boolean };
  const hasGlyph = (cp: number) => full.hasGlyphForCodePoint(cp);
  const title = sanitizeForFont(opts.title || '写真日記', hasGlyph);
  const period = `${formatJaShort(opts.from)} 〜 ${formatJaShort(opts.to)}`;
  // 絵にできる絵文字は、私用領域の1字に置き換える（src/emoji.ts）。書き出しの時だけ、使った絵を読む
  // （チェックは絵の一覧だけで決める。読めなかった絵は、書き出しで「〓」にして知らせる）
  const raws = entries.map((e) => normalizeText(e.text ?? ''));
  const emojiKeys = new Set<string>();
  raws.forEach((t) => emojiKeysIn(encodeEmoji(t), emojiKeys));
  const loaded = mode === 'build' && emojiKeys.size && opts.loadEmoji ? await opts.loadEmoji([...emojiKeys]) : new Map<string, Uint8Array>();
  const usable = (key: string) => (mode === 'check' ? !!opts.loadEmoji : loaded.has(key));
  const keepEmoji = (cp: number) => isEmojiPlaceholder(cp) || hasGlyph(cp);
  const texts = raws.map((t) => sanitizeForFont(encodeEmoji(t, usable), keepEmoji));
  /** 絵にできず「〓」にした絵文字（絵のない並びと、読めなかった絵） */
  const missingEmoji = entries.flatMap((e, i) => {
    const chars = [...new Set(graphemes(raws[i]).filter((g) => { const k = emojiKey(g); return k ? !usable(k) : isEmojiLike(g); }))];
    return chars.length ? [{ date: e.date, chars }] : [];
  });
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
  const dayIds = [...new Set(entries.map((e) => e.font).filter((f): f is string => !!f && !!opts.dayFonts?.[f]))];
  const dayOutlines = new Map<string, OutlineFont | null>();
  for (const id of dayIds) {
    const d = opts.dayFonts![id];
    dayOutlines.set(id, await openBodyOutline(d.bytes, d.legacy ?? null));
  }

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontBytes, { subset: false });
  const glyphs = new GlyphCache(doc);
  const emojiImages = new EmojiImages(doc, loaded);
  const metric = full as unknown as OutlineFont;
  // TrueType で埋め込みが許されるフォント（明朝体など）は、使った字だけのサブセットを埋め込む（同じファイルは1回だけ）。
  // それ以外（CFF の OpenType・古い Mac のかなフォント）は、字をアウトラインにして描く
  const embedded = new Map<Uint8Array, Promise<PDFFont>>();
  const cffFonts: PDFFont[] = [];
  /** 使った字だけ埋め込んだフォント（Noto Sans JP のほか。名前に subset の印を付ける） */
  const subsetFonts: PDFFont[] = [];
  const embed = (bytes: Uint8Array, chars: Set<number>) => {
    if (!embedded.has(bytes)) {
      const cff = embeddableKind(bytes) === 'cff';
      // CFF（CID）のフォントは、字形の番号＝CID を保つため番号を元のまま残す
      const sub = subset(bytes, chars, cff ? { desubroutinize: true, retainGids: true } : {});
      // fontkit は中身のない字形（全角スペースなど）でも頭の 10 バイトを読む。glyf がファイルの最後だと、
      // 外を読んで止まる（しっぽり明朝の「　」）。後ろに 0 を足しておく（PDF の中では使われない）
      const padded = new Uint8Array(sub.length + 16);
      padded.set(sub);
      const p = doc.embedFont(padded, { subset: false });
      void p.then((f) => { subsetFonts.push(f); if (cff) cffFonts.push(f); });
      embedded.set(bytes, p);
    }
    return embedded.get(bytes)!;
  };
  const canEmbed = (bytes: Uint8Array) => {
    const kind = embeddableKind(bytes);
    return kind === 'truetype' || (kind === 'cff' && !!opts.embedCff?.includes(bytes));
  };
  const notoFace = pdfFontFace(font);
  // 先に補うフォント（埋め込む。そこにもない字は Noto Sans JP）。同じファイルは1回だけ開く
  const fallbackFaces = new Map<Uint8Array, Promise<{ face: TextFace; font: OutlineFont }>>();
  const fallbackFace = (fb: Uint8Array, chars: Set<number>) => {
    if (!fallbackFaces.has(fb)) {
      fallbackFaces.set(fb, (async () => {
        const fbOutline = await openOutlineFont(fb);
        return { face: embeddedMixedFace(fbOutline, await embed(fb, chars), notoFace, fallbackFit(fbOutline, metric)), font: fbOutline };
      })());
    }
    return fallbackFaces.get(fb)!;
  };
  const face = async (bytes: Uint8Array | null | undefined, legacy: unknown, outline: OutlineFont | null, key: string, chars: Set<number>, fallbackBytes?: Uint8Array | null): Promise<TextFace> => {
    // ない字を先に補うフォント（かもめ明朝 → しっぽり明朝、クッキー → もちポップ など）
    const secondary = outline && fallbackBytes && canEmbed(fallbackBytes) ? await fallbackFace(fallbackBytes, chars) : undefined;
    if (!(bytes && outline && !legacy && canEmbed(bytes))) return mixedFace(outline, font, metric, glyphs, key, secondary);
    if (secondary) return embeddedMixedFace(outline, await embed(bytes, chars), secondary.face, fallbackFit(outline, secondary.font));
    return embeddedMixedFace(outline, await embed(bytes, chars), notoFace, fallbackFit(outline, metric));
  };
  // 同じフォントを本文と表紙に使う時は1つの埋め込みを分け合うので、どちらも使った字全部（used）で作る
  const cf = await face(opts.covers ? opts.titleFontBytes : null, null, titleOutline, 'title', used, opts.titleFontFallback);
  // 本文（と日付）は、フォントごとの倍率で見た目の大きさをそろえる（行送り・枠はそのまま）
  const bf = bodyTextFace(await face(opts.bodyFontBytes, opts.bodyLegacy, bodyOutline, 'body', used, opts.bodyFontFallback), sizeAdjust(opts.bodyFontId), trackingOf(opts.bodyFontId), emojiImages);
  const dayFaces = new Map<string, TextFace>();
  for (const id of dayIds) {
    const d = opts.dayFonts![id];
    dayFaces.set(id, bodyTextFace(await face(d.bytes, d.legacy, dayOutlines.get(id)!, `body:${id}`, used, d.fallback), sizeAdjust(id), trackingOf(id), emojiImages));
  }
  /** その日の文章のフォント */
  const textFace = (e: PrintEntry) => (e.font && dayFaces.get(e.font)) || bf;
  return { entries, plan, hasGlyph, title, period, raws, texts, usable, missingEmoji, emojiImages, doc, font, cf, bf, textFace, cffFonts, subsetFonts };
}


/** 日記1ページで描くものの面積（pt²）。印刷面積率の見積もり（docs/print-spec.md）。 */
function diaryArea(bf: TextFace, tf: TextFace, font: PDFFont, entry: PrintEntry, t: TextLayout, bodyPage: number, folio: boolean): number {
  let area = bf.width(formatJa(entry.date), DIARY.dateSize) * DIARY.dateSize * (FONT_ASCENT + FONT_DESCENT);
  for (const r of photoRects(printPhotos(entry))) area += mm(r.width) * mm(r.height);
  const shown = t.lines.slice(0, t.maxLines);
  if (shown.length) {
    const wMax = Math.max(...shown.map((l) => tf.width(l, t.size)));
    area += wMax * (t.size * (FONT_ASCENT + FONT_DESCENT) + (shown.length - 1) * t.lineGap);
  }
  if (folio) {
    const w = font.widthOfTextAtSize(String(bodyPage), DIARY.folioSize);
    area += w * DIARY.folioSize * (FONT_ASCENT + FONT_DESCENT);
  }
  return area;
}

/** 書き出し前のチェックの結果 */
export interface BookCheck {
  plan: PagePlan;
  /** 1日ごとの折り返し（本文ページのプレビューにも使う） */
  /** dpi は、その日の写真のうちいちばん低いもの（写真がなければ null） */
  days: { date: string; text: string; lines: string[]; maxLines: number; bodyPage: number; dpi: number | null }[];
  overflow: BookReport['overflow'];
  /** 印刷できない字（PDF では「〓」になるか、省かれる） */
  unprintable: { date: string; chars: string[] }[];
  /** 写真枠（2枚以上の日は並べた大きさ）で 300dpi に届かない写真（日ごとに、いちばん低いもの） */
  lowDpi: { date: string; dpi: number }[];
  areaRatio: number;
  /** PDF の大きさの見積もり（バイト。写真の JPEG の合計＋1ページ 60KB。明るさ補正をすると少し変わる） */
  estimatedBytes: number;
}

/** 製本直送.com に入稿できる PDF の大きさの上限（1ファイル 1GB。docs/print-spec.md） */
export const MAX_PDF_BYTES = 1024 ** 3;

/**
 * 書き出し前のチェック。PDF と同じフォントで折り返しを測り、写真は大きさだけを見る（埋め込まない）。
 * 印刷面積率は buildDiaryPdf と同じ見積もり（表紙は素材があれば100%）。
 */
export async function checkBook(opts: BuildOptions): Promise<BookCheck> {
  const { entries, plan, hasGlyph, raws, texts, usable, font, bf, cf, title, period, textFace } = await prepare(opts, 'check');
  const trimArea = TRIM_BOX.width * TRIM_BOX.height;
  const areas: number[] = [];
  const days: BookCheck['days'] = [];
  const overflow: BookCheck['overflow'] = [];
  const unprintable: BookCheck['unprintable'] = [];
  const lowDpi: BookCheck['lowDpi'] = [];
  if (opts.covers) areas.push(opts.coverArt?.front ? 1 : coverTextArea(cf, title, period) / trimArea);
  entries.forEach((entry, idx) => {
    const bodyPage = idx + 1;
    const t = layoutText(texts[idx], textFace(entry));
    if (t.overflow) overflow.push({ date: entry.date, lines: t.lines.length, maxLines: t.maxLines });
    const bad = new Set<string>();
    // 絵にできる絵文字は印刷できる。ほかは、印刷できない字（src/checks.ts）とフォントにない字
    for (const g of graphemes(raws[idx])) {
      if (g === '\n') continue;
      const key = emojiKey(g);
      if (key && usable(key)) continue;
      if (key || findUnprintable(g).length) { bad.add(g); continue; }
      for (const ch of g) if (ch.codePointAt(0)! >= 0x20 && !hasGlyph(ch.codePointAt(0)!) && !/[\uFE00-\uFE0F\u200D]/u.test(ch)) bad.add(ch);
    }
    if (bad.size) unprintable.push({ date: entry.date, chars: [...bad] });
    const dpis = photoDpis(printPhotos(entry));
    const dpi = dpis.length ? Math.min(...dpis) : null;
    if (dpi !== null && dpi < TARGET_DPI) lowDpi.push({ date: entry.date, dpi: Math.round(dpi) });
    days.push({ date: entry.date, text: texts[idx], lines: t.lines, maxLines: t.maxLines, bodyPage, dpi });
    areas.push(diaryArea(bf, textFace(entry), font, entry, t, bodyPage, opts.folio) / trimArea);
  });
  for (let i = 0; i < plan.blankPages; i++) areas.push(0);
  if (opts.covers) areas.push(opts.coverArt?.back ? 1 : 0);
  const estimatedBytes = entries.reduce((n, e) => n + printPhotos(e).reduce((m, p) => m + p.jpeg.length, 0), 0) + plan.totalPages * 60 * 1024;
  return { plan, days, overflow, unprintable, lowDpi, areaRatio: areas.reduce((a, b) => a + b, 0) / Math.max(1, areas.length), estimatedBytes };
}

/** 素材なしの表紙の文字の面積（pt²） */
function coverTextArea(cf: TextFace, title: string, period: string): number {
  const size = coverTitleSize(cf, title);
  return cf.width(title, size) * size * 1.45 + cf.width(period, 11) * 11 * 1.45;
}

function coverTitleSize(cf: TextFace, title: string): number {
  let size = 26;
  while (size > 12 && cf.width(title, size) > mm(118)) size -= 1;
  return size;
}

export async function buildDiaryPdf(opts: BuildOptions): Promise<BuildResult> {
  const { entries, plan, title, period, texts, missingEmoji, emojiImages, doc, font, cf, bf, textFace, cffFonts, subsetFonts } = await prepare(opts, 'build');
  const part = opts.part;
  const first = !part || part.index === 0;
  const last = !part || part.index === part.count - 1;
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
  if (opts.covers && first) {
    const cover = newPage();
    const front = opts.coverArt?.front;
    if (front) {
      const rect = await drawFullBleed(doc, cover, front);
      drawFrontText(cover, cf, title, period, rect, front);
      areas.push(1);
    } else {
      const size = coverTitleSize(cf, title);
      drawCentered(cover, title, cf, size, 88);
      drawCentered(cover, period, cf, 11, 102, SUB);
      areas.push(coverTextArea(cf, title, period) / trimArea);
    }
  }

  // 日記ページ（本文の1ページ目は奇数ページ。左綴じなので奇数はノドが左、偶数はノドが右）
  let done = 0;
  for (const [idx, entry] of entries.entries()) {
    const page = newPage();
    const bodyPage = (part?.bodyStart ?? 1) + idx;
    const left = contentLeft(bodyPage);

    const dateText = formatJa(entry.date);
    const date = trimTopLeftToPdf(left, DIARY.dateBaseline);
    bf.draw(page, dateText, { x: date.x, y: date.y, size: DIARY.dateSize, color: INK });

    // 写真（1〜4枚）: 写真枠の中に並べる（src/photoLayout.ts。1枚なら枠に収めて真ん中）
    const photos = printPhotos(entry);
    if (photos.length) {
      const imgs: Awaited<ReturnType<typeof doc.embedJpg>>[] = [];
      for (const p of photos) imgs.push(await doc.embedJpg(opts.transformPhoto ? await opts.transformPhoto(p.jpeg) : p.jpeg));
      const box = trimTopLeftToPdf(left, DIARY.photo.y);
      photoRects(imgs.map((img) => ({ width: img.width, height: img.height }))).forEach((r, i) => {
        page.drawImage(imgs[i], { x: box.x + mm(r.x), y: box.y - mm(r.y + r.height), width: mm(r.width), height: mm(r.height) });
      });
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
    if (opts.folio) drawFolio(page, font, bodyPage, left);
    areas.push(diaryArea(bf, tf, font, entry, t, bodyPage, opts.folio) / trimArea);
    done++;
    opts.onProgress?.(done, entries.length);
  }

  // 白紙（本文のページ数をそろえる）
  if (last) for (let i = 0; i < plan.blankPages; i++) { newPage(); areas.push(0); }

  // 裏表紙
  if (opts.covers && last) {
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
  markSubsetFont(doc, font, part?.index ?? 0);
  subsetFonts.forEach((f, i) => markSubsetFont(doc, f, (part?.index ?? 0) + (i + 1) * 5));
  fixCffFonts(doc, cffFonts);
  const bytes = await doc.save({ useObjectStreams: false });
  const areaRatio = areas.reduce((a, b) => a + b, 0) / Math.max(1, areas.length);
  return { bytes, plan, report: { overflow, areaRatio, missingEmoji, emojiImages: emojiImages.count } };
}

/**
 * 月ごとに作った PDF（part で作った部分）を、順につないで1つの PDF にする。
 * ページはそのまま写す（塗り足し・仕上がりの枠もそのまま）。
 */
export async function mergePdfs(parts: Uint8Array[], title: string): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  for (const bytes of parts) {
    const src = await PDFDocument.load(bytes);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  out.setTitle(title || '写真日記');
  out.setCreator('photo-diary');
  out.setProducer('photo-diary (pdf-lib)');
  out.setLanguage('ja-JP');
  out.catalog.set(PDFName.of('PageLayout'), PDFName.of('TwoPageRight'));
  return out.save({ useObjectStreams: false });
}

/** ページ番号（本文の何ページ目か）を地の余白の、内容の幅の中央に置く。 */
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
