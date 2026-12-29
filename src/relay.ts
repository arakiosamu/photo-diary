import type { Ymd } from './dates';
import type { DiaryEntryJson, PhotoMeta } from './types';
import { readJpegSize } from './exif';
import { graphemes, normalizeText } from './text';
import { COMMENT_PHOTO_KIND, COMMENTS_DATE, commentPhotoDate, commentsEntry, freeCommentSlots, parseCommentPhotoDate, parseComments, type CommentMap, type CommentPhoto } from './comments';
import { EXTRA_KIND, parseSlotDate, photoMetas, planSlots, slotDate, SLOTS } from './photoSlots';

/**
 * Google Apps Script のウェブアプリ（gas/Code.gs）を中継にして、Google ドライブに日記を保存・読み込みする。
 * ドライブの「写真日記」フォルダに、1日ごとに次の2ファイルを置く（中継が作る）:
 *   YYYY-MM-DD.json … 日付・文章・写真の情報
 *   YYYY-MM-DD.jpg  … 写真（縮小・向き補正済み）。2枚目〜4枚目は暦にない日付の置き場に置く（src/photoSlots.ts）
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
/** 中継が説明欄に入れる文章の先頭の字数（＋1字。超えていたら切れているとわかる）。カードは全文を読むまで、この字数に「…」を付けて見せる */
export const EXCERPT_LEN = 100;

/** 中継が説明欄に入れる文章の先頭と同じもの（101字。100字を超えていたら切れているとわかる。gas/Code.gs の excerpt_ と同じ） */
export function excerptOf(text: string): string {
  return Array.from(text).slice(0, EXCERPT_LEN + 1).join('');
}

/** 一覧のカードに見せる文章の全文（改行はそのまま。末尾の改行だけ落とす） */
export function cardFullText(raw: string): string {
  return normalizeText(raw).replace(/\n+$/, '');
}

/**
 * 一覧のカードに、全文を読むまで見せる文章の先頭。改行はそのまま（末尾の改行だけ落とす）、100字まで。超える分は「…」。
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

/**
 * 説明欄の先頭が切れているかもしれないか（カードに全文を出すため、切れていれば texts で全文を読む）。
 * version 4 からの先頭は101字（Unicode の1字ずつ）で、100字を超えていれば切れている。
 * 前の版の中継（version 3 まで）が入れた先頭は40字（UTF-16 で40）で、ちょうど40なら続きがあるかもしれない。
 */
export function excerptMaybeCut(excerpt: string): boolean {
  return excerpt.length === 40 || Array.from(excerpt).length > EXCERPT_LEN;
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
  /** 写真の枚数（0〜4。中継の一覧の、写真の置き場の数から数える） */
  photoCount?: number;
}

export interface DayPhoto {
  blob: Blob;
  bytes: Uint8Array;
  width: number;
  height: number;
  /** ドライブの置き場（1〜4。src/photoSlots.ts） */
  slot?: number;
  /** PhotoMeta の元のファイル名など（そのまま残す） */
  meta?: PhotoMeta;
}

/** その日の記録（文章の JSON と写真） */
export interface DayData {
  entry: DiaryEntryJson;
  /** 1枚目（写真がなければ null）。photos[0] と同じ */
  photo: DayPhoto | null;
  /** 写真（並び順、0〜4枚） */
  photos: DayPhoto[];
}

/** 保存する写真の1枚: ドライブにあるもの（slot つき）か、新しく選んだもの */
export interface SavePhoto {
  blob: Blob;
  width: number;
  height: number;
  /** ドライブで今いる置き場（新しい写真は undefined） */
  slot?: number;
  originalName?: string;
  originalOrientation?: number;
  /** カレンダー用の小さな写真（1枚目になる時に送る） */
  thumb?: Blob | null;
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
    const extra = new Map<Ymd, number>();
    for (const e of r.entries ?? []) {
      // ママからのコメントの置き場（src/comments.ts）は日記ではない
      if (e.date === COMMENTS_DATE) continue;
      // コメントの写真の置き場（src/comments.ts）も日記ではない
      if (parseCommentPhotoDate(e.date)) continue;
      // 2枚目〜4枚目の写真の置き場（src/photoSlots.ts）も日記ではない。枚数だけ数える
      const slot = parseSlotDate(e.date);
      if (slot) {
        if (e.hasPhoto) extra.set(slot.date, (extra.get(slot.date) ?? 0) + 1);
        continue;
      }
      days.set(e.date, { date: e.date, hasPhoto: !!e.hasPhoto, updatedAt: e.updatedAt, excerpt: e.excerpt ?? '', ...(e.font ? { font: e.font } : {}) });
    }
    for (const d of days.values()) d.photoCount = d.hasPhoto ? 1 + (extra.get(d.date) ?? 0) : 0;
    return days;
  }

  /** その日の日記と写真（2枚目からは置き場を順に読む）。なければ null。 */
  async getDay(date: Ymd): Promise<DayData | null> {
    const main = await this.getRaw(date);
    if (!main) return null;
    const entry = toEntry(date, main.rest);
    const photos: DayPhoto[] = [];
    for (const meta of photoMetas(entry)) {
      // 置き場は1つずつ読む（同時に送る数を増やさない。書き出しは日ごとに3つまで並べて読む）
      const b64 = meta.slot === 1 ? main.photo : (await this.getRaw(slotDate(date, meta.slot!)))?.photo;
      if (typeof b64 !== 'string' || !b64) continue;
      const bytes = base64ToBytes(b64);
      // 大きさは JPEG から読む（前の版の JSON には photoMeta がない）
      const size = readJpegSize(bytes) ?? { width: meta.width ?? 0, height: meta.height ?? 0 };
      photos.push({ blob: new Blob([bytes as BlobPart], { type: 'image/jpeg' }), bytes, ...size, slot: meta.slot, meta });
    }
    // 前の版の JSON（photoMeta がないのに写真はある）
    if (!photos.length && !entry.photoMeta && typeof main.photo === 'string' && main.photo) {
      const bytes = base64ToBytes(main.photo);
      const size = readJpegSize(bytes) ?? { width: 0, height: 0 };
      photos.push({ blob: new Blob([bytes as BlobPart], { type: 'image/jpeg' }), bytes, ...size, slot: 1 });
    }
    return { entry, photo: photos[0] ?? null, photos };
  }

  private async getRaw(date: Ymd): Promise<{ rest: Record<string, unknown>; photo: string | null | undefined } | null> {
    const r = await this.call<{ entry: (Record<string, unknown> & { photo?: string | null }) | null }>('get', { date });
    if (!r.entry) return null;
    const { photo, ...rest } = r.entry;
    return { rest, photo };
  }

  /**
   * 1日分を保存する。
   * photos を渡すと、その日の写真をこの並び（0〜4枚）にする。ドライブにある写真（slot つき）は、置き場が変わる時だけ送り直す。
   * photos を渡さない時は、前からの形: 写真は newPhoto を選んだ時だけ送り（1枚にする）、removePhoto なら写真を消す。
   * どちらでもなければ、ドライブの写真はそのまま。
   * 送る順: 2枚目からの置き場 → その日の JSON（と1枚目）→ 使わなくなった置き場を消す。途中で失敗しても、前の JSON が指す写真は残る。
   */
  async saveDay(args: {
    date: Ymd;
    text: string;
    previous?: DiaryEntryJson | null;
    photos?: SavePhoto[];
    newPhoto?: { blob: Blob; width: number; height: number; originalName?: string; originalOrientation?: number; thumb?: Blob | null } | null;
    removePhoto?: boolean;
    /** その日の文章のフォント（null・undefined なら項目を入れない＝本の設定に合わせる） */
    font?: string | null;
    /** 置き場を、前の JSON にかかわらず全部見直す（ZIP から戻す時。前にあった2枚目からを消す） */
    clearSlots?: boolean;
    /** 1枚目が変わった時に、カレンダー用の小さな写真を作る（thumb がない写真のため） */
    makeThumb?: (blob: Blob) => Promise<Blob | null>;
  }): Promise<{ info: DayInfo; entry: DiaryEntryJson }> {
    const { date } = args;
    const prevMetas = photoMetas(args.previous);
    let list: SavePhoto[] | null = null;
    if (args.photos) list = args.photos.slice(0, SLOTS.length);
    else if (args.newPhoto) list = [{ ...args.newPhoto }];
    else if (args.removePhoto) list = [];

    let metas: PhotoMeta[] = prevMetas;
    const payload: Record<string, unknown> = { date };
    let remove: number[] = [];
    if (list) {
      const old = args.clearSlots ? [...SLOTS] : prevMetas.map((m) => m.slot!);
      if (!old.includes(1) && (args.previous?.photoMeta || args.clearSlots)) old.push(1);
      const plan = planSlots(list.map((p) => p.slot), old);
      metas = list.map((p, i) => {
        const prev = p.slot !== undefined ? prevMetas.find((m) => m.slot === p.slot) : undefined;
        const meta: PhotoMeta = {
          name: `${slotDate(date, plan.slots[i])}.jpg`,
          width: p.width,
          height: p.height,
          originalName: p.originalName ?? prev?.originalName,
          originalOrientation: p.originalOrientation ?? prev?.originalOrientation,
        };
        if (meta.originalName === undefined) delete meta.originalName;
        if (meta.originalOrientation === undefined) delete meta.originalOrientation;
        return list!.length > 1 ? { ...meta, slot: plan.slots[i] } : meta;
      });
      for (const i of plan.upload) {
        const slot = plan.slots[i];
        const p = list[i];
        if (slot === 1) {
          payload.photo = await blobToBase64(p.blob);
          const thumb = p.thumb ?? (args.makeThumb ? await args.makeThumb(p.blob) : null);
          if (thumb) payload.thumb = await blobToBase64(thumb);
        } else {
          await this.call('save', {
            date: slotDate(date, slot),
            entry: { app: 'photo-diary', kind: EXTRA_KIND, version: 1, of: date, slot, text: '' },
            photo: await blobToBase64(p.blob),
          });
        }
      }
      if (!list.length) payload.photo = null;
      remove = plan.remove.filter((s) => s !== 1);
    }
    const entry: Omit<DiaryEntryJson, 'updatedAt'> = {
      app: 'photo-diary',
      version: 1,
      date,
      text: args.text,
      photoMeta: metas[0] ? (({ slot: _s, ...m }) => m)(metas[0]) : null,
      ...(metas.length > 1 ? { photos: metas } : {}),
      ...(args.font ? { font: args.font } : {}),
      createdAt: args.previous?.createdAt || new Date().toISOString(),
    };
    payload.entry = entry;
    const r = await this.call<{ entry: Record<string, unknown> }>('save', payload);
    // 使わなくなった置き場（2枚目から）をゴミ箱へ
    for (const slot of remove) await this.call('delete', { date: slotDate(date, slot) });
    const saved = toEntry(date, r.entry);
    return {
      entry: saved,
      info: { date, hasPhoto: metas.length > 0, photoCount: metas.length, updatedAt: saved.updatedAt, excerpt: excerptOf(args.text), ...(args.font ? { font: args.font } : {}) },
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

  /** ママからのコメントを全部の日の分まとめて保存する（写真は送らない。写真は storeCommentPhotos で先に送る）。 */
  async saveComments(map: CommentMap): Promise<void> {
    await this.call('save', { date: COMMENTS_DATE, entry: commentsEntry(map) });
  }

  /** コメントの写真を1枚読む（置き場は src/comments.ts の commentPhotoDate）。なければ null。 */
  async getCommentPhoto(date: Ymd, slot: number): Promise<Uint8Array | null> {
    const r = await this.getRaw(commentPhotoDate(date, slot));
    return r && typeof r.photo === 'string' && r.photo ? base64ToBytes(r.photo) : null;
  }

  /**
   * その日のコメントの写真を、この並びにする（コメントの JSON はまだ保存しない）。
   * items は、残す写真（slot つき）か新しい写真（blob つき）。新しい写真だけを送り、使っていない置き場に置く。
   * 返す photos をコメントに入れて saveComments し、そのあとで remove の置き場を deleteCommentPhotos で消す
   * （途中で失敗しても、前の JSON が指す写真は残る）。
   */
  async storeCommentPhotos(
    date: Ymd,
    items: ({ slot: number; width: number; height: number } | { blob: Blob; width: number; height: number })[],
    prev: CommentPhoto[] = [],
  ): Promise<{ photos: CommentPhoto[]; remove: number[] }> {
    const kept = items.flatMap((p) => ('slot' in p ? [p.slot] : []));
    const fresh = freeCommentSlots(kept, prev.map((p) => p.slot), items.length - kept.length);
    const photos: CommentPhoto[] = [];
    let k = 0;
    for (const p of items) {
      if ('slot' in p) { photos.push({ slot: p.slot, width: p.width, height: p.height }); continue; }
      const slot = fresh[k++];
      await this.call('save', {
        date: commentPhotoDate(date, slot),
        entry: { app: 'photo-diary', kind: COMMENT_PHOTO_KIND, version: 1, of: date, slot, text: '' },
        photo: await blobToBase64(p.blob),
      });
      photos.push({ slot, width: p.width, height: p.height });
    }
    const used = new Set(photos.map((p) => p.slot));
    return { photos, remove: prev.map((p) => p.slot).filter((s) => !used.has(s)) };
  }

  /** コメントの写真の置き場をゴミ箱へ（コメントの JSON を保存したあとに呼ぶ） */
  async deleteCommentPhotos(date: Ymd, slots: number[]): Promise<void> {
    for (const slot of slots) await this.call('delete', { date: commentPhotoDate(date, slot) });
  }

  /**
   * その日の日記をゴミ箱に移す（中継が JSON と写真をゴミ箱へ）。2枚目からの置き場も消す
   * （extraSlots: 使っている置き場。わからなければ 2〜4 を全部）。
   */
  async deleteDay(date: Ymd, extraSlots: number[] = [2, 3, 4]): Promise<void> {
    await this.call('delete', { date });
    for (const slot of extraSlots) if (slot !== 1) await this.call('delete', { date: slotDate(date, slot) });
  }
}

/**
 * 中継から返った JSON を、このページの形にする。
 * 前の版（Drive API で直接保存していた頃）の JSON は写真の情報を photo に入れていたが、
 * 中継は photo を写真の base64 に使うので、今は photoMeta に入れる。
 */
function toEntry(date: Ymd, raw: Record<string, unknown>): DiaryEntryJson {
  const meta = raw.photoMeta && typeof raw.photoMeta === 'object' ? (raw.photoMeta as PhotoMeta) : null;
  const photos = Array.isArray(raw.photos) ? (raw.photos as unknown[]).filter((p): p is PhotoMeta => !!p && typeof p === 'object') : [];
  return {
    app: 'photo-diary',
    version: 1,
    date,
    text: typeof raw.text === 'string' ? raw.text : '',
    photoMeta: meta,
    ...(photos.length > 1 ? { photos } : {}),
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
