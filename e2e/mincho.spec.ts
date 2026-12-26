import { test, expect, type Page } from '@playwright/test';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { GasSandbox } from '../tests/gasSandbox';
import { RelayClient } from '../src/relay';
import { sampleEntries } from '../scripts/sample-data';
import { setupMocks, pickFont, RELAY_URL } from './helpers';

const SHOTS = 'artifacts/screenshots';
mkdirSync(SHOTS, { recursive: true });

/** かもめ明朝の見本の文（かなは かもめ明朝、漢字・数字・英字は しっぽり明朝で補う） */
const KAMOME_TEXT = 'かもめ明朝で書く。2026年12月21日、雨のち晴れ。ABCも123も、しっぽり明朝で補う。';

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

const readJson = (gas: GasSandbox, name: string) => JSON.parse(new TextDecoder().decode(gas.file(name)!.bytes));

/** PDF に埋め込まれたフォント（FontDescriptor の FontName と、FontFile2 / FontFile3 のどちらか） */
async function embeddedFonts(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  const out: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type')) !== PDFName.of('FontDescriptor')) continue;
    const file = ['FontFile', 'FontFile2', 'FontFile3'].find((k) => obj.has(PDFName.of(k)));
    if (file) out.push(`${obj.get(PDFName.of('FontName'))?.toString().slice(1)} ${file}`);
  }
  return out;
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

async function openExport(page: Page) {
  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await page.locator('#binding').selectOption('saddle');
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

test('明朝体: フォントの一覧に特徴の1文。かもめ明朝は漢字と数字をしっぽり明朝で補い、プレビュー・保存後・一覧・PDF で描く', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  const fontRequests: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/fonts/extra/')) fontRequests.push(decodeURIComponent(r.url())); });

  await page.goto('./#/day/2026-12-21');
  await page.locator('#diary-text').fill(KAMOME_TEXT);
  // フォントの一覧: 名前（そのフォントの字）と、薄い灰色の特徴の1文
  await page.locator('#day-font').click();
  const sheet = page.locator('.font-sheet');
  await expect(sheet).toBeVisible();
  for (const [id, note] of [
    ['shippori', 'やわらかく古風な明朝'],
    ['bizudp', 'すっきり読みやすい明朝'],
    ['kamome', 'かなは手書き風、漢字と数字はしっぽり明朝'],
    ['hiragino', '端正で品のある、本や雑誌でおなじみの明朝'],
    ['flop', '線の端が丸い、素直でやさしい手書き風。漢字と句読点はZen丸ゴシック'],
    ['amayadori', '太い縦線と細い横線の、レトロでおしゃれなかな。かな以外はZen丸ゴシック'],
    ['zenmaru', 'やさしく上品な丸ゴシック'],
    ['hachimaru', '丸文字の手書き風。いちばんかわいい'],
    ['yusei', 'マジックで書いたような、手作り感のある字'],
    ['cinetime', '細い直線の、映画の字幕のようなレトロなかな。かな以外はKlee One'],
    ['sakura', '太く丸い線の、ポップで元気なかなと英字。カタカナ・漢字はもちポップ'],
  ]) await expect(sheet.locator(`[data-value="${id}"] .fp-note`)).toHaveText(note);
  await expect(sheet.locator('[data-value="kamome"] .fp-art')).toBeAttached();
  await expect(sheet.locator('[data-value="hiragino"] .fp-name')).toHaveCSS('font-family', /Hiragino Mincho ProN/);
  // 一覧を開いただけでは、フォントのファイルを読まない（名前は前もって作った輪郭）
  expect(fontRequests).toEqual([]);
  await sheet.locator('[data-value="kamome"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/mincho-picker-phone.png` });
  await sheet.locator('[data-value="kamome"]').click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('#day-font .fp-note')).toHaveText('かなは手書き風、漢字と数字はしっぽり明朝');

  // プレビュー: かもめ明朝の字（p）と、しっぽり明朝で補った字（s）の両方
  const preview = page.locator('.text-preview svg');
  // 字形の id は「t + 6字 + 種類（p: かもめ明朝、s: しっぽり明朝で補った字、n: Noto Sans JP）+ 番号」
  const kinds = async () => new Set([...(await preview.locator('defs').innerHTML().catch(() => '')).matchAll(/id="t[a-z0-9]{6}([psn])/g)].map((m) => m[1]));
  await expect.poll(async () => { const k = await kinds(); return k.has('p') && k.has('s'); }, { timeout: 60_000 }).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('KamomeMincho-Free.ttf'))).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('ShipporiMincho-Regular.ttf'))).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('BIZUDPMincho-Regular.ttf'))).toBe(false);
  await expect(page.locator('#diary-text')).toHaveCSS('font-family', /pd-noto/);
  await page.screenshot({ path: `${SHOTS}/mincho-kamome-day-phone.png`, fullPage: true });
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(readJson(gas, '2026-12-21.json').font).toBe('kamome');
  await page.screenshot({ path: `${SHOTS}/mincho-kamome-saved-phone.png`, fullPage: true });

  // 一覧のカード
  await page.goto('./#/calendar');
  const card = page.locator('.entry-list li').filter({ hasText: '2026年12月21日' });
  await expect(card.locator('.entry-text svg use').first()).toBeAttached({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/mincho-kamome-list-phone.png` });

  // 本: 本文は しっぽり明朝、表紙の文字は BIZ UDP明朝。どれも使った字だけ埋め込む（輪郭ではなくフォントのまま）
  await openExport(page);
  await page.locator('#covers').check();
  await pickFont(page, '#body-font', 'shippori');
  await pickFont(page, '#title-font', 'bizudp');
  await expect(page.locator('.font-sample[data-font="shippori"] svg use').first()).toBeAttached({ timeout: 60_000 });
  await page.screenshot({ path: `${SHOTS}/mincho-export-phone.png`, fullPage: true });
  const pdf = await exportPdf(page, 'artifacts/browser-export-mincho.pdf');
  const fonts = await embeddedFonts(pdf);
  expect(fonts.some((f) => /^[A-Z]{6}\+ShipporiMincho/.test(f) && f.endsWith('FontFile2'))).toBe(true);
  expect(fonts.some((f) => /^[A-Z]{6}\+BIZUDPMincho/.test(f) && f.endsWith('FontFile2'))).toBe(true);
  expect(fonts.some((f) => /Kamome/i.test(f) && f.endsWith('FontFile2'))).toBe(true);
  // 1つのフォントの埋め込みは小さい（使った字だけ）
  expect(pdf.length).toBeLessThan(20 * 1024 * 1024);
});

test('漢字のないフォント（クッキー B）の漢字は、見た目の近いもちポップで補う。Zen丸ゴシックなどの新しいフォントも選べる', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  const fontRequests: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/fonts/extra/')) fontRequests.push(decodeURIComponent(r.url())); });
  await page.goto('./#/day/2026-12-21');
  await page.locator('#diary-text').fill('きょうは雪の日。2026年12月21日。');
  await pickFont(page, '#day-font', 'cookieB');
  const preview = page.locator('.text-preview svg');
  const kinds = async () => new Set([...(await preview.locator('defs').innerHTML().catch(() => '')).matchAll(/id="t[a-z0-9]{6}([psn])/g)].map((m) => m[1]));
  await expect.poll(async () => { const k = await kinds(); return k.has('p') && k.has('s'); }, { timeout: 60_000 }).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('MochiyPopOne-Regular.ttf'))).toBe(true);
  for (const id of ['zenmaru', 'hachimaru', 'yusei']) {
    await pickFont(page, '#day-font', id);
    await expect(page.locator('#day-font')).toHaveAttribute('data-value', id);
  }
  await expect.poll(() => fontRequests.some((u) => u.endsWith('YuseiMagic-Regular.ttf'))).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('KleeOne-Regular.ttf'))).toBe(false);
  await page.screenshot({ path: `${SHOTS}/font-yusei-day-phone.png`, fullPage: true });
});

test('ヒラギノ明朝: 画面は CSS の文字。Local Font Access API がない時は、書き出す前にたずね、しっぽり明朝で代わりに書き出す', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  // Mac の Chrome 以外（API がない）
  await page.addInitScript(() => { delete (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts; });
  const dialogs: string[] = [];
  let answer = false;
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void (d.type() === 'confirm' && d.message().includes('ヒラギノ') ? (answer ? d.accept() : d.dismiss()) : d.accept());
  });

  await page.goto('./#/day/2026-12-21');
  await pickFont(page, '#day-font', 'hiragino');
  await page.locator('#diary-text').fill('ヒラギノ明朝で書く。2026年12月21日、雨。');
  const css = page.locator('.text-preview .css-text');
  await expect(css).toHaveText('ヒラギノ明朝で書く。2026年12月21日、雨。');
  await expect(css).toHaveCSS('font-family', /Hiragino Mincho ProN/);
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(readJson(gas, '2026-12-21.json').font).toBe('hiragino');
  await page.goto('./#/calendar');
  const card = page.locator('.entry-list li').filter({ hasText: '2026年12月21日' }).locator('.entry-text');
  await expect(card).toHaveClass(/excerpt-css/);
  await expect(card).toHaveCSS('font-family', /Hiragino Mincho ProN/);

  await openExport(page);
  await pickFont(page, '#body-font', 'hiragino');
  await expect(page.locator('.font-sample .css-text')).toHaveCSS('font-family', /Hiragino Mincho ProN/);
  // 「いいえ」なら書き出さない
  await page.getByRole('button', { name: 'PDFを作る' }).click();
  await expect(page.getByText(/書き出しをやめました/)).toBeVisible({ timeout: 60_000 });
  expect(dialogs).toContain('ヒラギノ明朝はMacのChromeでだけ書き出せます。しっぽり明朝で代わりに書き出しますか？');
  await expect(page.getByRole('link', { name: 'PDFを保存する' })).toHaveCount(0);
  // 「はい」なら しっぽり明朝で書き出す
  answer = true;
  const pdf = await exportPdf(page, 'artifacts/browser-export-hiragino-fallback.pdf');
  const fonts = await embeddedFonts(pdf);
  expect(fonts.some((f) => /ShipporiMincho/.test(f))).toBe(true);
  expect(fonts.some((f) => /HiraMin/.test(f))).toBe(false);
});

test('iPad（WebKit）の縦と横: フォントの一覧・入力・プレビュー・保存後の表示・一覧のカードが崩れない', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  const overflow = () => page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > vw + 1) out.push(`page ${document.documentElement.scrollWidth} > ${vw}`);
    for (const el of document.querySelectorAll<HTMLElement>('main *')) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > vw + 1) out.push(`${el.tagName}.${el.className} ${Math.round(r.right)} > ${vw}`);
    }
    return out.slice(0, 5);
  });
  for (const [name, size] of [['portrait', { width: 810, height: 1080 }], ['landscape', { width: 1080, height: 810 }]] as const) {
    await page.setViewportSize(size);
    await page.goto('./#/day/2026-12-21');
    await page.locator('#diary-text').fill(`${KAMOME_TEXT}\n2行目も書く。`);
    await pickFont(page, '#day-font', name === 'portrait' ? 'kamome' : 'bizudp');
    const preview = page.locator('.text-preview svg');
    await expect(preview.locator('use').first()).toBeAttached({ timeout: 60_000 });
    // プレビューの SVG は枠の幅に収まる（フォントを読み終えると描き直すので、落ち着くまで待つ）
    await expect.poll(async () => {
      const box = await page.locator('.text-preview').boundingBox();
      const svgBox = await preview.boundingBox();
      return !!box && !!svgBox && svgBox.width > 0 && svgBox.x + svgBox.width <= box.x + box.width + 1;
    }, { timeout: 30_000 }).toBe(true);
    expect(await overflow()).toEqual([]);
    // フォントの一覧（下から出る一覧。iPad では真ん中）
    await page.locator('#day-font').click();
    await expect(page.locator('.font-sheet')).toBeVisible();
    const sheet = (await page.locator('.font-sheet').boundingBox())!;
    expect(sheet.width).toBeLessThanOrEqual(size.width);
    expect(sheet.y + sheet.height).toBeLessThanOrEqual(size.height + 1);
    if (name === 'portrait') {
      await page.screenshot({ path: `${SHOTS}/mincho-picker-ipad.png` });
      // フォントの説明（見た目の特徴）を一覧の上から下まで
      await page.locator('.fp-list').evaluate((el) => { el.scrollTop = 0; });
      await page.screenshot({ path: `${SHOTS}/font-notes-ipad-top.png` });
      await page.locator('.fp-list').evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await page.screenshot({ path: `${SHOTS}/font-notes-ipad-bottom.png` });
    }
    await page.locator('.fp-close').click();
    await page.screenshot({ path: `${SHOTS}/mincho-ipad-${name}-day.png`, fullPage: true });
    await page.getByRole('button', { name: '保存する' }).click();
    await expect(page.getByText(/保存しました/)).toBeVisible();
    await expect(preview.locator('use').first()).toBeAttached();
    expect(await overflow()).toEqual([]);
    await page.goto('./#/calendar');
    const card = page.locator('.entry-list li').filter({ hasText: '2026年12月21日' });
    await expect(card.locator('.entry-text svg use').first()).toBeAttached({ timeout: 30_000 });
    expect(await overflow()).toEqual([]);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/mincho-ipad-${name}-list.png` });
  }
  // 表紙の文字のフォントの一覧（iPad の縦）
  await page.setViewportSize({ width: 810, height: 1080 });
  await page.goto('./#/export');
  await page.locator('#title-font').click();
  await expect(page.locator('.font-sheet [data-value="kohaku"] .fp-note')).toHaveText('筆で書いたような強弱のある、レトロなかな。漢字と数字は油性マジック');
  await page.locator('.fp-list').evaluate((el) => { el.scrollTop = 0; });
  await page.screenshot({ path: `${SHOTS}/font-notes-ipad-title.png` });
});
