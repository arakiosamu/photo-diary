/**
 * 写真を明るくする補正のトーンカーブ（ガンマ）。
 * 中間調を持ち上げ、白と黒はそのままにする（白飛びさせない）。
 * strength 0 で無補正。0.12 で中間調（128）がおよそ 139 になる。
 */
export function brightenLut(strength: number): Uint8ClampedArray {
  const gamma = 1 / (1 + strength);
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.round(255 * Math.pow(i / 255, gamma));
  return lut;
}

export const DEFAULT_BRIGHTEN = 0.12;

/** RGBA の画素列に LUT を当てる（アルファはそのまま）。 */
export function applyLut(pixels: Uint8ClampedArray | Uint8Array, lut: Uint8ClampedArray): void {
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = lut[pixels[i]];
    pixels[i + 1] = lut[pixels[i + 1]];
    pixels[i + 2] = lut[pixels[i + 2]];
  }
}
