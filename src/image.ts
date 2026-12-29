import { readJpegDateTaken, readJpegOrientation, orientationTransform, swapsDimensions } from './exif';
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
  /** カレンダー用の小さな写真（長辺 THUMB_EDGE px） */
  thumb: Blob | null;
  /** EXIF の撮影日（YYYY-MM-DD）。なければ null */
  dateTaken: string | null;
}

/** カレンダー用の小さな写真の長辺 */
export const THUMB_EDGE = 200;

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

/** canvas からカレンダー用の小さな JPEG を作る。 */
async function thumbFrom(source: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  try {
    const t = targetSize(w, h, THUMB_EDGE);
    const c = makeCanvas(t.width, t.height);
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, t.width, t.height);
    return await toJpeg(c, 0.8);
  } catch {
    return null;
  }
}

/** JPEG（保存済みの写真）からカレンダー用の小さな JPEG を作る。 */
export async function makeThumb(jpeg: Blob): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(jpeg);
    const b = await thumbFrom(bmp, bmp.width, bmp.height);
    bmp.close();
    return b;
  } catch {
    return null;
  }
}

/**
 * 選んだ写真を、向きを直して縮小した JPEG にする。
 * canvas で描き直すので、EXIF（位置情報・撮影日・機種など）は新しい JPEG に入らない。
 * 長辺 2400px（写真枠 118x118mm で 500dpi 以上）を上限に、元が小さければそのまま。
 */
export async function processPhoto(file: Blob, opts: { maxEdge?: number; quality?: number } = {}): Promise<ProcessedPhoto> {
  const head = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
  const orientation = readJpegOrientation(head);
  const dateTaken = readJpegDateTaken(head);
  const img = await decode(file, orientation);
  const { width, height } = targetSize(img.width, img.height, opts.maxEdge ?? MAX_LONG_EDGE);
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
  const blob = await toJpeg(canvas, opts.quality ?? 0.9);
  const thumb = await thumbFrom(canvas, width, height);
  return { blob, width, height, orientation, sourceWidth: img.width, sourceHeight: img.height, thumb, dateTaken };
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
