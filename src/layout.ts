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

/** 日記ページのレイアウト（仕上がり座標・mm）。 */
export const DIARY = {
  marginX: 15,
  dateTop: 14,
  dateSize: 11, // pt
  photo: { x: 15, y: 24, w: 118, h: 114 },
  text: { x: 15, y: 145, w: 118, h: 44 },
  textSize: 10, // pt（あふれる時は小さくする）
  minTextSize: 7,
  lineHeight: 1.7,
  folioBaseline: 200, // ノンブルのベースライン位置（上から）
  folioSize: 7.5,
};

/** 印刷で求める写真の実効解像度。 */
export const TARGET_DPI = 350;

/** 写真を写真枠に収めた時の描画サイズ（pt）。 */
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

/** 縮小時の長辺の画素数。どの縦横比でも写真枠で 350dpi を十分に超える。 */
export const MAX_LONG_EDGE = 2400;
