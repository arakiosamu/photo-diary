import { test, expect, type Page } from '@playwright/test';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { GasSandbox } from '../tests/gasSandbox';
import { RelayClient } from '../src/relay';
import { sampleEntries } from '../scripts/sample-data';
import { setupMocks, pickFont, RELAY_URL } from './helpers';

const SHOTS = 'artifacts/screenshots';
mkdirSync(SHOTS, { recursive: true });
mkdirSync('artifacts/emoji', { recursive: true });

/** 絵にできる絵文字7種類（ZWJ の組・肌の色・国旗・キーキャップ・FE0F つき）と、絵のない並び（🐈‍🍊） */
const EMOJI_TEXT = 'みかん🍊をたべた😀 おいしかった👍🏽\nかぞく👨‍👩‍👧で旗🇯🇵をふった。1️⃣ばん❤️';
const EMOJI_FILES = ['1f34a', '1f600', '1f44d_1f3fd', '1f468_200d_1f469_200d_1f467', '1f1ef_1f1f5', '0031_20e3', '2764'];

async function seed(gas: GasSandbox) {
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  for (const e of sampleEntries()) {
    await relay.saveDay({
      date: e.date,
      text: e.text,
      newPhoto: e.photo ? { blob: new Blob([e.photo.jpeg as BlobPart], { type: 'image/jpeg' }), width: e.photo.width, height: e.photo.height } : null,
    });
  }
}

/** 絵文字の絵の読み込み（public/emoji/） */
function watchEmoji(page: Page) {
  const urls: string[] = [];
  page.on('response', (r) => { if (r.url().includes('/emoji/') && r.ok()) urls.push(r.url().replace(/.*\/emoji\//, '')); });
  return urls;
}

async function exportPdf(page: Page, save: string) {
  await page.getByRole('button', { name: 'PDFを作る' }).click();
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

/** PDF の中の絵文字の絵（/PhotoDiaryEmoji の印のある画像）の数 */
async function emojiImageCount(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  return doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('PhotoDiaryEmoji')) !== undefined).length;
}

/**
 * フォントを選ぶ（iPad の WebKit では、手元の macOS でボタンの押下が <html> に取られることがあるので、押す出来事を直接送る）
 */
async function chooseFont(page: Page, selector: string, value: string) {
  await page.locator(selector).dispatchEvent('click');
  await page.locator(`.font-sheet [role="option"][data-value="${value}"]`).dispatchEvent('click');
  await expect(page.locator('.font-sheet')).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

test('絵文字: 入力欄は OS の字のまま、プレビュー・保存後・一覧・PDF は印刷と同じ絵。絵は使った分だけ読む', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  const dialogs: string[] = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); void d.accept(); });
  const emoji = watchEmoji(page);

  // 絵文字のない日を開いても、絵は読まない
  await page.goto('./#/day/2026-12-12');
  await expect(page.locator('.text-preview svg use').first()).toBeAttached({ timeout: 60_000 });
  expect(emoji).toEqual([]);

  await page.goto('./#/day/2026-12-21');
  await page.locator('#diary-text').fill(EMOJI_TEXT);
  // 入力欄はふつうの文字（絵にしない）
  await expect(page.locator('#diary-text')).toHaveValue(EMOJI_TEXT);
  // 絵にできる絵文字は「印刷できない字」で知らせない
  await expect(page.locator('#text-warn')).not.toContainText('印刷できない字');
  const preview = page.locator('.text-preview svg');
  await expect(preview.locator('image')).toHaveCount(EMOJI_FILES.length, { timeout: 60_000 });
  const hrefs = await preview.locator('image').evaluateAll((els) => els.map((e) => e.getAttribute('href')));
  expect(hrefs).toEqual(EMOJI_FILES.map((k) => `./emoji/${k}.png`));
  await expect.poll(() => [...new Set(emoji)].sort()).toEqual(EMOJI_FILES.map((k) => `${k}.png`).sort());

  // 絵のない並びだけ、今までどおり知らせる
  await page.locator('#diary-text').fill(`${EMOJI_TEXT}🐈‍🍊`);
  await expect(page.locator('#text-warn')).toContainText('印刷できない字があります: 🐈‍🍊');
  await page.locator('#diary-text').fill(EMOJI_TEXT);
  await expect(page.locator('#text-warn')).not.toContainText('印刷できない字');

  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(dialogs.some((m) => m.includes('印刷できません'))).toBe(false);
  // 保存した文章は、絵文字のまま
  expect(JSON.parse(new TextDecoder().decode(gas.file('2026-12-21.json')!.bytes)).text).toBe(EMOJI_TEXT);
  await expect(preview.locator('image')).toHaveCount(EMOJI_FILES.length);
  await page.screenshot({ path: `${SHOTS}/emoji-saved-phone.png`, fullPage: true });

  // 一覧のカード
  await page.goto('./#/calendar');
  const card = page.locator('.entry-list li').filter({ hasText: '2026年12月21日' });
  await expect(card.locator('.entry-text svg image').first()).toBeAttached({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/emoji-list-phone.png` });

  // 本: 書き出し前のチェックでも知らせず、PDF には絵が入る（同じ絵は1回）
  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await page.locator('#binding').selectOption('saddle');
  await pickFont(page, '#body-font', 'aiko');
  const pdf = await exportPdf(page, 'artifacts/browser-export-emoji.pdf');
  await expect(page.locator('.check-list')).not.toContainText('🍊');
  expect(await emojiImageCount(pdf)).toBe(EMOJI_FILES.length);
  // 本文ページのプレビューも同じ絵（12月21日は本文8ページ）
  await page.locator('#preview-day').selectOption({ label: '8ページ: 2026年12月21日（月）' });
  await expect(page.locator('.pv-text svg image')).toHaveCount(EMOJI_FILES.length);
  await page.locator('.pv-spread').screenshot({ path: 'artifacts/emoji/export-preview-phone.png' });
});

test('iPad（WebKit）: プレビューと保存後の表示の絵文字が、印刷と同じ絵で、字の並びに収まる', async ({ page }) => {
  test.setTimeout(240_000);
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  const emoji = watchEmoji(page);
  await page.setViewportSize({ width: 810, height: 1080 });
  for (const font of ['default', 'shippori', 'aiko', 'amayadori']) {
    await page.goto('./#/day/2026-12-21');
    await page.locator('#diary-text').fill(EMOJI_TEXT);
    if (font !== 'default') await chooseFont(page, '#day-font', font);
    const preview = page.locator('.text-preview svg');
    await expect(preview.locator('image')).toHaveCount(EMOJI_FILES.length, { timeout: 60_000 });
    // 絵はすべて読めて（WebKit で描ける）、全角1字の正方形
    await expect.poll(() => [...new Set(emoji)].length, { timeout: 30_000 }).toBe(EMOJI_FILES.length);
    const boxes = await preview.locator('image').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }));
    for (const [w, h] of boxes) {
      expect(w).toBeGreaterThan(8);
      expect(Math.abs(w - h)).toBeLessThan(0.5);
    }
    const area = (await page.locator('.text-preview').boundingBox())!;
    for (const b of await preview.locator('image').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right))) expect(b).toBeLessThanOrEqual(area.x + area.width + 1);
    await page.locator('.text-preview').scrollIntoViewIfNeeded();
    await page.locator('.text-preview').screenshot({ path: `artifacts/emoji/preview-ipad-${font}.png` });
  }
  await page.screenshot({ path: `${SHOTS}/emoji-preview-ipad.png`, fullPage: true });
  await page.getByRole('button', { name: '保存する' }).dispatchEvent('click');
  await expect(page.getByText(/保存しました/)).toBeVisible();
  await expect(page.locator('.text-preview svg image')).toHaveCount(EMOJI_FILES.length);
  await page.locator('.text-preview').screenshot({ path: 'artifacts/emoji/saved-ipad.png' });
  // 同じ絵は1回だけ読む（ブラウザのキャッシュ）
  expect(emoji.length).toBeLessThanOrEqual(EMOJI_FILES.length * 4);
});
