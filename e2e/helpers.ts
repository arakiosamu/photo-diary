import { expect, type Page } from '@playwright/test';
import jpeg from 'jpeg-js';
import { GasSandbox } from '../tests/gasSandbox';

export const RELAY_URL = 'https://script.google.com/macros/s/TEST-DEPLOY/exec';
const CORS = { 'Access-Control-Allow-Origin': '*' };

/**
 * 中継（Apps Script のウェブアプリ）の代わり。中の処理は gas/Code.gs をそのまま動かす（tests/gasSandbox.ts）。
 * 本物は POST に 302 で script.googleusercontent.com へリダイレクトして JSON を返すが、Playwright の
 * route はリダイレクト先を差し替えられないので、POST にそのまま JSON を返す（redirect: 'follow' はユニットテストで確かめる）。
 * CORS のプリフライトが起きないこと（text/plain で送ること）は、OPTIONS を 405 にして確かめる。
 * withSettings なら、中継の URL と合言葉を端末に保存した状態で始める。
 */
export async function setupMocks(page: Page, gas: GasSandbox, opts: { withSettings?: boolean } = {}) {
  const stats = { inFlight: 0, maxInFlight: 0, actions: [] as string[] };
  await page.route('**/config.json', (r) => r.fulfill({ status: 404, body: '' }));
  await page.route((u) => u.href.startsWith(RELAY_URL), async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fulfill({ status: 405, body: '' });
    if (!(req.headers()['content-type'] ?? '').startsWith('text/plain')) return route.fulfill({ status: 415, headers: CORS, body: '' });
    try { stats.actions.push(String(JSON.parse(req.postData() ?? '{}').action)); } catch { /* 数えない */ }
    stats.maxInFlight = Math.max(stats.maxInFlight, ++stats.inFlight);
    // 中継は1回に1秒近くかかることがある。少し待って、同時に送る数を数えられるようにする
    await new Promise((r) => setTimeout(r, 30));
    const body = gas.post(req.postData() ?? '');
    stats.inFlight--;
    await route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body });
  });
  if (opts.withSettings ?? true) {
    await page.addInitScript(
      ([url, token]) => { if (!localStorage.getItem('photo-diary.relay')) localStorage.setItem('photo-diary.relay', JSON.stringify({ url, token })); },
      [RELAY_URL, gas.token],
    );
  }
  return stats;
}

/** 横長の画素に EXIF の向き（Orientation）を付けた JPEG */
export function jpegWithExif(width: number, height: number, orientation: number): Buffer {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // 左上を赤、右下を青にして向きを見分けられるようにする
      const left = x < width / 2;
      const top = y < height / 2;
      data[i] = top && left ? 230 : 40;
      data[i + 1] = top && !left ? 200 : 60;
      data[i + 2] = !top ? 210 : 50;
      data[i + 3] = 255;
    }
  }
  const raw = Buffer.from(jpeg.encode({ data, width, height }, 85).data);
  const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 0x08, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0, 0, 0];
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = app1.length + 2;
  return Buffer.concat([raw.subarray(0, 2), Buffer.from([0xff, 0xe1, len >> 8, len & 0xff, ...app1]), raw.subarray(2)]);
}

export function decodeJpeg(bytes: Uint8Array) {
  return jpeg.decode(bytes, { maxMemoryUsageInMB: 1024 });
}

/**
 * EXIF に向き・撮影日（DateTimeOriginal）・位置情報（GPS）を入れた JPEG（ビッグエンディアン）。
 * 保存した写真からこれらが消えていることを確かめるのに使う。
 */
export function jpegWithMeta(width: number, height: number, meta: { orientation?: number; date?: string; gps?: boolean } = {}): Buffer {
  const base = jpegWithExif(width, height, 1);
  // jpegWithExif が入れた APP1 を取り除いた、素の JPEG
  const app1Len = (base[4] << 8) | base[5];
  const raw = Buffer.concat([base.subarray(0, 2), base.subarray(4 + app1Len)]);
  const u16 = (v: number) => [v >> 8, v & 0xff];
  const u32 = (v: number) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  const entry = (tag: number, type: number, count: number, value: number[]) => [...u16(tag), ...u16(type), ...u32(count), ...value];
  const date = [...(meta.date ?? '2026:12:20 10:00:00')].map((c) => c.charCodeAt(0)).concat(0); // 20 バイト
  // 配置: 0 ヘッダ(8) / 8 IFD0(2+3*12+4=42) / 50 ExifIFD(2+12+4=18) / 68 日付(20) / 88 GPS IFD(2+2*12+4=30) / 118 緯度(24)
  const ifd0 = [...u16(3), ...entry(0x0112, 3, 1, [...u16(meta.orientation ?? 1), 0, 0]), ...entry(0x8769, 4, 1, u32(50)), ...entry(0x8825, 4, 1, u32(88)), ...u32(0)];
  const exif = [...u16(1), ...entry(0x9003, 2, 20, u32(68)), ...u32(0)];
  const gps = [...u16(2), ...entry(0x0001, 2, 2, [0x4e, 0, 0, 0]), ...entry(0x0002, 5, 3, u32(118)), ...u32(0)];
  const lat = [...u32(35), ...u32(1), ...u32(39), ...u32(1), ...u32(3125), ...u32(100)];
  const tiff = [0x4d, 0x4d, 0, 42, ...u32(8), ...ifd0, ...exif, ...date, ...gps, ...lat];
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = app1.length + 2;
  return Buffer.concat([raw.subarray(0, 2), Buffer.from([0xff, 0xe1, len >> 8, len & 0xff, ...app1]), raw.subarray(2)]);
}

/** JPEG に APP1（EXIF）があるか */
export function hasExif(bytes: Uint8Array): boolean {
  let p = 2;
  while (p + 4 <= bytes.length && bytes[p] === 0xff) {
    const marker = bytes[p + 1];
    if (marker === 0xda) return false;
    if (marker === 0xe1) return true;
    p += 2 + ((bytes[p + 2] << 8) | bytes[p + 3]);
  }
  return false;
}

/** フォントを選ぶ（ボタンを押して、下から出る一覧の行を押す） */
export async function pickFont(page: Page, selector: string, value: string) {
  await page.locator(selector).click();
  await page.locator(`.font-sheet [role="option"][data-value="${value}"]`).click();
  await expect(page.locator('.font-sheet')).toHaveCount(0);
}
