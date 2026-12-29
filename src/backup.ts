import { isYmd, type Ymd } from './dates';
import { makeZipParts, readZip, type ZipInput } from './zip';
import type { DiaryEntryJson } from './types';
import { commentsEntry, parseComments, type CommentMap } from './comments';

/**
 * バックアップの ZIP の形:
 *   photo-diary-backup/manifest.json   … アプリ名・作った日時・日数
 *   photo-diary-backup/YYYY-MM-DD.json … ドライブの JSON と同じ（日付・文章・写真の情報）
 *   photo-diary-backup/YYYY-MM-DD.jpg  … 写真（ドライブにあるものそのまま）。2枚以上の日は、1枚目がこれ
 *   photo-diary-backup/YYYY-MM-DD_2.jpg … 2枚目（_3・_4 も同じ）。並び順どおりの番号（ドライブの置き場の番号ではない）
 *   photo-diary-backup/comments.json   … ママからのコメント（ドライブの 0000-00-00.json と同じ形。コメントがある時だけ）
 *   photo-diary-backup/comment-YYYY-MM-DD_1.jpg … コメントの写真（_2〜_4 も。並び順どおりの番号。ドライブの置き場の番号ではない）
 */
export const BACKUP_DIR = 'photo-diary-backup';

export interface BackupDay {
  date: Ymd;
  entry: DiaryEntryJson;
  /** 1枚目（前からの形。photos があればそちらを使う） */
  photo: Uint8Array | null;
  /** 写真（並び順、0〜4枚） */
  photos?: Uint8Array[];
}

/** ZIP の中の写真のファイル名（i は並び順。0 が1枚目） */
export function backupPhotoName(date: Ymd, i: number): string {
  return i === 0 ? `${date}.jpg` : `${date}_${i + 1}.jpg`;
}

export const COMMENTS_FILE = 'comments.json';

/** ZIP の中のコメントの写真のファイル名（i は並び順。0 が1枚目） */
export function commentPhotoName(date: Ymd, i: number): string {
  return `comment-${date}_${i + 1}.jpg`;
}

/** commentPhotos: コメントの写真（日ごとに並び順。読めなかった写真は入れない） */
export function makeBackupParts(days: BackupDay[], now = new Date(), comments: CommentMap = new Map(), commentPhotos: Map<Ymd, Uint8Array[]> = new Map()): Uint8Array[] {
  const enc = new TextEncoder();
  const files: ZipInput[] = [
    {
      name: `${BACKUP_DIR}/manifest.json`,
      data: enc.encode(JSON.stringify({ app: 'photo-diary', kind: 'backup', version: 1, createdAt: now.toISOString(), days: days.length, comments: comments.size }, null, 2)),
      date: now,
    },
  ];
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    const updated = d.entry.updatedAt ? new Date(d.entry.updatedAt) : now;
    const date = Number.isNaN(updated.getTime()) ? now : updated;
    files.push({ name: `${BACKUP_DIR}/${d.date}.json`, data: enc.encode(JSON.stringify(d.entry, null, 2)), date });
    const photos = d.photos ?? (d.photo ? [d.photo] : []);
    photos.forEach((p, i) => files.push({ name: `${BACKUP_DIR}/${backupPhotoName(d.date, i)}`, data: p, date }));
  }
  if (comments.size) files.push({ name: `${BACKUP_DIR}/${COMMENTS_FILE}`, data: enc.encode(JSON.stringify(commentsEntry(comments), null, 2)), date: now });
  for (const date of [...comments.keys()].sort()) {
    (commentPhotos.get(date) ?? []).forEach((p, i) => files.push({ name: `${BACKUP_DIR}/${commentPhotoName(date, i)}`, data: p, date: now }));
  }
  return makeZipParts(files);
}

export interface RestoreDay {
  date: Ymd;
  text: string;
  createdAt?: string;
  font?: string;
  /** 1枚目の写真を取り出す（なければ null） */
  photo: (() => Promise<Uint8Array>) | null;
  /** 写真を並び順に取り出す（0〜4枚。前の版の ZIP は1枚まで） */
  photos: (() => Promise<Uint8Array>)[];
}

/** バックアップの ZIP を読む。フォルダ名が違っても（解凍して作り直した ZIP でも）、YYYY-MM-DD.json を拾う。 */
export async function readBackup(bytes: Uint8Array): Promise<RestoreDay[]> {
  return (await readBackupAll(bytes)).days;
}

/**
 * 日記と、ママからのコメント（comments.json。前の版の ZIP にはない）を読む。
 * commentPhotos はコメントの写真を日ごとに並び順で取り出す（前の版の ZIP にはない）。
 */
export async function readBackupAll(bytes: Uint8Array): Promise<{ days: RestoreDay[]; comments: CommentMap; commentPhotos: Map<Ymd, (() => Promise<Uint8Array>)[]> }> {
  const entries = readZip(bytes);
  const byName = new Map(entries.map((e) => [e.name.split('/').pop()!, e]));
  const days: RestoreDay[] = [];
  for (const [base, e] of byName) {
    const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(base);
    if (!m || !isYmd(m[1])) continue;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(new TextDecoder().decode(await e.read()));
    } catch {
      throw new Error(`${base} を読めませんでした。`);
    }
    const jpg = byName.get(`${m[1]}.jpg`);
    const photos: (() => Promise<Uint8Array>)[] = [];
    // 1枚目がない時は、2枚目からも読まない（並びが崩れているため）
    for (let i = 0; jpg && i < 4; i++) {
      const f = byName.get(backupPhotoName(m[1], i));
      if (!f) break;
      photos.push(() => f.read());
    }
    days.push({
      date: m[1],
      text: typeof raw.text === 'string' ? raw.text : '',
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
      font: typeof raw.font === 'string' && raw.font ? raw.font : undefined,
      photo: jpg ? () => jpg.read() : null,
      photos,
    });
  }
  let comments: CommentMap = new Map();
  const c = byName.get(COMMENTS_FILE);
  if (c) {
    try {
      comments = parseComments(JSON.parse(new TextDecoder().decode(await c.read())));
    } catch {
      throw new Error(`${COMMENTS_FILE} を読めませんでした。`);
    }
  }
  const commentPhotos = new Map<Ymd, (() => Promise<Uint8Array>)[]>();
  for (const date of comments.keys()) {
    const list: (() => Promise<Uint8Array>)[] = [];
    for (let i = 0; i < 4; i++) {
      const f = byName.get(commentPhotoName(date, i));
      if (!f) break;
      list.push(() => f.read());
    }
    if (list.length) commentPhotos.set(date, list);
  }
  if (!days.length && !comments.size) throw new Error('この ZIP には日記が入っていません（YYYY-MM-DD.json がありません）。');
  return { days: days.sort((a, b) => a.date.localeCompare(b.date)), comments, commentPhotos };
}
