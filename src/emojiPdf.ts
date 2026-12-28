import upngModule from '@pdf-lib/upng';
import { PDFDocument, PDFPage, PDFRef, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } from 'pdf-lib';
import type { EmojiPainter } from './textface';

/**
 * 絵文字の絵（128×128 の PNG）を PDF に入れて置く。同じ絵は1回だけ入れて使い回す。
 * 本文のページは白地なので、透明の部分は白と重ねてから入れる（透明マスクを使わない。入稿の条件「透明効果なし」）。
 * 写真と見分けられるよう、画像の辞書に /PhotoDiaryEmoji true を付ける（scripts/check_pdf.py は写真の解像度の確かめから外す）。
 */
// CommonJS として読まれた時（Node の tsx）は default の中に入っている
const UPNG: typeof upngModule = (upngModule as unknown as { decode?: unknown }).decode ? upngModule : (upngModule as unknown as { default: typeof upngModule }).default;

export class EmojiImages implements EmojiPainter {
  private refs = new Map<string, PDFRef>();
  constructor(private doc: PDFDocument, private pngs: Map<string, Uint8Array>) {}

  /** 入れた絵の数 */
  get count(): number {
    return this.refs.size;
  }

  private ref(key: string): PDFRef | null {
    const cached = this.refs.get(key);
    if (cached) return cached;
    const png = this.pngs.get(key);
    if (!png) return null;
    const img = UPNG.decode(png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer);
    const rgba = new Uint8Array(UPNG.toRGBA8(img)[0]);
    const rgb = new Uint8Array(img.width * img.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      const a = rgba[i + 3];
      // 白地と重ねる（a=255 はそのまま、a=0 は白）
      rgb[j] = (rgba[i] * a + 255 * (255 - a) + 127) / 255;
      rgb[j + 1] = (rgba[i + 1] * a + 255 * (255 - a) + 127) / 255;
      rgb[j + 2] = (rgba[i + 2] * a + 255 * (255 - a) + 127) / 255;
    }
    const stream = this.doc.context.flateStream(rgb, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: img.width,
      Height: img.height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
      PhotoDiaryEmoji: true,
    });
    const ref = this.doc.context.register(stream);
    this.refs.set(key, ref);
    return ref;
  }

  draw(page: PDFPage, key: string, x: number, y: number, side: number): void {
    const ref = this.ref(key);
    if (!ref) return;
    const name = page.node.newXObject('Emoji', ref);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(side, 0, 0, side, x, y), drawObject(name), popGraphicsState());
  }
}

