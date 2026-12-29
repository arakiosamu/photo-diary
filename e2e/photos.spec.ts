import { test, expect, type Page } from '@playwright/test';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib';
import { GasSandbox } from '../tests/gasSandbox';
import { RelayClient } from '../src/relay';
import { readJpegSize } from '../src/exif';
import { makePhoto } from '../scripts/sample-data';
import { setupMocks, jpegWithMeta, RELAY_URL } from './helpers';

const SHOTS = 'artifacts/screenshots';
mkdirSync(SHOTS, { recursive: true });

const readJson = (gas: GasSandbox, name: string) => JSON.parse(new TextDecoder().decode(gas.file(name)!.bytes));
/** iPad の WebKit では、手元の macOS でボタンの押下が <html> に取られることがあるので、押す出来事を直接送る（e2e/mincho.spec.ts と同じ） */
const tap = (l: import('@playwright/test').Locator) => l.dispatchEvent('click');
const alive = (gas: GasSandbox) => gas.files.filter((f) => !f.trashed).map((f) => f.name).sort();

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

/** 1〜4枚（縦長・横長まじり）の日を中継に入れる */
async function seedPhotos(gas: GasSandbox) {
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  const sizes: [number, number][][] = [
    [[2400, 1800]],
    [[1800, 2400], [2400, 1600]],
    [[2400, 1800], [1800, 2400], [1800, 2400]],
    [[2400, 1800], [1800, 2400], [2400, 1800], [2400, 2400]],
  ];
  for (const [i, list] of sizes.entries()) {
    const date = `2026-12-${String(10 + i).padStart(2, '0')}`;
    await relay.saveDay({
      date,
      text: `写真${list.length}枚の日。縦長と横長をまぜた。`,
      photos: list.map(([w, h], k) => ({ blob: new Blob([makePhoto(w, h, i * 4 + k + 1) as BlobPart], { type: 'image/jpeg' }), width: w, height: h })),
    });
  }
}

test('iPad: ギャラリーから3枚まとめて選び、カメラで1枚足し、並べ替え・1枚ずつ外して保存できる。カレンダーは1枚目と枚数の印', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  await page.goto('./#/day/2026-12-20');
  await expect(page.locator('#diary-text')).toBeVisible();
  await expect(page.locator('#pick-gallery')).toHaveAttribute('multiple', '');
  await expect(page.locator('.photo-count')).toHaveText('写真は4枚まで入れられます。');

  // 1枚: 今までと同じ見た目（img 1つ。並びのボタンは出さない）
  await page.locator('#pick-gallery').setInputFiles({ name: 'A.jpg', mimeType: 'image/jpeg', buffer: jpegWithMeta(3000, 2000, { date: '2026:12:20 10:00:00' }) });
  await expect(page.locator('.photo-box > img')).toBeVisible();
  await expect(page.locator('.photo-strip')).toBeHidden();
  await expect(page.locator('label[for="pick-gallery"]')).toHaveText('ギャラリーから足す');
  await page.screenshot({ path: `${SHOTS}/photos-ipad-1.png`, fullPage: true });

  // ギャラリーから2枚まとめて足す → 3枚（大1+小2）
  await page.locator('#pick-gallery').setInputFiles([
    { name: 'B.jpg', mimeType: 'image/jpeg', buffer: jpegWithMeta(2000, 3000, { date: '2026:12:20 11:00:00' }) },
    { name: 'C.jpg', mimeType: 'image/jpeg', buffer: jpegWithMeta(2000, 3000, { date: '2026:12:20 12:00:00' }) },
  ]);
  await expect(page.locator('.photo-grid img')).toHaveCount(3);
  await expect(page.locator('.photo-strip li')).toHaveCount(3);
  await expect(page.locator('.photo-count')).toContainText('写真 3/4枚');
  await page.screenshot({ path: `${SHOTS}/photos-ipad-3.png`, fullPage: true });

  // カメラで1枚足す → 4枚。これ以上は足せない
  await page.locator('#pick-camera').setInputFiles({ name: 'D.jpg', mimeType: 'image/jpeg', buffer: jpegWithMeta(2600, 2600, { date: '2026:12:20 13:00:00' }) });
  await expect(page.locator('.photo-grid img')).toHaveCount(4);
  await expect(page.locator('#pick-gallery')).toBeDisabled();
  await expect(page.locator('#pick-camera')).toBeDisabled();
  await page.locator('#diary-text').fill('写真を4枚えらんだ日。');
  await page.screenshot({ path: `${SHOTS}/photos-ipad-4.png`, fullPage: true });

  // 4枚目（正方形）を1枚目へ（3回前へ）
  for (const n of [4, 3, 2]) await tap(page.getByRole('button', { name: `${n}枚目を前へ` }));
  // 3枚目（B）を外す
  await tap(page.getByRole('button', { name: '3枚目を外す' }));
  await expect(page.locator('.photo-grid img')).toHaveCount(3);
  await tap(page.getByRole('button', { name: '保存する' }));
  await expect(page.getByText(/保存しました/)).toBeVisible();

  const json = readJson(gas, '2026-12-20.json');
  expect(json.photos.map((p: { width: number; height: number }) => [p.width, p.height])).toEqual([[2400, 2400], [2400, 1600], [1600, 2400]]);
  expect(json.photoMeta).toMatchObject({ name: '2026-12-20.jpg', width: 2400, height: 2400, originalName: 'D.jpg' });
  expect(readJpegSize(gas.file('2026-12-20.jpg')!.bytes)).toEqual({ width: 2400, height: 2400 });
  expect(alive(gas).filter((n) => !n.startsWith('2026-12-20'))).toEqual(['2026-32-20.jpg', '2026-32-20.json', '2026-52-20.jpg', '2026-52-20.json']);

  // 開き直すと同じ並び。カレンダーは1枚目の小さな写真と「3」の印
  await page.goto('./#/calendar');
  await page.reload();
  const cell = page.getByRole('link', { name: /2026年12月20日（日）（記録あり）（写真3枚）/ });
  await expect(cell.locator('.cal-count')).toHaveText('3');
  await expect(cell.locator('img.cal-thumb')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/photos-ipad-calendar.png`, fullPage: true });
  await tap(cell);
  await expect(page.locator('.photo-grid img')).toHaveCount(3);
  await page.screenshot({ path: `${SHOTS}/photos-ipad-reopen.png`, fullPage: true });

  // 2枚にして保存 → 使わなくなった置き場はゴミ箱へ
  await tap(page.getByRole('button', { name: '2枚目を外す' }));
  await expect(page.locator('.photo-grid img')).toHaveCount(2);
  await page.screenshot({ path: `${SHOTS}/photos-ipad-2.png`, fullPage: true });
  await tap(page.getByRole('button', { name: '保存する' }));
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(alive(gas).filter((n) => !n.startsWith('2026-12-20'))).toHaveLength(2);
  expect(readJson(gas, '2026-12-20.json').photos).toHaveLength(2);
});

test('iPad: 1枚の日（前の版で保存した記録）は今までどおり見え、写真を外すこともできる', async ({ page }) => {
  const gas = new GasSandbox();
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  await relay.saveDay({ date: '2026-12-21', text: '1枚の日', newPhoto: { blob: new Blob([makePhoto(2400, 1800, 3) as BlobPart], { type: 'image/jpeg' }), width: 2400, height: 1800 } });
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  await page.goto('./#/day/2026-12-21');
  await expect(page.locator('.photo-box > img')).toBeVisible();
  await expect(page.locator('.photo-grid')).toHaveCount(0);
  await expect(page.locator('.photo-strip')).toBeHidden();
  await tap(page.getByRole('button', { name: '写真を外す' }));
  await expect(page.locator('.photo-box')).toContainText('写真はまだありません');
  await tap(page.getByRole('button', { name: '保存する' }));
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(gas.file('2026-12-21.jpg')).toBeUndefined();
  expect(readJson(gas, '2026-12-21.json').photoMeta).toBeNull();
});

async function exportPdf(page: Page, save: string) {
  await tap(page.getByRole('button', { name: 'PDFを作る' }));
  const link = page.getByRole('link', { name: 'PDFを保存する' });
  const anyway = page.getByRole('button', { name: 'このまま作る' });
  await expect(link.or(anyway)).toBeVisible({ timeout: 120_000 });
  if (await anyway.isVisible()) await anyway.click();
  await expect(link).toBeVisible({ timeout: 120_000 });
  const download = page.waitForEvent('download');
  await link.click();
  const file = await (await download).path();
  copyFileSync(file, save);
  return new Uint8Array(readFileSync(file));
}

test('1〜4枚の日: 書き出しのプレビューと PDF に全部の写真が並ぶ。ZIP のバックアップと復元も全部の写真', async ({ page }) => {
  const gas = new GasSandbox();
  await seedPhotos(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());

  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-10');
  await page.locator('#to').fill('2026-12-13');
  await page.locator('#from').dispatchEvent('change');
  await page.locator('#binding').selectOption('saddle');
  await tap(page.getByRole('button', { name: 'チェックとプレビュー' }));
  await expect(page.locator('.pv-spread')).toBeVisible({ timeout: 60_000 });
  // 4枚の日（4ページ目）
  await page.locator('#preview-day').selectOption({ label: '4ページ: 2026年12月13日（日）' });
  await expect(page.locator('.pv-page[aria-label="本文4ページ"] .photo-grid img')).toHaveCount(4);
  await page.screenshot({ path: `${SHOTS}/photos-export-preview.png`, fullPage: true });

  const pdf = await exportPdf(page, 'artifacts/browser-export-photos.pdf');
  const doc = await PDFDocument.load(pdf);
  const counts = doc.getPages().slice(1, 5).map((p) => (p.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict)?.keys() ?? []).length);
  expect(counts).toEqual([1, 2, 3, 4]);

  // バックアップ: 写真10枚
  await page.goto('./#/backup');
  await tap(page.getByRole('button', { name: 'ZIPに書き出す' }));
  const link = page.getByRole('link', { name: 'ZIPを保存する' });
  await expect(link).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/4日分（写真10枚）/)).toBeVisible();
  const dl = page.waitForEvent('download');
  await link.click();
  const zipPath = 'artifacts/backup-photos-test.zip';
  copyFileSync(await (await dl).path(), zipPath);
  const before = new Map(gas.files.filter((f) => !f.trashed && f.name.endsWith('.jpg') && !f.name.includes('thumb')).map((f) => [f.name, f.bytes]));
  expect(before.size).toBe(10);

  // ドライブを空にして戻す
  gas.files = [];
  await page.reload();
  await page.locator('#restore-file').setInputFiles(zipPath);
  await expect(page.getByText(/4日分（2026-12-10 〜 2026-12-13、写真10枚）/)).toBeVisible();
  await tap(page.getByRole('button', { name: 'ドライブに戻す' }));
  await expect(page.getByText('4日分を戻しました。')).toBeVisible({ timeout: 60_000 });
  for (const [name, bytes] of before) expect(Buffer.from(gas.file(name)!.bytes).equals(Buffer.from(bytes)), name).toBe(true);
  expect(readJson(gas, '2026-12-13.json').photos).toHaveLength(4);
  await page.goto('./#/calendar');
  await page.reload();
  await expect(page.locator('.cal-count')).toHaveText(['2', '3', '4']);
});
