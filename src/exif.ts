/**
 * JPEG の EXIF から向き（Orientation, 1〜8）を読む。見つからなければ 1。
 */
export function readJpegOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return 1;
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset);
    if ((marker & 0xff00) !== 0xff00) return 1;
    const size = view.getUint16(offset + 2);
    if (marker === 0xffe1 && offset + 10 <= view.byteLength) {
      // "Exif\0\0"
      if (view.getUint32(offset + 4) === 0x45786966 && view.getUint16(offset + 8) === 0) {
        return readTiffOrientation(view, offset + 10, Math.min(view.byteLength, offset + 2 + size));
      }
    }
    if (marker === 0xffda) break; // 画像データの始まり
    offset += 2 + size;
  }
  return 1;
}

function readTiffOrientation(view: DataView, tiff: number, end: number): number {
  if (tiff + 8 > end) return 1;
  const order = view.getUint16(tiff);
  const little = order === 0x4949;
  if (!little && order !== 0x4d4d) return 1;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return 1;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    if (view.getUint16(entry, little) === 0x0112) {
      const v = view.getUint16(entry + 8, little);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** 向きに応じて、表示時の幅と高さが入れ替わるか。 */
export function swapsDimensions(orientation: number): boolean {
  return orientation >= 5 && orientation <= 8;
}

/**
 * 元画像（幅 w, 高さ h）を正しい向きで描くための canvas 変換行列 [a,b,c,d,e,f]。
 * canvas の大きさは swapsDimensions なら (h, w)、そうでなければ (w, h)。
 */
export function orientationTransform(
  orientation: number,
  w: number,
  h: number,
): [number, number, number, number, number, number] {
  switch (orientation) {
    case 2: return [-1, 0, 0, 1, w, 0];
    case 3: return [-1, 0, 0, -1, w, h];
    case 4: return [1, 0, 0, -1, 0, h];
    case 5: return [0, 1, 1, 0, 0, 0];
    case 6: return [0, 1, -1, 0, h, 0];
    case 7: return [0, -1, -1, 0, h, w];
    case 8: return [0, -1, 1, 0, 0, w];
    default: return [1, 0, 0, 1, 0, 0];
  }
}

/** JPEG の画素の大きさ（SOF マーカーから）。読めなければ null。 */
export function readJpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;
  let offset = 2;
  while (offset + 9 <= view.byteLength) {
    const marker = view.getUint16(offset);
    if ((marker & 0xff00) !== 0xff00) return null;
    if (marker === 0xffd8 || (marker >= 0xffd0 && marker <= 0xffd7) || marker === 0xff01) { offset += 2; continue; }
    const size = view.getUint16(offset + 2);
    // SOF0〜SOF15（DHT=C4・JPG=C8・DAC=CC を除く）
    if (marker >= 0xffc0 && marker <= 0xffcf && marker !== 0xffc4 && marker !== 0xffc8 && marker !== 0xffcc) {
      return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
    }
    if (marker === 0xffda) return null;
    offset += 2 + size;
  }
  return null;
}

/**
 * JPEG の EXIF から撮影日（DateTimeOriginal、なければ DateTime）を YYYY-MM-DD で読む。見つからなければ null。
 */
export function readJpegDateTaken(bytes: Uint8Array): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset);
    if ((marker & 0xff00) !== 0xff00) return null;
    const size = view.getUint16(offset + 2);
    if (marker === 0xffe1 && offset + 10 <= view.byteLength && view.getUint32(offset + 4) === 0x45786966 && view.getUint16(offset + 8) === 0) {
      return readTiffDate(view, offset + 10, Math.min(view.byteLength, offset + 2 + size));
    }
    if (marker === 0xffda) break;
    offset += 2 + size;
  }
  return null;
}

function readTiffDate(view: DataView, tiff: number, end: number): string | null {
  if (tiff + 8 > end) return null;
  const order = view.getUint16(tiff);
  const little = order === 0x4949;
  if (!little && order !== 0x4d4d) return null;
  const tags = (ifdOffset: number): Map<number, number> => {
    const m = new Map<number, number>();
    const ifd = tiff + ifdOffset;
    if (ifd + 2 > end) return m;
    const count = view.getUint16(ifd, little);
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      if (e + 12 > end) break;
      m.set(view.getUint16(e, little), e);
    }
    return m;
  };
  const ascii = (e: number): string | null => {
    const n = view.getUint32(e + 4, little);
    const at = n <= 4 ? e + 8 : tiff + view.getUint32(e + 8, little);
    if (at + Math.min(n, 19) > end) return null;
    let s = '';
    for (let i = 0; i < Math.min(n, 19); i++) s += String.fromCharCode(view.getUint8(at + i));
    return s;
  };
  const toYmd = (s: string | null) => {
    const m = s && /^(\d{4}):(\d{2}):(\d{2})/.exec(s);
    if (!m || m[1] === '0000') return null;
    return `${m[1]}-${m[2]}-${m[3]}`;
  };
  const ifd0 = tags(view.getUint32(tiff + 4, little));
  const exifPtr = ifd0.get(0x8769);
  if (exifPtr !== undefined) {
    const exif = tags(view.getUint32(exifPtr + 8, little));
    for (const tag of [0x9003, 0x9004]) {
      const e = exif.get(tag);
      const d = e !== undefined ? toYmd(ascii(e)) : null;
      if (d) return d;
    }
  }
  const dt = ifd0.get(0x0132);
  return dt !== undefined ? toYmd(ascii(dt)) : null;
}
