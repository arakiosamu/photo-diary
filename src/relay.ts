import type { Ymd } from './dates';
import type { DiaryEntryJson, PhotoMeta } from './types';
import { readJpegSize } from './exif';
import { graphemes, normalizeText } from './text';
import { COMMENTS_DATE, commentsEntry, parseComments, type CommentMap } from './comments';

/**
 * Google Apps Script のウェブアプリ（gas/Code.gs）を中継にして、Google ドライブに日記を保存・読み込みする。
 * ドライブの「写真日記」フォルダに、1日ごとに次の2ファイルを置く（中継が作る）:
 *   YYYY-MM-DD.json … 日付・文章・写真の情報
 *   YYYY-MM-DD.jpg  … 写真（縮小・向き補正済み）
 *
 * 送り方: デプロイの URL に POST。CORS のプリフライトを避けるため Content-Type は text/plain、本文は JSON
 * （{token, action, ...}）。Apps Script は別のホストへリダイレクトして返すので、fetch にたどらせる。
 */
export const FOLDER_NAME = '写真日記';
/** このページが前提にする中継の版（list が excerpt を返し、ゴミ箱のファイルを除く版） */
export const RELAY_VERSION = 2;
/** カレンダーのサムネイル（thumbs）が使える中継の版。古い版でも動くが、サムネイルは出ない */
export const THUMBS_VERSION = 3;
/** 一覧の文章の先頭が101字になり、文章の全体だけを読む texts が使える中継の版 */
export const TEXTS_VERSION = 4;
/** 一覧のカードに見せる文章の字数（超える分は「…」） */
export const EXCERPT_LEN = 100;

/** 中継が説明欄に入れる文章の先頭と同じもの（101字。100字を超えていたら切れているとわかる。gas/Code.gs の excerpt_ と同じ） */
export function excerptOf(text: string): string {
  return Array.from(text).slice(0, EXCERPT_LEN + 1).join('');
}

/**
 * 一覧のカードに見せる文章。改行はそのまま（末尾の改行だけ落とす）、100字まで。超える分は「…」。
 * 字は Unicode の1字ずつ数える（中継の説明欄と同じ）。見た目の1字（絵文字の組など）は途中で切らない。
 * 中継の一覧の先頭（101字）を渡しても、文章の全体を渡しても同じになる。
 */
export function cardExcerpt(raw: string): string {
  const text = normalizeText(raw);
  if (Array.from(text).length <= EXCERPT_LEN) return text.replace(/\n+$/, '');
  let out = '';
  let n = 0;
  for (const g of graphemes(text)) {
    n += Array.from(g).length;
    if (n > EXCERPT_LEN) break;
    out += g;
  }
  return `${out.replace(/\n+$/, '')}…`;
}

/** 前の版の中継（version 3 まで）が説明欄に入れた先頭は40字（UTF-16 で40）。ちょうど40なら、続きがあるかもしれない */
export function excerptMaybeCut(excerpt: string): boolean {
  return excerpt.length === 40;
}

export interface RelaySettings {
  url: string;
  token: string;
}

/** 一覧の1日分 */
export interface DayInfo {
  date: Ymd;
  hasPhoto: boolean;
  updatedAt: string;
  /** 文章の先頭（中継が JSON ファイルの説明欄に入れたもの。version 4 からは101字、前の版で保存した日は40字） */
  excerpt: string;
  /** その日に選んだ文章のフォント（中継 version 3 から。選んでいない日・古い中継ではない） */
  font?: string;
}

export interface DayPhoto {
  blob: Blob;
  bytes: Uint8Array;
  width: number;
  height: number;
}

export class RelayError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

const MESSAGES: Record<string, string> = {
  unauthorized: '合言葉が違います。設定の合言葉を、中継（Apps Script）の TOKEN と同じにしてください。',
  bad_json: '中継に送った内容を読めませんでした。',
  unknown_action: '中継が古いか、別のものです。中継を新しい版でデプロイし直してください。',
  bad_date: '日付の形が正しくありません。',
};

export class RelayClient {
  constructor(private settings: RelaySettings, private fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  private async call<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.settings.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ token: this.settings.token, action, ...payload }),
        redirect: 'follow',
      });
    } catch {
      throw new RelayError('中継に届きませんでした。通信の状態と、設定の URL を確かめてください。', 'network');
    }
    let j: { ok?: boolean; error?: string } & Record<string, unknown>;
    try {
      j = await res.json();
    } catch {
      throw new RelayError(
        `中継の返事を読めませんでした（${res.status}）。URL が「ウェブアプリ」のデプロイの URL（…/exec）か、「アクセスできるユーザー」が「全員」になっているかを確かめてください。`,
        'bad_response',
      );
    }
    if (!j.ok) {
      const code = j.error ?? 'unknown';
      throw new RelayError(MESSAGES[code] ?? `中継でエラーが起きました: ${code}`, code);
    }
    return j as T;
  }

  /** 設定を確かめる。中継の版を返す。 */
  async ping(): Promise<number> {
    const r = await this.call<{ version?: number }>('ping');
    return Number(r.version ?? 1);
  }

  async listDays(): Promise<Map<Ymd, DayInfo>> {
    const r = await this.call<{ entries: { date: Ymd; hasPhoto: boolean; updatedAt: string; excerpt?: string; font?: string }[] }>('list');
    const days = new Map<Ymd, DayInfo>();
    for (const e of r.entries ?? []) {
      // ママからのコメントの置き場（src/comments.ts）は日記ではない
      if (e.date === COMMENTS_DATE) continue;
      days.set(e.date, { date: e.date, hasPhoto: !!e.hasPhoto, updatedAt: e.updatedAt, excerpt: e.excerpt ?? '', ...(e.font ? { font: e.font } : {}) });
    }
    return days;
  }

  /** その日の日記と写真。なければ null。 */
  async getDay(date: Ymd): Promise<{ entry: DiaryEntryJson; photo: DayPhoto | null } | null> {
    const r = await this.call<{ entry: (Record<string, unknown> & { photo?: string | null }) | null }>('get', { date });
    if (!r.entry) return null;
    const { photo, ...rest } = r.entry;
    const entry = toEntry(date, rest);
    if (typeof photo !== 'string' || !photo) return { entry, photo: null };
    const bytes = base64ToBytes(photo);
    // 大きさは JPEG から読む（前の版の JSON には photoMeta がない）
    const size = readJpegSize(bytes) ?? (entry.photoMeta ? { width: entry.photoMeta.width, height: entry.photoMeta.height } : { width: 0, height: 0 });
    return { entry, photo: { blob: new Blob([bytes as BlobPart], { type: 'image/jpeg' }), bytes, ...size } };
  }

  /**
   * 1日分を保存する。写真は新しく選んだ時だけ送る（送らなければドライブの写真はそのまま）。
   * removePhoto なら写真を消す。
   */
  async saveDay(args: {
    date: Ymd;
    text: string;
    previous?: DiaryEntryJson | null;
    newPhoto?: { blob: Blob; width: number; height: number; originalName?: string; originalOrientation?: number; thumb?: Blob | null } | null;
    removePhoto?: boolean;
    /** その日の文章のフォント（null・undefined なら項目を入れない＝本の設定に合わせる） */
    font?: string | null;
  }): Promise<{ info: DayInfo; entry: DiaryEntryJson }> {
    const { date } = args;
    let photoMeta: PhotoMeta | null = args.previous?.photoMeta ?? null;
    const payload: Record<string, unknown> = { date };
    if (args.newPhoto) {
      payload.photo = await blobToBase64(args.newPhoto.blob);
      if (args.newPhoto.thumb) payload.thumb = await blobToBase64(args.newPhoto.thumb);
      photoMeta = {
        name: `${date}.jpg`,
        width: args.newPhoto.width,
        height: args.newPhoto.height,
        originalName: args.newPhoto.originalName,
        originalOrientation: args.newPhoto.originalOrientation,
      };
    } else if (args.removePhoto) {
      payload.photo = null;
      photoMeta = null;
    }
    const entry: Omit<DiaryEntryJson, 'updatedAt'> = {
      app: 'photo-diary',
      version: 1,
      date,
      text: args.text,
      photoMeta,
      ...(args.font ? { font: args.font } : {}),
      createdAt: args.previous?.createdAt || new Date().toISOString(),
    };
    payload.entry = entry;
    const r = await this.call<{ entry: Record<string, unknown> }>('save', payload);
    const saved = toEntry(date, r.entry);
    return {
      entry: saved,
      info: { date, hasPhoto: !!photoMeta, updatedAt: saved.updatedAt, excerpt: excerptOf(args.text), ...(args.font ? { font: args.font } : {}) },
    };
  }

  /** カレンダー用の小さな写真（中継 version 3 から）。写真のない日や作れなかった日は null。 */
  async thumbs(dates: Ymd[]): Promise<Map<Ymd, Uint8Array | null>> {
    const out = new Map<Ymd, Uint8Array | null>();
    for (let i = 0; i < dates.length; i += 31) {
      const r = await this.call<{ thumbs: Record<string, string | null> }>('thumbs', { dates: dates.slice(i, i + 31) });
      for (const [d, b64] of Object.entries(r.thumbs ?? {})) out.set(d, b64 ? base64ToBytes(b64) : null);
    }
    return out;
  }

  /** 何日分かの文章の全体（中継 version 4 から。写真は読まない）。ない日は null。 */
  async texts(dates: Ymd[]): Promise<Map<Ymd, string | null>> {
    const out = new Map<Ymd, string | null>();
    for (let i = 0; i < dates.length; i += 31) {
      const r = await this.call<{ texts: Record<string, string | null> }>('texts', { dates: dates.slice(i, i + 31) });
      for (const [d, t] of Object.entries(r.texts ?? {})) out.set(d, typeof t === 'string' ? t : null);
    }
    return out;
  }

  /** ママからのコメント（全部の日の分。src/comments.ts）。まだなければ空。 */
  async getComments(): Promise<CommentMap> {
    const r = await this.call<{ entry: Record<string, unknown> | null }>('get', { date: COMMENTS_DATE });
    return parseComments(r.entry);
  }

  /** ママからのコメントを全部の日の分まとめて保存する（写真は送らない）。 */
  async saveComments(map: CommentMap): Promise<void> {
    await this.call('save', { date: COMMENTS_DATE, entry: commentsEntry(map) });
  }

  /** その日の日記をゴミ箱に移す（中継が JSON と写真をゴミ箱へ）。 */
  async deleteDay(date: Ymd): Promise<void> {
    await this.call('delete', { date });
  }
}

/**
 * 中継から返った JSON を、このページの形にする。
 * 前の版（Drive API で直接保存していた頃）の JSON は写真の情報を photo に入れていたが、
 * 中継は photo を写真の base64 に使うので、今は photoMeta に入れる。
 */
function toEntry(date: Ymd, raw: Record<string, unknown>): DiaryEntryJson {
  const meta = raw.photoMeta && typeof raw.photoMeta === 'object' ? (raw.photoMeta as PhotoMeta) : null;
  return {
    app: 'photo-diary',
    version: 1,
    date,
    text: typeof raw.text === 'string' ? raw.text : '',
    photoMeta: meta,
    ...(typeof raw.font === 'string' && raw.font ? { font: raw.font } : {}),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

// ---------- 設定（端末に保存。リポジトリやビルドには入れない） ----------

const SETTINGS_KEY = 'photo-diary.relay';

export function loadRelaySettings(storage: Pick<Storage, 'getItem'> = localStorage): RelaySettings | null {
  try {
    const v = JSON.parse(storage.getItem(SETTINGS_KEY) ?? 'null');
    if (v && typeof v.url === 'string' && typeof v.token === 'string' && v.url && v.token) return { url: v.url, token: v.token };
  } catch { /* 設定なし */ }
  return null;
}

export function saveRelaySettings(s: RelaySettings, storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(SETTINGS_KEY, JSON.stringify({ url: s.url.trim(), token: s.token }));
}

export function clearRelaySettings(storage: Pick<Storage, 'removeItem'> = localStorage) {
  storage.removeItem(SETTINGS_KEY);
}

/** URL の形を確かめる（Apps Script のウェブアプリの URL を想定。テスト用の別のホストも通す）。 */
export function checkRelayUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return 'URL の形が正しくありません。';
  }
  if (u.protocol !== 'https:') return 'URL は https:// で始まるものにしてください。';
  if (u.hostname === 'script.google.com' && !u.pathname.endsWith('/exec')) {
    return 'デプロイの URL（…/exec で終わるもの）を入れてください。…/dev はテスト用で、ほかの端末からは使えません。';
  }
  return null;
}
