import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { GasSandbox } from '../tests/gasSandbox';
import { RelayClient } from '../src/relay';
import { sampleEntries } from '../scripts/sample-data';
import * as cli from '../scripts/put-comment.mjs';
import { setupMocks, RELAY_URL } from './helpers';

const SHOTS = 'artifacts/screenshots';
mkdirSync(SHOTS, { recursive: true });

/** ママからのコメント（PDF に出ていないことを確かめるため、日記の見本にない字「麒麟」を入れる） */
const MAMA = 'りょうちゃん、今日の雪だるま上手だね❤️\n麒麟みたいに首が長い！\n\nまた見せてね。';
const DAY = '2026-12-12';

async function seed(gas: GasSandbox) {
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  for (const e of sampleEntries(7)) {
    await relay.saveDay({
      date: e.date,
      text: e.text,
      newPhoto: e.photo ? { blob: new Blob([e.photo.jpeg as BlobPart], { type: 'image/jpeg' }), width: e.photo.width, height: e.photo.height } : null,
    });
  }
  // ボットと同じスクリプトで、中継（gas/Code.gs）にコメントを入れる
  await cli.main(['--date', DAY, '--text', MAMA], { env: { PHOTO_DIARY_RELAY_URL: RELAY_URL, PHOTO_DIARY_RELAY_TOKEN: gas.token }, fetchImpl: gas.fetch, log: () => {} });
}

const overflow = (page: Page) => page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const out: string[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('main *')) {
    const r = el.getBoundingClientRect();
    if (r.width && r.right > vw + 1) out.push(`${el.tagName}.${el.className} ${Math.round(r.right)} > ${vw}`);
  }
  return out.slice(0, 5);
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

test('ママからのコメント: ある日だけ閉じた折りたたみで出し、開くと改行も絵文字もそのまま。一覧のカードには印だけ。PDF には出ない', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());

  await page.goto(`./#/day/${DAY}`);
  const details = page.locator('details.mama-comment');
  await expect(details).toHaveCount(1);
  await expect(details.locator('summary')).toHaveText('ママからのコメント');
  await expect(details).not.toHaveAttribute('open');
  await expect(page.locator('.mama-comment-text')).toBeHidden();
  await details.locator('summary').click();
  await expect(page.locator('.mama-comment-text')).toBeVisible();
  expect(await page.locator('.mama-comment-text').evaluate((el) => (el as HTMLElement).innerText)).toBe(MAMA);
  await expect(page.locator('.mama-comment-text')).toHaveCSS('white-space', 'pre-wrap');
  // 印刷の見た目にも出さない
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.mama-comment-slot')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });

  // コメントのない日は出さない
  await page.goto('./#/day/2026-12-13');
  await expect(page.locator('#diary-text')).toBeVisible();
  await expect(page.locator('details.mama-comment')).toHaveCount(0);

  // 一覧のカード: コメントのある日だけ小さな印。文面は出さない
  await page.goto('./#/calendar');
  await expect(page.locator('.entry-list li')).toHaveCount(7);
  await expect(page.locator('.entry-comment-mark')).toHaveCount(1);
  await expect(page.locator('.entry-list li').filter({ has: page.locator('.entry-comment-mark') })).toContainText('2026年12月12日');
  await expect(page.locator('.entry-list')).not.toContainText('麒麟');

  // PDF を作る（表紙・裏表紙つき）。コメントの字は入らない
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
  await expect(page.locator('main')).not.toContainText('麒麟');
  const download = page.waitForEvent('download');
  await link.click();
  const file = await (await download).path();
  copyFileSync(file, 'artifacts/browser-export-comment.pdf');
  const pdf = readFileSync(file).toString('latin1');
  expect(pdf).not.toContain('りょうちゃん');
  let text = '';
  try {
    text = execFileSync('pdftotext', ['-enc', 'UTF-8', file, '-'], { encoding: 'utf8' });
  } catch (e) {
    // CI には poppler-utils の pdftotext がある。手元になければ、上のバイト列の確かめだけにする
    if (process.env.CI) throw e;
  }
  if (text) {
    // 日記の文章は取り出せる（確かめ方が効いている）が、コメントの字はない
    expect(text.replace(/\s/g, '')).toContain('2026年12月12日');
    for (const ch of ['麒', '麟', 'ょ', '❤']) expect(text, ch).not.toContain(ch);
  }
});

test('ママからのコメント: 設定の画面の折りたたみから手で入れて消せる。ZIP のバックアップに入り、復元で戻る', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());

  await page.goto('./#/calendar');
  await page.getByRole('link', { name: '中継の設定' }).click();
  const admin = page.locator('details.comment-admin');
  await expect(admin).not.toHaveAttribute('open');
  await admin.locator('summary').click();
  await page.locator('#comment-date').fill('2026-12-14');
  await page.locator('#comment-text').fill('手で入れたコメント🍙\n2行目');
  await page.getByRole('button', { name: 'コメントを保存' }).click();
  await expect(page.getByText('2026年12月14日（月）のコメントを保存しました。')).toBeVisible();
  // ボットのコメントは残っている
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  expect([...(await relay.getComments()).keys()]).toEqual([DAY, '2026-12-14']);
  await page.locator('#comment-date').fill(DAY);
  await page.locator('#comment-date').dispatchEvent('change');
  await expect(page.locator('#comment-text')).toHaveValue(MAMA);

  await page.goto('./#/day/2026-12-14');
  await page.locator('details.mama-comment summary').click();
  expect(await page.locator('.mama-comment-text').evaluate((el) => (el as HTMLElement).innerText)).toBe('手で入れたコメント🍙\n2行目');

  // バックアップ
  await page.goto('./#/backup');
  await page.getByRole('button', { name: 'ZIPに書き出す' }).click();
  const link = page.getByRole('link', { name: 'ZIPを保存する' });
  await expect(link).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/7日分（写真\d+枚、ママからのコメント2日分）/)).toBeVisible();
  const dl = page.waitForEvent('download');
  await link.click();
  const zipPath = 'artifacts/backup-comment-test.zip';
  copyFileSync(await (await dl).path(), zipPath);

  // ドライブが空になったつもりで戻す
  gas.files = [];
  await page.reload();
  await page.locator('#restore-file').setInputFiles(zipPath);
  await expect(page.getByText(/ママからのコメント2日分。/)).toBeVisible();
  await page.getByRole('button', { name: 'ドライブに戻す' }).click();
  await expect(page.getByText('7日分を戻しました。ママからのコメント2日分も戻しました。')).toBeVisible({ timeout: 60_000 });
  const back = await relay.getComments();
  expect(back.get(DAY)!.text).toBe(MAMA);
  expect(back.get('2026-12-14')!.text).toBe('手で入れたコメント🍙\n2行目');
  // コメントの置き場は日記の一覧に出ない
  await page.goto('./#/calendar');
  await page.reload();
  await expect(page.locator('.entry-list li')).toHaveCount(7);

  // 設定の画面から消す
  await page.goto('./#/settings');
  await page.locator('details.comment-admin summary').click();
  await page.locator('#comment-date').fill('2026-12-14');
  await page.locator('#comment-date').dispatchEvent('change');
  await page.getByRole('button', { name: 'この日のコメントを消す' }).click();
  await expect(page.getByText('2026年12月14日（月）のコメントを消しました。')).toBeVisible();
  expect([...(await relay.getComments()).keys()]).toEqual([DAY]);
});

test('ママからのコメント: iPad（WebKit）の縦と横で、閉じた・開いた折りたたみが崩れない', async ({ page }) => {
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
    expect(await overflow(page)).toEqual([]);
    // 記録の画面の下の方（保存のボタンと折りたたみ）が見えるところで撮る
    await page.locator('.text-preview').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/mama-comment-ipad-${name}-closed.png` });
    // iPad はタッチで押す（Playwright の click は、iPad の WebKit では <details> の <summary> に届かないと判断する。
    // summary が一番上にあること（elementFromPoint）を確かめてから、その位置をタップする）
    const box = (await details.locator('summary').boundingBox())!;
    expect(await details.locator('summary').evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el; })).toBe(true);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('.mama-comment-text')).toBeVisible();
    expect(await page.locator('.mama-comment-text').evaluate((el) => (el as HTMLElement).innerText)).toBe(MAMA);
    expect(await overflow(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/mama-comment-ipad-${name}-open.png` });
  }
});
