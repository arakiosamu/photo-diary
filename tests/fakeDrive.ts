/**
 * テスト用の偽 Google Drive（REST API v3 のうち、このアプリが使う部分だけ）。
 * vitest では fetch の代わりに、Playwright ではネットワークの差し替えに使う。
 */
export interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  description?: string;
  appProperties?: Record<string, string>;
  trashed: boolean;
  modifiedTime: string;
  createdTime: string;
  content: Uint8Array;
}

export interface FakeRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Uint8Array;
}

export interface FakeResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export class FakeDrive {
  files = new Map<string, FakeFile>();
  requests: { method: string; path: string }[] = [];
  validToken = 'test-token';
  private seq = 0;
  private clock = Date.parse('2026-12-23T00:00:00Z');

  private now() {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  handle(req: FakeRequest): FakeResponse {
    const url = new URL(req.url);
    this.requests.push({ method: req.method, path: url.pathname });
    const auth = req.headers['authorization'] ?? req.headers['Authorization'];
    if (auth !== `Bearer ${this.validToken}`) return json(401, { error: { code: 401, message: 'Invalid Credentials' } });

    const m = /^\/(upload\/)?drive\/v3\/files(?:\/([^/]+))?$/.exec(url.pathname);
    if (!m) return json(404, { error: { message: 'not found' } });
    const [, upload, id] = m;

    if (req.method === 'GET' && !id) return this.list(url);
    if (req.method === 'GET' && id) {
      const f = this.files.get(id);
      if (!f) return json(404, { error: { message: 'File not found' } });
      if (url.searchParams.get('alt') === 'media') return { status: 200, headers: { 'content-type': f.mimeType }, body: f.content };
      return json(200, this.meta(f));
    }
    if (req.method === 'POST' && !id) {
      const { meta, data } = upload ? parseMultipart(req) : { meta: JSON.parse(dec.decode(req.body)), data: new Uint8Array() };
      const now = this.now();
      const f: FakeFile = {
        id: `f${++this.seq}`,
        name: meta.name,
        mimeType: meta.mimeType ?? 'application/octet-stream',
        parents: meta.parents ?? ['root'],
        description: meta.description,
        appProperties: meta.appProperties,
        trashed: false,
        createdTime: now,
        modifiedTime: now,
        content: data,
      };
      this.files.set(f.id, f);
      return json(200, { id: f.id });
    }
    if (req.method === 'PATCH' && id) {
      const f = this.files.get(id);
      if (!f) return json(404, { error: { message: 'File not found' } });
      const { meta, data } = upload ? parseMultipart(req) : { meta: JSON.parse(dec.decode(req.body)), data: null };
      if (meta.parents) return json(400, { error: { message: 'parents は PATCH で直接は変えられない' } });
      Object.assign(f, {
        ...(meta.name !== undefined && { name: meta.name }),
        ...(meta.mimeType !== undefined && { mimeType: meta.mimeType }),
        ...(meta.description !== undefined && { description: meta.description }),
        ...(meta.appProperties !== undefined && { appProperties: { ...f.appProperties, ...meta.appProperties } }),
        ...(meta.trashed !== undefined && { trashed: meta.trashed }),
      });
      if (data) f.content = data;
      f.modifiedTime = this.now();
      return json(200, { id: f.id });
    }
    return json(405, { error: { message: 'method not allowed' } });
  }

  private meta(f: FakeFile) {
    const { content: _c, ...rest } = f;
    return rest;
  }

  private list(url: URL): FakeResponse {
    const q = url.searchParams.get('q') ?? '';
    const pageSize = Number(url.searchParams.get('pageSize') ?? 100);
    const start = Number(url.searchParams.get('pageToken') ?? 0);
    const all = [...this.files.values()].filter((f) => matches(f, q));
    const page = all.slice(start, start + pageSize);
    const next = start + pageSize < all.length ? String(start + pageSize) : undefined;
    return json(200, { files: page.map((f) => this.meta(f)), ...(next && { nextPageToken: next }) });
  }

  /** テスト用: 名前でファイルを探す */
  byName(name: string) {
    return [...this.files.values()].filter((f) => f.name === name && !f.trashed);
  }

  /** fetch として使う */
  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k.toLowerCase()] = v));
    const body = init.body ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()) : undefined;
    const r = this.handle({ method: (init.method ?? 'GET').toUpperCase(), url, headers, body });
    return new Response(r.status === 204 ? null : (r.body as BodyInit), { status: r.status, headers: r.headers });
  };
}

function json(status: number, obj: unknown): FakeResponse {
  return { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(obj) };
}

/** Drive の q のうち、このアプリが使う条件だけを解釈する */
function matches(f: FakeFile, q: string): boolean {
  for (const cond of q.split(/\s+and\s+/)) {
    let m: RegExpExecArray | null;
    if ((m = /^mimeType='(.+)'$/.exec(cond))) { if (f.mimeType !== m[1]) return false; }
    else if ((m = /^name='(.+)'$/.exec(cond))) { if (f.name !== m[1]) return false; }
    else if ((m = /^'(.+)' in parents$/.exec(cond))) { if (!f.parents.includes(m[1])) return false; }
    else if (cond === 'trashed=false') { if (f.trashed) return false; }
    else if (cond.trim()) throw new Error(`FakeDrive: 未対応の条件 ${cond}`);
  }
  return true;
}

function indexOf(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** multipart/related（メタデータ JSON ＋ 本体）を分ける */
export function parseMultipart(req: FakeRequest): { meta: any; data: Uint8Array } {
  const ct = req.headers['content-type'] ?? '';
  const boundary = /boundary=([^;]+)/.exec(ct)?.[1];
  if (!boundary || !req.body) throw new Error('multipart ではない');
  const body = req.body;
  const delim = enc.encode(`--${boundary}`);
  const parts: Uint8Array[] = [];
  let pos = indexOf(body, delim);
  while (pos >= 0) {
    const start = pos + delim.length;
    if (body[start] === 45 && body[start + 1] === 45) break; // "--"
    const next = indexOf(body, delim, start);
    parts.push(body.slice(start + 2, next - 2)); // 先頭の CRLF と末尾の CRLF を除く
    pos = next;
  }
  const split = (p: Uint8Array) => {
    const i = indexOf(p, enc.encode('\r\n\r\n'));
    return { head: dec.decode(p.slice(0, i)), data: p.slice(i + 4) };
  };
  const [metaPart, dataPart] = parts.map(split);
  if (!/application\/json/.test(metaPart.head)) throw new Error('最初のパートが JSON ではない');
  return { meta: JSON.parse(dec.decode(metaPart.data)), data: dataPart?.data ?? new Uint8Array() };
}
