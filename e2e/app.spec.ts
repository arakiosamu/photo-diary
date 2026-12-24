import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { FakeDrive } from '../tests/fakeDrive';
import { DriveClient } from '../src/drive';
import { sampleEntries } from '../scripts/sample-data';
import { setupMocks, jpegWithExif, decodeJpeg } from './helpers';

const SHOTS = 'artifacts/screenshots';
mkdirSync(SHOTS, { recursive: true });

/** Drive に見本の日記を入れておく（アプリと同じ DriveClient で書き込む） */
async function seed(fake: FakeDrive) {
  const drive = new DriveClient(async () => fake.validToken, fake.fetch);
  for (const e of sampleEntries()) {
    await drive.saveEntry({
      date: e.date,
      text: e.text,
      newPhoto: e.photo ? { blob: new Blob([e.photo.jpeg as BlobPart], { type: 'image/jpeg' }), width: e.photo.width, height: e.photo.height } : null,
    });
  }
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

test('ログインして写真と文章を保存し、開き直して編集できる', async ({ page }) => {
  const fake = new FakeDrive();
  await setupMocks(page, fake);
  await page.goto('./');
  await expect(page.getByRole('heading', { name: '写真日記' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/01-login.png` });
  await page.getByRole('button', { name: 'Google でログイン' }).click();
  await expect(page.getByText('2026年12月')).toBeVisible();
  // GIS には設定のクライアント ID と drive.file スコープが渡る
  expect(await page.evaluate(() => (window as any).__gisConfig)).toEqual({
    client_id: 'test-client.apps.googleusercontent.com',
    scope: 'https://www.googleapis.com/auth/drive.file',
  });
  expect(fake.byName('写真日記')).toHaveLength(1);

  await page.getByRole('link', { name: '今日を書く' }).click();
  await expect(page.getByRole('heading', { name: '2026年12月23日（水）' })).toBeVisible();

  // 横長 3000x2000 の画素に「時計回りに90度回す」向き（6）が付いた写真 → 縦長 1600x2400 になるはず
  await page.locator('#pick-gallery').setInputFiles({ name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: jpegWithExif(3000, 2000, 6) });
  await expect(page.locator('.photo-box img')).toBeVisible();
  const counter = page.locator('#counter');
  await expect(counter).toHaveText('残り 200 字');
  await page.locator('#diary-text').fill('冬至の次の日。🍊 ゆず湯の残りでみかんを温めた。');
  await expect(counter).toHaveText(`残り 176 字`);
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();

  const [json] = fake.byName('2026-12-23.json');
  const [photo] = fake.byName('2026-12-23.jpg');
  const entry = JSON.parse(new TextDecoder().decode(json.content));
  expect(entry).toMatchObject({ date: '2026-12-23', text: '冬至の次の日。🍊 ゆず湯の残りでみかんを温めた。', photo: { width: 1600, height: 2400, originalOrientation: 6 } });
  const img = decodeJpeg(photo.content);
  expect([img.width, img.height]).toEqual([1600, 2400]);
  // 向きの確認: 元の左上（赤）は、時計回りに90度回すと右上に来る
  const px = (x: number, y: number) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
  expect(px(img.width - 50, 50)[0]).toBeGreaterThan(180);
  expect(px(50, 50)[0]).toBeLessThan(100);

  // 開き直して編集（再読み込みしてもログインは保たれる）
  await page.goto('./#/');
  await page.reload();
  await expect(page.getByRole('heading', { name: '2026年12月' })).toBeVisible();
  await page.getByRole('link', { name: /2026年12月23日（水）（記録あり）/ }).click();
  await expect(page.locator('#diary-text')).toHaveValue('冬至の次の日。🍊 ゆず湯の残りでみかんを温めた。');
  await expect(page.locator('.photo-box img')).toBeVisible();
  await page.locator('#diary-text').fill('書き直した。');
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(fake.byName('2026-12-23.json')).toHaveLength(1);
  expect(fake.byName('2026-12-23.json')[0].id).toBe(json.id);
  expect(fake.byName('2026-12-23.jpg')[0].id).toBe(photo.id);
  expect(JSON.parse(new TextDecoder().decode(fake.byName('2026-12-23.json')[0].content)).text).toBe('書き直した。');
});

test('200字を超えると保存できない', async ({ page }) => {
  const fake = new FakeDrive();
  await setupMocks(page, fake);
  await page.goto('./#/day/2026-12-20');
  await page.getByRole('button', { name: 'Google でログイン' }).click();
  await page.locator('#diary-text').fill('あ'.repeat(199) + '👨‍👩‍👧');
  await expect(page.locator('#counter')).toHaveText('残り 0 字');
  await expect(page.getByRole('button', { name: '保存する' })).toBeEnabled();
  await page.locator('#diary-text').fill('あ'.repeat(201));
  await expect(page.locator('#counter')).toHaveText('1 字オーバー');
  await expect(page.getByRole('button', { name: '保存する' })).toBeDisabled();
});

test('一覧・記録・書き出しの画面写真と、PDF の書き出し', async ({ page }) => {
  const fake = new FakeDrive();
  await seed(fake);
  await setupMocks(page, fake);
  await page.goto('./');
  await page.getByRole('button', { name: 'Google でログイン' }).click();
  await expect(page.locator('.entry-list li')).toHaveCount(7);
  await page.screenshot({ path: `${SHOTS}/02-calendar.png`, fullPage: true });

  await page.getByRole('link', { name: /2026年12月10日/ }).first().click();
  await expect(page.locator('.photo-box img')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/03-day.png`, fullPage: true });

  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await expect(page.locator('.summary')).toHaveText('7日分 → 全22ページ（表紙・裏表紙＋本文20ページ、うち白紙13ページ）');
  // 既定は案1（表紙E・裏表紙D）
  await expect(page.getByRole('radio', { name: /素材E/ }).first()).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: `${SHOTS}/04-export.png`, fullPage: true });

  // 表紙を B に変えると、再読み込み後も覚えている
  await page.getByRole('radiogroup', { name: '表紙の素材', exact: true }).getByRole('radio', { name: /素材B/ }).click();
  await page.reload();
  await expect(page.getByRole('radiogroup', { name: '表紙の素材', exact: true }).getByRole('radio', { name: /素材B/ })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: `${SHOTS}/05-export-cover-b.png` });
  await page.getByRole('radiogroup', { name: '表紙の素材', exact: true }).getByRole('radio', { name: /素材E/ }).click();

  // 中綴じにすると 4 の倍数
  await page.locator('#binding').selectOption('saddle');
  await expect(page.locator('.summary')).toHaveText('7日分 → 全10ページ（表紙・裏表紙＋本文8ページ、うち白紙1ページ）');
  await page.locator('#binding').selectOption('perfect');

  // フォントを選ぶ（選んだものだけ読み込まれる）
  const fontRequests: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/fonts/extra/')) fontRequests.push(decodeURIComponent(r.url())); });
  await page.locator('#title-font').selectOption('kohaku');
  await page.locator('#body-font').selectOption('aiko');
  await expect(page.locator('.font-sample')).toHaveCSS('font-family', /pd-title-aiko/);
  await expect(page.locator('.cp-frame').first()).toHaveCSS('font-family', /pd-title-kohaku/);
  expect(fontRequests.some((u) => u.endsWith('Kohakutou-U.otf'))).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('AikoWeb.otf'))).toBe(true);
  expect(fontRequests.some((u) => u.includes('asago'))).toBe(false);
  await page.screenshot({ path: `${SHOTS}/07-export-fonts.png`, fullPage: true });

  await page.getByRole('button', { name: 'PDFを作る' }).click();
  const link = page.getByRole('link', { name: 'PDFを保存する' });
  await expect(link).toBeVisible({ timeout: 90_000 });
  await page.screenshot({ path: `${SHOTS}/06-export-done.png`, fullPage: true });
  const download = page.waitForEvent('download');
  await link.click();
  const file = await (await download).path();
  const { readFileSync, copyFileSync } = await import('node:fs');
  copyFileSync(file, 'artifacts/browser-export.pdf');
  const doc = await PDFDocument.load(readFileSync(file));
  expect(doc.getPageCount()).toBe(22);
});

test('古い Mac のかなフォント（SAKURA）を本文に選ぶと、かなを置き換えて見せ、PDF も作れる', async ({ page }) => {
  const fake = new FakeDrive();
  await seed(fake);
  await setupMocks(page, fake);
  await page.goto('./');
  await page.getByRole('button', { name: 'Google でログイン' }).click();
  await expect(page.locator('.entry-list li')).toHaveCount(7);
  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await page.locator('#binding').selectOption('saddle');

  const fontRequests: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/fonts/extra/')) fontRequests.push(decodeURIComponent(r.url())); });
  await page.locator('#body-font').selectOption('sakura');
  // 「朝から雪。」→ 朝 は補う側、「から」は SAKURAひらがなの「t」「o」の位置
  const kana = page.locator('.font-sample span').first();
  await expect(kana).toHaveCSS('font-family', /pd-title-sakura/);
  await expect(kana).toHaveText('to');
  expect(await page.evaluate(() => document.fonts.check("16px 'pd-title-sakura'"))).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('SAKURAh.TTF'))).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('SAKURA.TTF'))).toBe(true);
  await page.locator('.font-sample').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/08-export-body-sakura.png` });

  await page.getByRole('button', { name: 'PDFを作る' }).click();
  const link = page.getByRole('link', { name: 'PDFを保存する' });
  await expect(link).toBeVisible({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await link.click();
  const file = await (await download).path();
  const { readFileSync, copyFileSync } = await import('node:fs');
  copyFileSync(file, 'artifacts/browser-export-sakura.pdf');
  const doc = await PDFDocument.load(readFileSync(file));
  expect(doc.getPageCount()).toBe(10);
});
