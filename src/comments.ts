import { isYmd, type Ymd } from './dates';

/**
 * ママからのコメント（日ごとに1つ。文字だけ。改行・絵文字あり）。印刷（PDF・表紙・裏表紙）には出さない。
 *
 * 保存先: ドライブの「写真日記」フォルダの COMMENTS_DATE.json（中継の save を、日記ではない決まった日付で使う）。
 * 中継（gas/Code.gs）は YYYY-MM-DD の形の日付しか受け付けないので、暦にない日付「0000-00-00」を
 * コメントの置き場にする。こうすると中継のコードを変えずに済み、涼介さんの日記の保存（日ごとの JSON）とも混ざらない
 * （日記を上書き保存してもコメントは消えない。記録のない日にもコメントを置ける）。
 *
 * ファイルの中身（中継が date と updatedAt を付け直す）:
 *   { app: 'photo-diary', kind: 'comments', version: 1, date: '0000-00-00', text: '',
 *     comments: { 'YYYY-MM-DD': { text: '…', updatedAt: '…' }, … } }
 *
 * scripts/put-comment.mjs（ボットがコメントを入れるスクリプト）も同じ形で読み書きする。
 */
export const COMMENTS_DATE = '0000-00-00';
/** コメントの長さの上限（字は Unicode の1字ずつ）。長すぎる貼り付けを止めるため */
export const MAX_COMMENT_CHARS = 2000;

export interface DayComment {
  text: string;
  updatedAt: string;
}

export type CommentMap = Map<Ymd, DayComment>;

/** 改行をそろえ、前後の空行を落とす（文中の改行・空白・絵文字はそのまま） */
export function normalizeComment(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
}

/** コメントのファイル（中継の get の entry）を読む。形が違うものは無視する */
export function parseComments(raw: unknown): CommentMap {
  const out: CommentMap = new Map();
  const src = raw && typeof raw === 'object' ? (raw as { comments?: unknown }).comments : null;
  if (!src || typeof src !== 'object') return out;
  for (const [date, v] of Object.entries(src as Record<string, unknown>)) {
    if (!isYmd(date)) continue;
    const text = typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as DayComment).text === 'string' ? (v as DayComment).text : '';
    const updatedAt = v && typeof v === 'object' && typeof (v as DayComment).updatedAt === 'string' ? (v as DayComment).updatedAt : '';
    const t = normalizeComment(text);
    if (t) out.set(date, { text: t, updatedAt });
  }
  return out;
}

/** 中継の save に渡す entry（日付順に並べる） */
export function commentsEntry(map: CommentMap): Record<string, unknown> {
  const comments: Record<string, DayComment> = {};
  for (const date of [...map.keys()].sort()) comments[date] = map.get(date)!;
  return { app: 'photo-diary', kind: 'comments', version: 1, date: COMMENTS_DATE, text: '', comments };
}

/** その日のコメントを入れる（空なら消す）。新しい Map を返す */
export function withComment(map: CommentMap, date: Ymd, text: string, now = new Date()): CommentMap {
  if (!isYmd(date)) throw new Error('日付の形が正しくありません（YYYY-MM-DD）。');
  const t = normalizeComment(text);
  if (Array.from(t).length > MAX_COMMENT_CHARS) throw new Error(`コメントが長すぎます（${MAX_COMMENT_CHARS}字まで）。`);
  const next: CommentMap = new Map(map);
  if (t) next.set(date, { text: t, updatedAt: now.toISOString() });
  else next.delete(date);
  return next;
}

/**
 * 2つを合わせる（復元用）。overwrite なら incoming を優先、そうでなければ base にある日はそのまま。
 * 変わった日の数も返す。
 */
export function mergeComments(base: CommentMap, incoming: CommentMap, overwrite: boolean): { map: CommentMap; changed: number } {
  const map: CommentMap = new Map(base);
  let changed = 0;
  for (const [date, c] of incoming) {
    const cur = base.get(date);
    if (cur && (!overwrite || cur.text === c.text)) continue;
    map.set(date, c);
    changed++;
  }
  return { map, changed };
}
