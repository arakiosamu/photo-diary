import { isYmd, type Ymd } from './dates';

/**
 * ママからのコメント（日ごとに1つ。文字（改行・絵文字あり）と写真4枚まで。文字だけ・写真だけでもよい）。
 * 印刷（PDF・表紙・裏表紙）には出さない。
 *
 * 保存先: ドライブの「写真日記」フォルダの COMMENTS_DATE.json（中継の save を、日記ではない決まった日付で使う）。
 * 中継（gas/Code.gs）は YYYY-MM-DD の形の日付しか受け付けないので、暦にない日付「0000-00-00」を
 * コメントの置き場にする。こうすると中継のコードを変えずに済み、涼介さんの日記の保存（日ごとの JSON）とも混ざらない
 * （日記を上書き保存してもコメントは消えない。記録のない日にもコメントを置ける）。
 *
 * ファイルの中身（中継が date と updatedAt を付け直す）:
 *   { app: 'photo-diary', kind: 'comments', version: 1, date: '0000-00-00', text: '',
 *     comments: { 'YYYY-MM-DD': { text: '…', updatedAt: '…', photos?: [{ slot, width, height }, …] }, … } }
 *
 * コメントの写真: 1枚ずつ、暦にない日付の置き場（commentPhotoDate）に、中継の save で「印だけの JSON と JPEG」として置く。
 * 並び順は photos の順。写真は画面で見るだけなので、日記の写真より小さく縮める（COMMENT_PHOTO_EDGE）。
 *
 * scripts/put-comment.mjs（ボットがコメントを入れるスクリプト）も同じ形で読み書きする。
 */
export const COMMENTS_DATE = '0000-00-00';
/** コメントの長さの上限（字は Unicode の1字ずつ）。長すぎる貼り付けを止めるため */
export const MAX_COMMENT_CHARS = 2000;

/** 1日のコメントの写真の上限 */
export const MAX_COMMENT_PHOTOS = 4;
/** コメントの写真の長辺（px）。画面で見るだけなので、日記の写真（2400px）より小さくする */
export const COMMENT_PHOTO_EDGE = 1600;
/** コメントの写真の置き場の JSON の印 */
export const COMMENT_PHOTO_KIND = 'photo-diary-comment-photo';

export interface CommentPhoto {
  /** ドライブの置き場（1〜4。commentPhotoDate） */
  slot: number;
  width: number;
  height: number;
}

export interface DayComment {
  text: string;
  updatedAt: string;
  /** 写真（並び順。ない日は項目なし） */
  photos?: CommentPhoto[];
}

/**
 * コメントの写真の置き場の日付。中継（gas/Code.gs）は 4桁-2桁-2桁 の日付しか受け付けないので、暦にない日付を使う:
 *   slot 1 … 月+72・日そのまま     slot 2 … 月+72・日+40
 *   slot 3 … 月+84・日そのまま     slot 4 … 月+84・日+40
 * 2026-03-15 なら 2026-75-15 / 2026-75-55 / 2026-87-15 / 2026-87-55。
 * 月は 73〜96、日は 01〜31 か 41〜71 になる。本当の日付（月 01〜12）、日記の2〜4枚目の置き場（月 21〜72。src/photoSlots.ts）、
 * コメントの置き場（0000-00-00）のどれとも重ならない。
 */
export function commentPhotoDate(date: Ymd, slot: number): string {
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_COMMENT_PHOTOS) throw new Error(`コメントの写真の置き場が正しくありません: ${slot}`);
  const m = Number(date.slice(5, 7)) + (slot <= 2 ? 72 : 84);
  const d = Number(date.slice(8, 10)) + (slot % 2 === 0 ? 40 : 0);
  return `${date.slice(0, 4)}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** コメントの写真の置き場の日付なら、もとの日付と slot。ほかは null */
export function parseCommentPhotoDate(s: string): { date: Ymd; slot: number } | null {
  const r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!r) return null;
  const mon = Number(r[2]);
  const day = Number(r[3]);
  const band = mon >= 73 && mon <= 84 ? 0 : mon >= 85 && mon <= 96 ? 1 : -1;
  const second = day >= 41 && day <= 71;
  if (band < 0 || !(second || (day >= 1 && day <= 31))) return null;
  const date = `${r[1]}-${String(mon - (band ? 84 : 72)).padStart(2, '0')}-${String(second ? day - 40 : day).padStart(2, '0')}`;
  if (!isYmd(date)) return null;
  return { date, slot: band * 2 + (second ? 2 : 1) };
}

/** 写真の情報を読む（形の違うもの・同じ置き場の2つ目は落とす。4枚まで） */
export function parseCommentPhotos(raw: unknown): CommentPhoto[] {
  if (!Array.isArray(raw)) return [];
  const out: CommentPhoto[] = [];
  const seen = new Set<number>();
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const { slot, width, height } = p as Record<string, unknown>;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 1 || slot > MAX_COMMENT_PHOTOS || seen.has(slot)) continue;
    seen.add(slot);
    out.push({ slot, width: typeof width === 'number' && width > 0 ? width : 0, height: typeof height === 'number' && height > 0 ? height : 0 });
    if (out.length >= MAX_COMMENT_PHOTOS) break;
  }
  return out;
}

/** 写真の置き場を決める。kept は残す写真の置き場、prev は今使っている置き場。新しい写真 n 枚の置き場を返す（使っていない置き場を先に） */
export function freeCommentSlots(kept: number[], prev: number[], n: number): number[] {
  if (kept.length + n > MAX_COMMENT_PHOTOS) throw new Error(`コメントの写真は${MAX_COMMENT_PHOTOS}枚までです。`);
  const all = Array.from({ length: MAX_COMMENT_PHOTOS }, (_, i) => i + 1).filter((s) => !kept.includes(s));
  // 今の JSON が指している置き場は後回し（保存の途中で失敗しても、前の写真が残るように）
  return [...all.filter((s) => !prev.includes(s)), ...all.filter((s) => prev.includes(s))].slice(0, n);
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
    const photos = v && typeof v === 'object' ? parseCommentPhotos((v as DayComment).photos) : [];
    if (t || photos.length) out.set(date, { text: t, updatedAt, ...(photos.length ? { photos } : {}) });
  }
  return out;
}

/** 中継の save に渡す entry（日付順に並べる） */
export function commentsEntry(map: CommentMap): Record<string, unknown> {
  const comments: Record<string, DayComment> = {};
  for (const date of [...map.keys()].sort()) comments[date] = map.get(date)!;
  return { app: 'photo-diary', kind: 'comments', version: 1, date: COMMENTS_DATE, text: '', comments };
}

/**
 * その日のコメントの文面を入れる。写真は photos を渡した時だけ変え、渡さなければ今の写真のまま
 * （文面だけ書き換えても写真は消えない）。文面も写真もなくなれば、その日のコメントを消す。新しい Map を返す。
 */
export function withComment(map: CommentMap, date: Ymd, text: string, now = new Date(), photos?: CommentPhoto[]): CommentMap {
  if (!isYmd(date)) throw new Error('日付の形が正しくありません（YYYY-MM-DD）。');
  const t = normalizeComment(text);
  if (Array.from(t).length > MAX_COMMENT_CHARS) throw new Error(`コメントが長すぎます（${MAX_COMMENT_CHARS}字まで）。`);
  const ph = photos ?? map.get(date)?.photos ?? [];
  if (ph.length > MAX_COMMENT_PHOTOS) throw new Error(`コメントの写真は${MAX_COMMENT_PHOTOS}枚までです。`);
  const next: CommentMap = new Map(map);
  if (t || ph.length) next.set(date, { text: t, updatedAt: now.toISOString(), ...(ph.length ? { photos: ph.map((p) => ({ ...p })) } : {}) });
  else next.delete(date);
  return next;
}

/** 写真の並びが同じか（置き場と大きさ） */
export function samePhotos(a: CommentPhoto[] | undefined, b: CommentPhoto[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((p, i) => p.slot === y[i].slot && p.width === y[i].width && p.height === y[i].height);
}

/**
 * 2つを合わせる（復元用）。overwrite なら incoming を優先、そうでなければ base にある日はそのまま。
 * 変わった日（dates）と、その数も返す。incoming の写真の置き場は ZIP の中の並びなので、戻す側で置き場を決め直す。
 */
export function mergeComments(base: CommentMap, incoming: CommentMap, overwrite: boolean): { map: CommentMap; changed: number; dates: Ymd[] } {
  const map: CommentMap = new Map(base);
  const dates: Ymd[] = [];
  for (const [date, c] of incoming) {
    const cur = base.get(date);
    // 写真は中身までは比べない（枚数が同じなら同じとみなす）
    if (cur && (!overwrite || (cur.text === c.text && (cur.photos?.length ?? 0) === (c.photos?.length ?? 0)))) continue;
    map.set(date, c);
    dates.push(date);
  }
  return { map, changed: dates.length, dates };
}
