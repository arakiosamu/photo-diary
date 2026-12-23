import type { Page } from '@playwright/test';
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
  const stats = { inFlight: 0, maxInFlight: 0 };
  await page.route('**/config.json', (r) => r.fulfill({ status: 404, body: '' }));
  await page.route((u) => u.href.startsWith(RELAY_URL), async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fulfill({ status: 405, body: '' });
    if (!(req.headers()['content-type'] ?? '').startsWith('text/plain')) return route.fulfill({ status: 415, headers: CORS, body: '' });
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
