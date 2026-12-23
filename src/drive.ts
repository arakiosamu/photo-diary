import type { Ymd } from './dates';
import type { DiaryEntryJson, PhotoMeta } from './types';

/**
 * Google Drive REST API v3 で日記を保存・読み込みする（スコープ drive.file）。
 * マイドライブに「写真日記」フォルダを作り、1日ごとに次の2ファイルを置く:
 *   YYYY-MM-DD.json … 日付・文章・メタデータ
 *   YYYY-MM-DD.jpg  … 写真（縮小・向き補正済み）
 * drive.file ではこのアプリが作ったファイルしか見えないので、他のファイルには触れない。
 */
export const FOLDER_NAME = '写真日記';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface DayFiles {
  date: Ymd;
  jsonId?: string;
  photoId?: string;
  /** JSON の description に入れた文章（一覧表示用） */
  preview?: string;
  modifiedTime?: string;
}

export class DriveError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export type TokenProvider = (opts?: { forceRefresh?: boolean }) => Promise<string>;

export class DriveClient {
  private folderId: string | null = null;

  constructor(private getToken: TokenProvider, private fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  private async request(url: string, init: RequestInit = {}, retry = true): Promise<Response> {
    const token = await this.getToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const res = await this.fetchImpl(url, { ...init, headers });
    if (res.status === 401 && retry) {
      // トークン切れ: 取り直して1回だけやり直す
      await this.getToken({ forceRefresh: true });
      return this.request(url, init, false);
    }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json())?.error?.message ?? ''; } catch { /* 本文なし */ }
      throw new DriveError(`Google ドライブのエラー（${res.status}）${detail ? ': ' + detail : ''}`, res.status);
    }
    return res;
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    return (await this.request(url, init)).json() as Promise<T>;
  }

  /** 「写真日記」フォルダを探し、なければ作る。 */
  async ensureFolder(): Promise<string> {
    if (this.folderId) return this.folderId;
    const q = `mimeType='${FOLDER_MIME}' and name='${FOLDER_NAME}' and 'root' in parents and trashed=false`;
    const found = await this.json<{ files: { id: string }[] }>(
      `${API}/files?${new URLSearchParams({ q, fields: 'files(id,name)', spaces: 'drive', orderBy: 'createdTime' })}`,
    );
    if (found.files.length > 0) {
      this.folderId = found.files[0].id;
    } else {
      const created = await this.json<{ id: string }>(`${API}/files?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME, parents: ['root'], appProperties: { photoDiary: 'root' } }),
      });
      this.folderId = created.id;
    }
    return this.folderId;
  }

  /** フォルダ内の日記ファイルを日付ごとにまとめて返す。 */
  async listDays(): Promise<Map<Ymd, DayFiles>> {
    const folder = await this.ensureFolder();
    const days = new Map<Ymd, DayFiles>();
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `'${folder}' in parents and trashed=false`,
        fields: 'nextPageToken,files(id,name,mimeType,description,appProperties,modifiedTime)',
        pageSize: '1000',
        spaces: 'drive',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const res = await this.json<{
        nextPageToken?: string;
        files: { id: string; name: string; mimeType: string; description?: string; appProperties?: Record<string, string>; modifiedTime?: string }[];
      }>(`${API}/files?${params}`);
      for (const f of res.files) {
        const m = /^(\d{4}-\d{2}-\d{2})\.(json|jpg)$/.exec(f.name);
        const date = f.appProperties?.diaryDate ?? m?.[1];
        const kind = f.appProperties?.kind ?? (m?.[2] === 'json' ? 'entry' : m?.[2] === 'jpg' ? 'photo' : undefined);
        if (!date || !kind) continue;
        const d = days.get(date) ?? { date };
        if (kind === 'entry') {
          d.jsonId = f.id;
          d.preview = f.description;
          d.modifiedTime = f.modifiedTime;
        } else if (kind === 'photo') {
          d.photoId = f.id;
        }
        days.set(date, d);
      }
      pageToken = res.nextPageToken;
    } while (pageToken);
    // JSON のない日（写真だけ残った途中の保存）は除く
    for (const [k, v] of days) if (!v.jsonId) days.delete(k);
    return days;
  }

  async loadEntry(files: DayFiles): Promise<DiaryEntryJson> {
    if (!files.jsonId) throw new Error('この日の日記はありません');
    return this.json<DiaryEntryJson>(`${API}/files/${files.jsonId}?alt=media`);
  }

  async loadPhoto(photoId: string): Promise<Blob> {
    return (await this.request(`${API}/files/${photoId}?alt=media`)).blob();
  }

  /**
   * 1日分を保存する。写真は新しく選んだ時だけ送る。
   * 既にファイルがあれば同じファイルを上書き（ID はそのまま）。
   */
  async saveEntry(args: {
    date: Ymd;
    text: string;
    existing?: DayFiles;
    previous?: DiaryEntryJson | null;
    newPhoto?: { blob: Blob; width: number; height: number; originalName?: string; originalOrientation?: number } | null;
    removePhoto?: boolean;
  }): Promise<{ files: DayFiles; entry: DiaryEntryJson }> {
    const folder = await this.ensureFolder();
    const { date } = args;
    const now = new Date().toISOString();
    let photoId = args.existing?.photoId;
    let photo: PhotoMeta | null = args.previous?.photo ?? null;

    if (args.newPhoto) {
      const meta = {
        name: `${date}.jpg`,
        mimeType: 'image/jpeg',
        appProperties: { diaryDate: date, kind: 'photo', app: 'photo-diary' },
      };
      photoId = await this.upload(photoId, folder, meta, args.newPhoto.blob);
      photo = {
        name: meta.name,
        width: args.newPhoto.width,
        height: args.newPhoto.height,
        originalName: args.newPhoto.originalName,
        originalOrientation: args.newPhoto.originalOrientation,
      };
    } else if (args.removePhoto && photoId) {
      await this.trash(photoId);
      photoId = undefined;
      photo = null;
    }

    const entry: DiaryEntryJson = {
      app: 'photo-diary',
      version: 1,
      date,
      text: args.text,
      photo,
      createdAt: args.previous?.createdAt ?? now,
      updatedAt: now,
    };
    const meta = {
      name: `${date}.json`,
      mimeType: 'application/json',
      description: args.text,
      appProperties: { diaryDate: date, kind: 'entry', app: 'photo-diary' },
    };
    const blob = new Blob([JSON.stringify(entry, null, 2)], { type: 'application/json' });
    const jsonId = await this.upload(args.existing?.jsonId, folder, meta, blob);
    return { files: { date, jsonId, photoId, preview: args.text, modifiedTime: now }, entry };
  }

  /** 「写真日記」フォルダに保存した表紙用フォントを探す（appProperties.kind = 'font'）。 */
  async findFont(fontId: string): Promise<{ id: string; name: string } | null> {
    const folder = await this.ensureFolder();
    const params = new URLSearchParams({
      q: `'${folder}' in parents and trashed=false`,
      fields: 'files(id,name,appProperties)',
      pageSize: '1000',
      spaces: 'drive',
    });
    const res = await this.json<{ files: { id: string; name: string; appProperties?: Record<string, string> }[] }>(`${API}/files?${params}`);
    const f = res.files.find((x) => x.appProperties?.kind === 'font' && x.appProperties?.fontId === fontId);
    return f ? { id: f.id, name: f.name } : null;
  }

  /** 表紙用フォントを「写真日記」フォルダに保存する（同じ fontId があれば上書き）。 */
  async saveFont(fontId: string, file: Blob, name: string): Promise<string> {
    const folder = await this.ensureFolder();
    const existing = await this.findFont(fontId);
    const meta = { name, mimeType: 'font/otf', appProperties: { kind: 'font', fontId, app: 'photo-diary' } };
    return this.upload(existing?.id, folder, meta, file.type ? file : new Blob([file], { type: 'font/otf' }));
  }

  async loadFile(id: string): Promise<Blob> {
    return (await this.request(`${API}/files/${id}?alt=media`)).blob();
  }

  /** その日の日記をゴミ箱に移す。 */
  async deleteDay(files: DayFiles): Promise<void> {
    if (files.photoId) await this.trash(files.photoId);
    if (files.jsonId) await this.trash(files.jsonId);
  }

  private async trash(id: string) {
    await this.request(`${API}/files/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  }

  private async upload(fileId: string | undefined, folder: string, meta: Record<string, unknown>, data: Blob): Promise<string> {
    const boundary = `photo-diary-${Math.random().toString(36).slice(2)}`;
    const metaBody = fileId ? meta : { ...meta, parents: [folder] };
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
      JSON.stringify(metaBody),
      `\r\n--${boundary}\r\nContent-Type: ${data.type || 'application/octet-stream'}\r\n\r\n`,
      data,
      `\r\n--${boundary}--`,
    ]);
    const url = fileId
      ? `${UPLOAD}/files/${fileId}?uploadType=multipart&fields=id`
      : `${UPLOAD}/files?uploadType=multipart&fields=id`;
    const res = await this.json<{ id: string }>(url, {
      method: fileId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return res.id;
  }
}
