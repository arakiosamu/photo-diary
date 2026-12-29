import type { Ymd } from './dates';

/** Drive に保存する1日分の JSON。 */
export interface DiaryEntryJson {
  app: 'photo-diary';
  version: 1;
  date: Ymd;
  text: string;
  /**
   * 写真の情報。写真そのもの（JPEG）は別のファイル。中継は photo というキーを写真の base64 に使うので、
   * 情報はこの名前で入れる（前の版の JSON の photo は読まない。大きさは JPEG から読む）
   */
  photoMeta: PhotoMeta | null;
  /**
   * 2枚以上の日だけ: 写真の情報を並び順どおりに全部（photos[0] は photoMeta と同じ）。それぞれの slot が置き場
   * （src/photoSlots.ts）。1枚の日・前の版の JSON にはこの項目がない
   */
  photos?: PhotoMeta[];
  /**
   * その日の文章のフォント（src/titleFonts.ts の BODY_FONTS の id）。ない日は、本を作る画面で選んだ本文フォント。
   * 前の版の JSON にはこの項目がない
   */
  font?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PhotoMeta {
  /** Drive 上の写真ファイル名（YYYY-MM-DD.jpg） */
  name: string;
  width: number;
  height: number;
  /** 元のファイル名（端末上） */
  originalName?: string;
  /** EXIF の向き（補正済み。参考のために残す） */
  originalOrientation?: number;
  /** 写真の置き場（1〜4。src/photoSlots.ts）。ない時は 1（その日の YYYY-MM-DD.jpg） */
  slot?: number;
}

export interface PrintPhoto { jpeg: Uint8Array; width: number; height: number }

/** PDF 書き出しに渡す1日分。 */
export interface PrintEntry {
  date: Ymd;
  text: string;
  /** 写真が1枚の日（前からの形）。photos があればそちらを使う */
  photo?: PrintPhoto;
  /** 写真（1〜4枚、並び順） */
  photos?: PrintPhoto[];
  /** その日の文章のフォント（BuildOptions.dayFonts の id）。なければ本全体の本文フォント */
  font?: string;
}

/** その日の写真（並び順。photos がなければ photo の1枚） */
export function printPhotos(e: Pick<PrintEntry, 'photo' | 'photos'>): PrintPhoto[] {
  const list = e.photos?.length ? e.photos : e.photo ? [e.photo] : [];
  return list.filter((p) => p && p.width > 0 && p.height > 0).slice(0, 4);
}
