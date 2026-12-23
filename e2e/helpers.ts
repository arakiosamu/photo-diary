import type { Page } from '@playwright/test';
import jpeg from 'jpeg-js';
import { FakeDrive } from '../tests/fakeDrive';

/** GIS（Google のログイン部品）の代わり。ボタンを押すとすぐトークンを返す。 */
const GIS_STUB = `
window.google = { accounts: { oauth2: {
  initTokenClient(cfg) {
    window.__gisConfig = { client_id: cfg.client_id, scope: cfg.scope };
    return { requestAccessToken() { setTimeout(() => cfg.callback({ access_token: 'test-token', expires_in: 3600 }), 10); } };
  },
  revoke() {},
} } };`;

export async function setupMocks(page: Page, fake: FakeDrive, clientId = 'test-client.apps.googleusercontent.com') {
  await page.route('**/config.json', (r) => r.fulfill({ json: { googleClientId: clientId } }));
  await page.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ contentType: 'text/javascript', body: GIS_STUB }));
  await page.route('https://www.googleapis.com/**', async (route) => {
    const req = route.request();
    const res = fake.handle({
      method: req.method(),
      url: req.url(),
      headers: await req.allHeaders(),
      body: req.postDataBuffer() ?? undefined,
    });
    await route.fulfill({ status: res.status, headers: res.headers, body: typeof res.body === 'string' ? res.body : Buffer.from(res.body) });
  });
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
