import type { Ymd } from './dates';

/** Drive に保存する1日分の JSON。 */
export interface DiaryEntryJson {
  app: 'photo-diary';
  version: 1;
  date: Ymd;
  text: string;
  photo: PhotoMeta | null;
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
}

/** PDF 書き出しに渡す1日分。 */
export interface PrintEntry {
  date: Ymd;
  text: string;
  photo?: { jpeg: Uint8Array; width: number; height: number };
}
