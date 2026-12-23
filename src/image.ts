import { readJpegOrientation, orientationTransform, swapsDimensions } from './exif';
import { MAX_LONG_EDGE } from './layout';
import { applyLut, brightenLut } from './color';

export interface ProcessedPhoto {
  blob: Blob;
  width: number;
  height: number;
  /** 元画像の EXIF の向き（補正済み） */
  orientation: number;
  sourceWidth: number;
  sourceHeight: number;
}

/** 縮小後の大きさ（長辺を maxEdge に。拡大はしない）。 */
export function targetSize(w: number, h: number, maxEdge = MAX_LONG_EDGE): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.round(w * scale), height: Math.round(h * scale) };
}

async function decode(file: Blob, orientation: number): Promise<{ source: CanvasImageSource; width: number; height: number; applied: boolean }> {
  if (typeof createImageBitmap === 'function') {
    try {
      // Chrome は imageOrientation: 'from-image' で EXIF の向きを反映して読み込む
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      return { source: bmp, width: bmp.width, height: bmp.height, applied: true };
    } catch { /* 下の方法で読む */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    // 今のブラウザは <img> で EXIF の向きを反映する（image-orientation: from-image が既定）
    const applied = typeof CSS !== 'undefined' && CSS.supports('image-orientation', 'from-image');
    const swap = !applied && swapsDimensions(orientation);
    return {
      source: img,
      width: swap ? img.naturalHeight : img.naturalWidth,
      height: swap ? img.naturalWidth : img.naturalHeight,
      applied,
    };
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('写真の変換に失敗しました'))), 'image/jpeg', quality),
  );
}

/**
 * 選んだ写真を、向きを直して縮小した JPEG にする。
 * 長辺 2400px（写真枠 118x114mm で 500dpi 以上）を上限に、元が小さければそのまま。
 */
export async function processPhoto(file: Blob): Promise<ProcessedPhoto> {
  const head = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
  const orientation = readJpegOrientation(head);
  const img = await decode(file, orientation);
  const { width, height } = targetSize(img.width, img.height);
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  if (!img.applied && orientation !== 1) {
    const sx = width / img.width;
    ctx.scale(sx, sx);
    const rawW = swapsDimensions(orientation) ? img.height : img.width;
    const rawH = swapsDimensions(orientation) ? img.width : img.height;
    ctx.transform(...orientationTransform(orientation, rawW, rawH));
    ctx.drawImage(img.source, 0, 0, rawW, rawH);
  } else {
    ctx.drawImage(img.source, 0, 0, width, height);
  }
  if ('close' in img.source && typeof (img.source as ImageBitmap).close === 'function') (img.source as ImageBitmap).close();
  const blob = await toJpeg(canvas, 0.9);
  return { blob, width, height, orientation, sourceWidth: img.width, sourceHeight: img.height };
}

/** PDF 書き出し用: 写真を明るく補正した JPEG を返す。 */
export async function brightenJpeg(bytes: Uint8Array, strength: number): Promise<Uint8Array> {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
  const canvas = makeCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  applyLut(data.data, brightenLut(strength));
  ctx.putImageData(data, 0, 0);
  const blob = await toJpeg(canvas, 0.92);
  return new Uint8Array(await blob.arrayBuffer());
}
