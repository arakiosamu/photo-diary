import { layoutPhotos, type Rect, type Size } from './photoLayout';
/**
 * A5 冊子のページの寸法。製本直送.com の仕様（docs/print-spec.md）に合わせる。
 * 座標はすべて pt（1pt = 1/72 inch）。PDF の原点は左下。
 */
export const MM = 72 / 25.4;
export const mm = (v: number) => v * MM;

export const TRIM_W_MM = 148;
export const TRIM_H_MM = 210;
export const BLEED_MM = 3;
/** 裁断線の内側3mmが安全域。 */
export const SAFE_MM = 3;

export const PAGE_W = mm(TRIM_W_MM + BLEED_MM * 2); // 154mm
export const PAGE_H = mm(TRIM_H_MM + BLEED_MM * 2); // 216mm

export const TRIM_BOX = { x: mm(BLEED_MM), y: mm(BLEED_MM), width: mm(TRIM_W_MM), height: mm(TRIM_H_MM) };

/** 仕上がり（トリム）座標系での位置（左上原点、mm）を PDF 座標（左下原点、pt）に変える。 */
export function trimTopLeftToPdf(xMm: number, yMm: number): { x: number; y: number } {
  return { x: mm(BLEED_MM + xMm), y: PAGE_H - mm(BLEED_MM + yMm) };
}

/**
 * 日記ページのレイアウト（仕上がり 148x210mm に対する座標・mm、上から）。
 * 余白はノド18・小口12・天12・地14mm。左綴じなので、本文の奇数ページはノドが左、偶数ページはノドが右。
 * 写真・文字はこの余白の内側に、ページ番号は地の余白に置く。
 * 文字の上下は、フォントの字面の外側（Noto Sans JP の ascent 1.16em・descent 0.288em）まで余白の内側に収める。
 */
export const MARGIN = { gutter: 18, fore: 12, top: 12, bottom: 14 };
export const CONTENT_W = TRIM_W_MM - MARGIN.gutter - MARGIN.fore; // 118mm
export const FONT_ASCENT = 1.16;
export const FONT_DESCENT = 0.288;

export const DIARY = {
  dateSize: 11, // pt
  /** 日付のベースライン（上から）。字面の上端が天の余白（12mm）にかからない位置 */
  dateBaseline: 17,
  photo: { y: 20, w: 118, h: 118 },
  /**
   * 文章の枠（上から143mm〜地の余白の手前196mm）。基準は11pt・行送り17pt（フォントごとに見た目の大きさをそろえる倍率を掛ける。src/fontSizes.ts）。
   * 入らない日は 0.5pt ずつ 8.5pt まで小さくする（TEXT_SIZES。行送りも同じ割合）。8.5pt でも入らない時は、書き出し前に知らせる
   */
  text: { y: 143, h: 53 },
  textSize: 11, // pt
  lineGap: 17, // pt
  folioBaseline: 203, // ページ番号のベースライン（上から。地の余白 196〜210mm の中）
  folioSize: 7.5,
};

/** 本文の何ページ目か（1から）で、内容の左端（仕上がりの左端から mm）を返す。奇数はノドが左。 */
export function contentLeft(bodyPage: number): number {
  return bodyPage % 2 === 1 ? MARGIN.gutter : MARGIN.fore;
}

/** 文章の枠に入る行数（既定は11pt・行送り17pt。1行目の字面の上端から最終行の字面の下端まで） */
export function maxTextLines(size: number = DIARY.textSize, gap: number = DIARY.lineGap): number {
  const box = mm(DIARY.text.h);
  return Math.floor((box - size * (FONT_ASCENT + FONT_DESCENT)) / gap + 1e-9) + 1;
}

/** 本文の字の大きさの候補（pt。大きい順）。文章が枠に入る、いちばん大きいものを使う */
export const TEXT_SIZES = [11, 10.5, 10, 9.5, 9, 8.5] as const;
/** いちばん小さい字（これでも入らない日は、入る行までだけ印刷する） */
export const MIN_TEXT_SIZE = TEXT_SIZES[TEXT_SIZES.length - 1];

/** 字の大きさに合わせた行送り（17pt × 大きさ/11） */
export function lineGapFor(size: number): number {
  return (DIARY.lineGap * size) / DIARY.textSize;
}

/** 文章の枠での組み方（字の大きさ・行送り・折り返した行） */
export interface FittedText {
  size: number;
  lineGap: number;
  lines: string[];
  /** その大きさで枠に入る行数 */
  maxLines: number;
  /** いちばん小さい字でも枠からあふれる（lines.length > maxLines） */
  overflow: boolean;
}

/**
 * 文章が枠に入る、いちばん大きい字（TEXT_SIZES）を選ぶ。wrap(size) はその大きさで枠の幅に折り返した行。
 * PDF・書き出し前のチェック・画面のプレビュー・保存の時の目安で同じ選び方をする。末尾の空行は数えない。
 */
export function fitText(wrap: (size: number) => string[]): FittedText {
  let last: FittedText | null = null;
  for (const size of TEXT_SIZES) {
    const lines = wrap(size);
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    const lineGap = lineGapFor(size);
    const maxLines = maxTextLines(size, lineGap);
    last = { size, lineGap, lines, maxLines, overflow: lines.length > maxLines };
    if (!last.overflow) return last;
  }
  return last!;
}

/** 印刷で求める写真の実効解像度（依頼: 印刷サイズで 300dpi 以上）。 */
export const TARGET_DPI = 300;

/** 写真を写真枠に収めた時の描画サイズ（pt）。縦横比を保ち、切り抜かない（contain）。 */
export function fitPhoto(pxW: number, pxH: number, boxWmm = DIARY.photo.w, boxHmm = DIARY.photo.h) {
  const bw = mm(boxWmm);
  const bh = mm(boxHmm);
  const scale = Math.min(bw / pxW, bh / pxH);
  return { width: pxW * scale, height: pxH * scale };
}

/** 写真枠に収めた時の実効解像度（dpi）。 */
export function effectiveDpi(pxW: number, pxH: number): number {
  const { width } = fitPhoto(pxW, pxH);
  return pxW / (width / 72);
}

/** 縮小時の長辺の画素数。どの縦横比でも写真枠（118mm）で 500dpi 以上になる。 */
export const MAX_LONG_EDGE = 2400;

/**
 * その日の写真（1〜4枚、並び順）を写真枠に並べた位置（写真枠の左上から、mm）。並べ方は src/photoLayout.ts。
 * 1枚の時は fitPhoto と同じ（枠に収めて真ん中）。
 */
export function photoRects(sizes: Size[]): Rect[] {
  return layoutPhotos(sizes, DIARY.photo.w, DIARY.photo.h)?.rects ?? [];
}

/** 並べた時の、写真ごとの実効解像度（dpi） */
export function photoDpis(sizes: Size[]): number[] {
  return photoRects(sizes).map((r, i) => Math.min(sizes[i].width / (r.width / 25.4), sizes[i].height / (r.height / 25.4)));
}
