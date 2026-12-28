import { isYmd, type Ymd } from './dates';
import { makeZipParts, readZip, type ZipInput } from './zip';
import type { DiaryEntryJson } from './types';
import { commentsEntry, parseComments, type CommentMap } from './comments';

/**
 * バックアップの ZIP の形:
 *   photo-diary-backup/manifest.json   … アプリ名・作った日時・日数
 *   photo-diary-backup/YYYY-MM-DD.json … ドライブの JSON と同じ（日付・文章・写真の情報）
 *   photo-diary-backup/YYYY-MM-DD.jpg  … 写真（ドライブにあるものそのまま）
 *   photo-diary-backup/comments.json   … ママからのコメント（ドライブの 0000-00-00.json と同じ形。コメントがある時だけ）
 */
export const BACKUP_DIR = 'photo-diary-backup';

export interface BackupDay {
  date: Ymd;
  entry: DiaryEntryJson;
  photo: Uint8Array | null;
}

export const COMMENTS_FILE = 'comments.json';

export function makeBackupParts(days: BackupDay[], now = new Date(), comments: CommentMap = new Map()): Uint8Array[] {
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
    if (d.photo) files.push({ name: `${BACKUP_DIR}/${d.date}.jpg`, data: d.photo, date });
  }
  if (comments.size) files.push({ name: `${BACKUP_DIR}/${COMMENTS_FILE}`, data: enc.encode(JSON.stringify(commentsEntry(comments), null, 2)), date: now });
  return makeZipParts(files);
}

export interface RestoreDay {
  date: Ymd;
  text: string;
  createdAt?: string;
  font?: string;
  /** 写真を取り出す（なければ null） */
  photo: (() => Promise<Uint8Array>) | null;
}

/** バックアップの ZIP を読む。フォルダ名が違っても（解凍して作り直した ZIP でも）、YYYY-MM-DD.json を拾う。 */
export async function readBackup(bytes: Uint8Array): Promise<RestoreDay[]> {
  return (await readBackupAll(bytes)).days;
}

/** 日記と、ママからのコメント（comments.json。前の版の ZIP にはない）を読む。 */
export async function readBackupAll(bytes: Uint8Array): Promise<{ days: RestoreDay[]; comments: CommentMap }> {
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
    days.push({
      date: m[1],
      text: typeof raw.text === 'string' ? raw.text : '',
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
      font: typeof raw.font === 'string' && raw.font ? raw.font : undefined,
      photo: jpg ? () => jpg.read() : null,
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
  if (!days.length && !comments.size) throw new Error('この ZIP には日記が入っていません（YYYY-MM-DD.json がありません）。');
  return { days: days.sort((a, b) => a.date.localeCompare(b.date)), comments };
}
