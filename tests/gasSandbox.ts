/**
 * テスト用: 中継（gas/Code.gs）を、そのまま Node の中で動かす。
 * Apps Script の DriveApp・ContentService・LockService・Utilities を、このコードが使う分だけ偽物にする。
 * vitest では fetch の代わりに、Playwright ではネットワークの差し替えに使う。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CODE_PATH = fileURLToPath(new URL('../gas/Code.gs', import.meta.url));

export interface GasFile {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  trashed: boolean;
  updated: Date;
  description?: string;
}

class Iter<T> {
  private i = 0;
  constructor(private items: T[]) {}
  hasNext() { return this.i < this.items.length; }
  next() { return this.items[this.i++]; }
}

export interface SandboxOptions {
  token?: string;
  /** 本物の DriveApp と同じく、ゴミ箱のファイルも getFiles / getFilesByName で返す（既定 true） */
  listTrashed?: boolean;
}

export class GasSandbox {
  readonly token: string;
  /** 「写真日記」フォルダの中身（ゴミ箱のものも含む） */
  files: GasFile[] = [];
  folders: string[] = [];
  calls: { action: string; date?: string }[] = [];
  private doPost: (e: { postData: { contents: string } }) => { text: string };
  private clock = Date.parse('2026-12-23T00:00:00Z');

  constructor(opts: SandboxOptions = {}) {
    this.token = opts.token ?? 'test-secret';
    const listTrashed = opts.listTrashed ?? true;
    const src = readFileSync(CODE_PATH, 'utf8');
    if (!/const TOKEN = '[^']*';/.test(src)) throw new Error('gas/Code.gs に TOKEN の行がありません');
    const code = src.replace(/const TOKEN = '[^']*';/, `const TOKEN = ${JSON.stringify(this.token)};`);
    const self = this;
    const now = () => new Date((self.clock += 1000));
    const visible = (f: GasFile) => listTrashed || !f.trashed;
    const wrapFile = (f: GasFile): Record<string, (...a: any[]) => any> => ({
      getName: () => f.name,
      getDescription: () => f.description ?? null,
      setDescription: (d: string) => { f.description = d; return wrapFile(f); },
      getLastUpdated: () => f.updated,
      isTrashed: () => f.trashed,
      setTrashed: (t: boolean) => { f.trashed = t; f.updated = now(); },
      setContent: (s: string) => { f.bytes = new TextEncoder().encode(s); f.updated = now(); return wrapFile(f); },
      getThumbnail: () => null,
      getBlob: () => ({
        getDataAsString: () => new TextDecoder().decode(f.bytes),
        getBytes: () => Array.from(f.bytes, (b) => (b > 127 ? b - 256 : b)),
      }),
    });
    const folder = {
      getFilesByName: (name: string) => new Iter(self.files.filter((f) => f.name === name && visible(f)).map(wrapFile)),
      getFiles: () => new Iter(self.files.filter(visible).map(wrapFile)),
      createFile: (a: string | { name: string; mime: string; bytes: number[] }, content?: string, mime?: string) => {
        const f: GasFile =
          typeof a === 'string'
            ? { name: a, mimeType: mime ?? 'text/plain', bytes: new TextEncoder().encode(content ?? ''), trashed: false, updated: now() }
            : { name: a.name, mimeType: a.mime, bytes: Uint8Array.from(a.bytes, (b) => b & 0xff), trashed: false, updated: now() };
        self.files.push(f);
        return wrapFile(f);
      },
    };
    const root = {
      getFoldersByName: (name: string) => new Iter(self.folders.includes(name) ? [folder] : []),
      createFolder: (name: string) => { self.folders.push(name); return folder; },
    };
    const services = {
      DriveApp: { getRootFolder: () => root },
      ContentService: {
        MimeType: { JSON: 'application/json' },
        createTextOutput: (text: string) => ({ text, setMimeType() { return this; } }),
      },
      LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
      Utilities: {
        base64Encode: (bytes: number[]) => Buffer.from(Uint8Array.from(bytes, (b) => b & 0xff)).toString('base64'),
        base64Decode: (s: string) => Array.from(Buffer.from(s, 'base64'), (b) => (b > 127 ? b - 256 : b)),
        newBlob: (bytes: number[], mime: string, name: string) => ({ bytes, mime, name }),
      },
    };
    const names = Object.keys(services);
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    this.doPost = new Function(...names, `${code}\nreturn doPost;`)(...names.map((n) => services[n as keyof typeof services]));
  }

  /** 中継に POST した時の返事（JSON の文字列）。 */
  post(body: string): string {
    try {
      const req = JSON.parse(body);
      this.calls.push({ action: req.action, date: req.date });
    } catch { /* 中継が bad_json を返す */ }
    return this.doPost({ postData: { contents: body } }).text;
  }

  /** fetch の代わり（vitest 用）。本物と同じく text/plain で JSON を送る前提。 */
  fetch: typeof fetch = async (_url, init) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    return new Response(this.post(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  file(name: string): GasFile | undefined {
    return this.files.find((f) => f.name === name && !f.trashed);
  }
}
