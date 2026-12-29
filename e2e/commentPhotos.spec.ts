import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { GasSandbox } from '../tests/gasSandbox';
import { RelayClient } from '../src/relay';
import { parseCommentPhotoDate } from '../src/comments';
import { makePhoto, sampleEntries } from '../scripts/sample-data';
import * as cli from '../scripts/put-comment.mjs';
import { setupMocks, RELAY_URL } from './helpers';

const SHOTS = 'artifacts/screenshots';
mkdirSync(SHOTS, { recursive: true });

const MAMA = 'りょうちゃん、雪だるまの写真を送るね⛄\nおばあちゃんちの庭で作ったよ。';
const DAY = '2026-12-12';
/** コメントの写真（ダミー）。PDF に入っていないことを、この大きさで確かめる */
const C1 = { w: 777, h: 555 };
const C2 = { w: 444, h: 666 };

async function seed(gas: GasSandbox) {
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  for (const e of sampleEntries(7)) {
    await relay.saveDay({
      date: e.date,
      text: e.text,
      newPhoto: e.photo ? { blob: new Blob([e.photo.jpeg as BlobPart], { type: 'image/jpeg' }), width: e.photo.width, height: e.photo.height } : null,
    });
  }
  // ボットと同じスクリプトで、文面と写真2枚を入れる
  const files: Record<string, Uint8Array> = { 'a.jpg': makePhoto(C1.w, C1.h, 3), 'b.jpg': makePhoto(C2.w, C2.h, 8) };
  await cli.main(['--date', DAY, '--text', MAMA, '--image', 'a.jpg', '--image', 'b.jpg'], {
    env: { PHOTO_DIARY_RELAY_URL: RELAY_URL, PHOTO_DIARY_RELAY_TOKEN: gas.token }, fetchImpl: gas.fetch, log: () => {}, readBytes: (p) => files[p],
  });
  return relay;
}

const commentPhotoGets = (gas: GasSandbox) => gas.calls.filter((c) => c.action === 'get' && c.date && parseCommentPhotoDate(c.date)).length;

const overflow = (page: Page) => page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const out: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('main *')) {
    const r = el.getBoundingClientRect();
    if (r.width && r.right > vw + 1) out.push(`${el.tagName}.${el.className} ${Math.round(r.right)} > ${vw}`);
  }
  return out.slice(0, 5);
});

/** PDF の中の画像（XObject）の大きさ */
async function pdfImages(bytes: Uint8Array): Promise<[number, number][]> {
  const doc = await PDFDocument.load(bytes);
  const out: [number, number][] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (obj.dict.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    const n = (k: string) => (obj.dict.get(PDFName.of(k)) as PDFNumber).asNumber();
    out.push([n('Width'), n('Height')]);
  }
  return out;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

test('コメントの写真: 折りたたみを開いた時に初めて読み、文面の下に並ぶ。押すと大きく見られる。PDF には入らない', async ({ page }) => {
  const gas = new GasSandbox();
  const relay = await seed(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());

  await page.goto(`./#/day/${DAY}`);
  const details = page.locator('details.mama-comment');
  await expect(details.locator('summary')).toHaveText('ママからのコメント（写真2枚）');
  await expect(page.locator('#diary-text')).toBeVisible();
  await expect(page.locator('.text-preview svg use').first()).toBeAttached({ timeout: 60_000 });
  // 閉じている間は、写真を読まない
  expect(commentPhotoGets(gas)).toBe(0);
  await expect(details.locator('img')).toHaveCount(0);
  await details.locator('summary').click();
  await expect(page.locator('.mama-comment-text')).toHaveText(MAMA);
  const imgs = details.locator('.mama-comment-photos img');
  await expect(imgs).toHaveCount(2);
  await expect.poll(() => imgs.evaluateAll((els) => els.map((e) => (e as HTMLImageElement).naturalWidth))).toEqual([C1.w, C2.w]);
  expect(commentPhotoGets(gas)).toBe(2);
  // 写真は文面の下
  expect(await details.evaluate((d) => {
    const t = d.querySelector('.mama-comment-text')!.getBoundingClientRect();
    const i = d.querySelector('.mama-comment-photos img')!.getBoundingClientRect();
    return i.top >= t.bottom - 1;
  })).toBe(true);
  // 押すと大きく見る。押すと閉じる
  await imgs.nth(1).click();
  const lb = page.locator('dialog.lightbox');
  await expect(lb).toBeVisible();
  await expect(lb.locator('img')).toHaveAttribute('alt', 'ママからの写真 2枚目');
  const small = (await imgs.nth(1).boundingBox())!.height;
  await expect.poll(async () => (await lb.locator('img').boundingBox())?.height ?? 0).toBeGreaterThan(small * 1.5);
  await lb.click();
  await expect(lb).toHaveCount(0);
  // 閉じて開き直しても、読み直さない
  await details.locator('summary').click();
  await details.locator('summary').click();
  await expect(imgs).toHaveCount(2);
  expect(commentPhotoGets(gas)).toBe(2);
  // 印刷の見た目にも出さない
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.mama-comment-slot')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });

  // 一覧: コメントの写真の置き場は日記に出ない
  await page.goto('./#/calendar');
  await expect(page.locator('.entry-list li')).toHaveCount(7);
  await expect(page.locator('.entry-comment-mark')).toHaveCount(1);

  // PDF（表紙・裏表紙つき）: コメントの写真は入らない。写真を読みにも行かない
  const before = commentPhotoGets(gas);
  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await page.getByRole('button', { name: 'PDFを作る' }).click();
  const link = page.getByRole('link', { name: 'PDFを保存する' });
  const anyway = page.getByRole('button', { name: 'このまま作る' });
  await expect(link.or(anyway)).toBeVisible({ timeout: 90_000 });
  if (await anyway.isVisible()) await anyway.click();
  await expect(link).toBeVisible({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await link.click();
  const file = await (await download).path();
  copyFileSync(file, 'artifacts/browser-export-comment-photos.pdf');
  expect(commentPhotoGets(gas)).toBe(before);
  const images = await pdfImages(new Uint8Array(readFileSync(file)));
  for (const [w, h] of images) {
    expect([w, h], 'コメントの写真が PDF に入っている').not.toEqual([C1.w, C1.h]);
    expect([w, h]).not.toEqual([C2.w, C2.h]);
  }
  // 大きな画像は、日記の写真と表紙・裏表紙の絵だけ
  const days = await relay.listDays();
  const diaryPhotos = [...days.values()].reduce((n, d) => n + (d.photoCount ?? 0), 0);
  const large = images.filter(([w, h]) => Math.max(w, h) >= 300);
  expect(large.length).toBeLessThanOrEqual(diaryPhotos + 2);
  expect(large.length).toBeGreaterThanOrEqual(diaryPhotos);
});

test('コメントの写真: 設定の画面から手で付けて外せる。文面だけ直しても写真は残る。ZIP のバックアップに入り、復元で戻る', async ({ page }) => {
  const gas = new GasSandbox();
  const relay = await seed(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  mkdirSync('artifacts/tmp', { recursive: true });
  const big = 'artifacts/tmp/comment-photo-big.jpg';
  writeFileSync(big, makePhoto(2400, 1800, 5));

  await page.goto('./#/settings');
  await page.locator('details.comment-admin summary').click();
  await page.locator('#comment-date').fill('2026-12-14');
  await page.locator('#comment-date').dispatchEvent('change');
  await page.locator('#comment-text').fill('手で入れたコメント');
  await page.locator('#comment-photos').setInputFiles([big]);
  await page.getByRole('button', { name: 'コメントを保存' }).click();
  await expect(page.getByText('2026年12月14日（月）のコメントを保存しました。')).toBeVisible();
  await expect(page.getByText('いまの写真: 1枚')).toBeVisible();
  let c = (await relay.getComments()).get('2026-12-14')!;
  // 画面で見るだけなので、長辺 1600 に縮める
  expect(c.photos).toEqual([{ slot: 1, width: 1600, height: 1200 }]);
  // 文面だけ直す: 写真は残る
  await page.locator('#comment-text').fill('直したコメント');
  await page.getByRole('button', { name: 'コメントを保存' }).click();
  await expect(page.getByText('2026年12月14日（月）のコメントを保存しました。')).toBeVisible();
  c = (await relay.getComments()).get('2026-12-14')!;
  expect(c.text).toBe('直したコメント');
  expect(c.photos).toHaveLength(1);
  // ボットの日（写真2枚）も変わっていない
  expect((await relay.getComments()).get(DAY)!.photos).toHaveLength(2);

  // バックアップ
  await page.goto('./#/backup');
  await page.getByRole('button', { name: 'ZIPに書き出す' }).click();
  const link = page.getByRole('link', { name: 'ZIPを保存する' });
  await expect(link).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/ママからのコメント2日分（写真3枚）/)).toBeVisible();
  const dl = page.waitForEvent('download');
  await link.click();
  const zipPath = 'artifacts/backup-comment-photos-test.zip';
  copyFileSync(await (await dl).path(), zipPath);

  // ドライブが空になったつもりで戻す
  gas.files = [];
  await page.reload();
  await page.locator('#restore-file').setInputFiles(zipPath);
  await expect(page.getByText(/ママからのコメント2日分。/)).toBeVisible();
  await page.getByRole('button', { name: 'ドライブに戻す' }).click();
  await expect(page.getByText('7日分を戻しました。ママからのコメント2日分も戻しました。')).toBeVisible({ timeout: 60_000 });
  const back = await relay.getComments();
  expect(back.get(DAY)).toMatchObject({ text: MAMA, photos: [{ width: C1.w, height: C1.h }, { width: C2.w, height: C2.h }] });
  expect(back.get('2026-12-14')).toMatchObject({ text: '直したコメント', photos: [{ width: 1600, height: 1200 }] });
  const p = (await relay.getCommentPhoto(DAY, back.get(DAY)!.photos![1].slot))!;
  expect(p.length).toBeGreaterThan(1000);
  // 戻した写真も、記録の画面で開ける
  await page.goto(`./#/day/${DAY}`);
  await page.locator('details.mama-comment summary').click();
  await expect(page.locator('.mama-comment-photos img')).toHaveCount(2);
  await page.goto('./#/calendar');
  await expect(page.locator('.entry-list li')).toHaveCount(7);

  // 設定の画面から写真を外す（文面は残る）→ コメントを消す（写真もゴミ箱へ）
  await page.goto('./#/settings');
  await page.locator('details.comment-admin summary').click();
  await page.locator('#comment-date').fill(DAY);
  await page.locator('#comment-date').dispatchEvent('change');
  await expect(page.getByText('いまの写真: 2枚')).toBeVisible();
  await page.locator('#comment-photos-remove').check();
  await page.getByRole('button', { name: 'コメントを保存' }).click();
  await expect(page.getByText('2026年12月12日（土）のコメントを保存しました。')).toBeVisible();
  c = (await relay.getComments()).get(DAY)!;
  expect(c.text).toBe(MAMA);
  expect(c.photos).toBeUndefined();
  await page.locator('#comment-date').fill('2026-12-14');
  await page.locator('#comment-date').dispatchEvent('change');
  await page.getByRole('button', { name: 'この日のコメントを消す' }).click();
  await expect(page.getByText('2026年12月14日（月）のコメントを消しました。')).toBeVisible();
  expect((await relay.getComments()).has('2026-12-14')).toBe(false);
  expect(gas.files.filter((f) => !f.trashed && f.name.endsWith('.jpg') && parseCommentPhotoDate(f.name.slice(0, 10)))).toEqual([]);
});

test('コメントの写真: iPad（WebKit）の縦と横で、文字と写真2枚の折りたたみが崩れない', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  for (const [name, size] of [['portrait', { width: 810, height: 1080 }], ['landscape', { width: 1080, height: 810 }]] as const) {
    await page.setViewportSize(size);
    await page.goto(`./#/day/${DAY}`);
    const details = page.locator('details.mama-comment');
    await expect(details).toBeVisible();
    await expect(page.locator('.text-preview svg use').first()).toBeAttached({ timeout: 60_000 });
    await details.scrollIntoViewIfNeeded();
    const box = (await details.locator('summary').boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('.mama-comment-text')).toBeVisible();
    const imgs = details.locator('.mama-comment-photos img');
    await expect(imgs).toHaveCount(2);
    await expect.poll(() => imgs.evaluateAll((els) => els.every((e) => (e as HTMLImageElement).complete && (e as HTMLImageElement).naturalWidth > 0))).toBe(true);
    expect(await overflow(page)).toEqual([]);
    // 2枚は横に並ぶ
    const [a, b] = [(await imgs.nth(0).boundingBox())!, (await imgs.nth(1).boundingBox())!];
    expect(Math.abs(a.y - b.y)).toBeLessThan(2);
    expect(b.x).toBeGreaterThan(a.x + a.width);
    await page.evaluate(() => document.querySelector('details.mama-comment')!.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: `artifacts/comment-photos-ipad-${name}-open.png` });
    // タップで大きく見る
    const t = (await imgs.nth(0).boundingBox())!;
    await page.touchscreen.tap(t.x + t.width / 2, t.y + t.height / 2);
    await expect(page.locator('dialog.lightbox img')).toBeVisible();
    if (name === 'portrait') await page.screenshot({ path: `artifacts/comment-photos-ipad-${name}-lightbox.png` });
    await page.touchscreen.tap(20, size.height - 20);
    await expect(page.locator('dialog.lightbox')).toHaveCount(0);
  }
});
