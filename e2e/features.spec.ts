import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, copyFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { GasSandbox } from '../tests/gasSandbox';
import { RelayClient } from '../src/relay';
import { readJpegDateTaken, readJpegOrientation, readJpegSize } from '../src/exif';
import { sampleEntries } from '../scripts/sample-data';
import type { PrintEntry } from '../src/types';
import { setupMocks, jpegWithMeta, hasExif, decodeJpeg, RELAY_URL, pickFont } from './helpers';

const SHOTS = 'artifacts/screenshots';
mkdirSync(SHOTS, { recursive: true });

async function seed(gas: GasSandbox, entries: PrintEntry[]) {
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  for (const e of entries) {
    await relay.saveDay({
      date: e.date,
      text: e.text,
      font: e.font ?? null,
      newPhoto: e.photo ? { blob: new Blob([e.photo.jpeg as BlobPart], { type: 'image/jpeg' }), width: e.photo.width, height: e.photo.height } : null,
    });
  }
}
const readJson = (gas: GasSandbox, name: string) => JSON.parse(new TextDecoder().decode(gas.file(name)!.bytes));
const acceptDialogs = (page: Page) => {
  const seen: string[] = [];
  page.on('dialog', (d) => { seen.push(d.message()); void d.accept(); });
  return seen;
};

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

test('縦長・横長・正方形の写真: 長辺2400pxの JPEG にし、向きを直し、位置情報などの EXIF を消して保存する', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  acceptDialogs(page);
  const cases = [
    { date: '2026-12-01', w: 3000, h: 2000, o: 1, want: [2400, 1600] }, // 横長
    { date: '2026-12-02', w: 2000, h: 3000, o: 1, want: [1600, 2400] }, // 縦長
    { date: '2026-12-03', w: 2600, h: 2600, o: 1, want: [2400, 2400] }, // 正方形
    { date: '2026-12-04', w: 4000, h: 3000, o: 6, want: [1800, 2400] }, // 横長の画素で「90度回す」向き → 縦長
    { date: '2026-12-05', w: 1200, h: 900, o: 1, want: [1200, 900] }, // 小さい写真は拡大しない
  ];
  for (const c of cases) {
    await page.goto(`./#/day/${c.date}`);
    await expect(page.locator('#diary-text')).toBeVisible();
    // 撮影日（12月1〜5日と同じ日）と位置情報を入れた写真
    const day = c.date.replaceAll('-', ':');
    await page.locator('#pick-gallery').setInputFiles({ name: `IMG_${c.date}.jpg`, mimeType: 'image/jpeg', buffer: jpegWithMeta(c.w, c.h, { orientation: c.o, date: `${day} 08:00:00`, gps: true }) });
    await expect(page.locator('.photo-box img')).toBeVisible();
    // 撮影日がこの日と同じなら、候補は出さない
    await expect(page.locator('.suggest')).toBeEmpty();
    if (c.w === 1200) await expect(page.locator('.photo-box + .warn')).toContainText('300dpi');
    await page.locator('#diary-text').fill(`${c.w}x${c.h}`);
    await page.getByRole('button', { name: '保存する' }).click();
    await expect(page.getByText(/保存しました/)).toBeVisible();
    const bytes = gas.file(`${c.date}.jpg`)!.bytes;
    expect(readJpegSize(bytes), c.date).toEqual({ width: c.want[0], height: c.want[1] });
    expect(hasExif(bytes), `${c.date} に EXIF が残っている`).toBe(false);
    expect(readJpegOrientation(bytes)).toBe(1);
    expect(readJpegDateTaken(bytes)).toBeNull();
    // カレンダー用の小さな写真も一緒に置く
    expect(readJpegSize(gas.file(`${c.date}.thumb.jpg`)!.bytes)!.width).toBeLessThanOrEqual(200);
  }
  // 向きの確認: 4000x3000 の左上（赤）は、時計回りに90度回すと右上に来る
  const img = decodeJpeg(gas.file('2026-12-04.jpg')!.bytes);
  const px = (x: number, y: number) => img.data[(y * img.width + x) * 4];
  expect(px(img.width - 50, 50)).toBeGreaterThan(180);
  expect(px(50, 50)).toBeLessThan(100);

  // 開き直しても残っている（カレンダーにサムネイル、日を開くと写真と文章）
  await page.goto('./#/calendar');
  await page.reload();
  await expect(page.locator('.cal-day.has-thumb img')).toHaveCount(5);
  await page.screenshot({ path: `${SHOTS}/10-calendar-thumbs.png`, fullPage: true });
  await page.getByRole('link', { name: /2026年12月3日（木）（記録あり）/ }).click();
  await expect(page.locator('#diary-text')).toHaveValue('2600x2600');
  await expect(page.locator('.photo-box img')).toBeVisible();
});

test('撮影日を日付の候補に出し、その日の記録に写真を移せる', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  acceptDialogs(page);
  await page.goto('./');
  await expect(page.getByRole('heading', { name: '2026年12月23日（水）' })).toBeVisible();
  await page.locator('#diary-text').fill('公園で撮った写真。');
  await page.locator('#pick-gallery').setInputFiles({ name: 'IMG_20.jpg', mimeType: 'image/jpeg', buffer: jpegWithMeta(3000, 2000, { date: '2026:12:20 15:30:00', gps: true }) });
  await expect(page.locator('.suggest')).toContainText('この写真の撮影日は 2026年12月20日（日）です。');
  await page.screenshot({ path: `${SHOTS}/11-date-suggest.png`, fullPage: true });
  await page.getByRole('button', { name: '撮影日の記録にする' }).click();
  await expect(page.getByRole('heading', { name: '2026年12月20日（日）' })).toBeVisible();
  await expect(page.locator('.photo-box img')).toBeVisible();
  await expect(page.locator('#diary-text')).toHaveValue('公園で撮った写真。');
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(readJson(gas, '2026-12-20.json').text).toBe('公園で撮った写真。');
  expect(hasExif(gas.file('2026-12-20.jpg')!.bytes)).toBe(false);
  expect(gas.file('2026-12-23.json')).toBeUndefined();
});

test('保存に失敗したら入力を残し、「保存済み」と出さない。画面を開き直すと文章を戻す', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  acceptDialogs(page);
  let fail = true;
  await page.route((u) => u.href.startsWith(RELAY_URL), async (route) => {
    const body = route.request().postData() ?? '';
    if (fail && body.includes('"action":"save"')) {
      return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Service invoked too many times' }) });
    }
    return route.fallback();
  });
  await page.goto('./#/day/2026-12-22');
  await page.locator('#diary-text').fill('保存できるまで消えないでほしい文章。');
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByRole('status').filter({ hasText: '保存できませんでした' })).toContainText('入力はそのまま残っています');
  await expect(page.locator('.badge')).toHaveText('保存できていません');
  await expect(page.locator('#diary-text')).toHaveValue('保存できるまで消えないでほしい文章。');
  await expect(page.getByRole('button', { name: '保存する' })).toBeEnabled();
  expect(gas.file('2026-12-22.json')).toBeUndefined();
  await page.screenshot({ path: `${SHOTS}/12-save-failed.png`, fullPage: true });

  // 再読み込みしても、端末に残した文章を戻す
  page.removeAllListeners('dialog');
  page.on('dialog', (d) => void d.accept());
  await page.reload();
  await expect(page.locator('#diary-text')).toHaveValue('保存できるまで消えないでほしい文章。');
  await expect(page.getByText('前に保存できなかった文章を戻しました')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  await expect(page.locator('.badge')).toHaveText('保存済み');
  expect(readJson(gas, '2026-12-22.json').text).toBe('保存できるまで消えないでほしい文章。');
  expect(await page.evaluate(() => localStorage.getItem('photo-diary.draft.2026-12-22'))).toBeNull();
});

test('200字の文章と改行の多い文章: 200字は11ptで8行に収まり、改行が多いと8.5ptでもあふれることを保存の時と書き出し前に知らせる', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  const dialogs = acceptDialogs(page);
  await page.goto('./#/day/2026-12-01');
  const long = '今日は朝から晴れて、近所の公園まで散歩に出かけた。'.repeat(8).slice(0, 200);
  await page.locator('#diary-text').fill(long);
  await expect(page.locator('#counter')).toHaveText('残り 200 字');
  await expect(page.locator('#text-warn')).toBeEmpty();
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(dialogs).toHaveLength(0);

  await page.goto('./#/day/2026-12-02');
  const lines = Array.from({ length: 12 }, (_, i) => `${i + 1}行目`).join('\n');
  await page.locator('#diary-text').fill(lines);
  // フォントを読む前は目安（約）、読んだあとは PDF と同じ折り返しで数えた行数
  await expect(page.locator('#text-warn')).toContainText(/8\.5ptまで小さくしても、PDF では約?12行になり、11行を超えた分は印刷されません/);
  await expect(page.locator('#text-warn')).toContainText('PDF では12行になり', { timeout: 30_000 });
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(dialogs.at(-1)).toContain('12行');
  expect(readJson(gas, '2026-12-02.json').text).toBe(lines);

  await page.goto('./#/export');
  await page.locator('#binding').selectOption('saddle');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await page.getByRole('button', { name: 'チェックとプレビュー' }).click();
  const overflow = page.locator('.check-list > li').filter({ hasText: '文章のあふれ' });
  await expect(overflow).toHaveClass(/ng/, { timeout: 60_000 });
  await expect(overflow).toContainText('2026年12月2日（水） 12行（1行あふれ）');
  await expect(page.locator('.check-list > li').filter({ hasText: '文章のあふれ' })).not.toContainText('12月1日');
});

test('本を作る: チェック一覧・本文のプレビュー・月ごとの書き出しと1つへの結合', async ({ page }) => {
  const gas = new GasSandbox();
  const entries = sampleEntries(30, { start: '2026-12-10' });
  entries[2] = { ...entries[2], text: '絵文字😀と🐈‍🍊が入った日。' };
  entries[3] = { ...entries[3], photo: { ...entries[3].photo!, jpeg: jpegWithMeta(800, 600) as unknown as Uint8Array, width: 800, height: 600 } };
  await seed(gas, entries);
  await setupMocks(page, gas);
  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2027-01-31');
  await page.locator('#from').dispatchEvent('change');
  await expect(page.locator('.summary')).toHaveText('30日分 → 全32ページ（表紙・裏表紙＋本文30ページ）');
  await page.getByRole('button', { name: 'チェックとプレビュー' }).click();
  const items = page.locator('.check-list > li');
  await expect(items).toHaveCount(6, { timeout: 60_000 });
  await expect(items.filter({ hasText: '写真の解像度' })).toContainText('2026年12月13日（日） 約172dpi');
  await expect(items.filter({ hasText: 'PDF の大きさ' })).toContainText('上限 1GB');
  // 絵にできる絵文字（😀）は知らせず、絵のない並び（🐈‍🍊）だけ知らせる
  await expect(items.filter({ hasText: '印刷できない字' })).toContainText('🐈‍🍊');
  await expect(items.filter({ hasText: '印刷できない字' })).not.toContainText('😀');
  await expect(items.filter({ hasText: '印刷面積率' })).toHaveClass(/ok/);
  await expect(items.filter({ hasText: '文章のあふれ' })).toHaveClass(/ok/);
  // プレビュー: 1ページ目は右（左は表紙の裏）、選ぶと見開きが変わる
  await expect(page.locator('.pv-spread .pv-page')).toHaveCount(2);
  await expect(page.locator('.pv-spread .pv-page').nth(0)).toHaveClass(/blank/);
  await expect(page.locator('.pv-spread .pv-page').nth(1)).toHaveAttribute('aria-label', '本文1ページ');
  await page.locator('#preview-day').selectOption({ label: '2ページ: 2026年12月11日（金）' });
  await expect(page.locator('.pv-spread .pv-page').nth(0)).toHaveAttribute('aria-label', '本文2ページ');
  await expect(page.locator('.pv-spread .pv-page').nth(1)).toHaveAttribute('aria-label', '本文3ページ');
  await page.locator('.checks').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/13-export-checks.png`, fullPage: true });
  // 偶数ページはノドが右なので、内容は左に寄る（左の余白 12mm < 右ページの 18mm）
  const lefts = await page.locator('.pv-spread .pv-photo').evaluateAll((els) => els.map((e) => (e as HTMLElement).style.left));
  expect(parseFloat(lefts[0])).toBeCloseTo((12 / 148) * 100, 1);
  expect(parseFloat(lefts[1])).toBeCloseTo((18 / 148) * 100, 1);

  // 月ごとに作る → 気になる点があるので「このまま作る」→ 12月・1月の2つ → 1つにまとめる
  await page.locator('#monthly').check();
  await page.getByRole('button', { name: 'PDFを作る' }).click();
  await page.getByRole('button', { name: 'このまま作る' }).click();
  await expect(page.locator('.month-parts li')).toHaveCount(2, { timeout: 90_000 });
  await expect(page.locator('.month-parts li').nth(0)).toContainText('2026年12月（22日');
  await page.getByRole('button', { name: '1つのPDFにまとめる' }).click();
  const link = page.getByRole('link', { name: 'まとめたPDFを保存する' });
  await expect(link).toBeVisible({ timeout: 90_000 });
  await page.screenshot({ path: `${SHOTS}/14-export-monthly.png`, fullPage: true });
  const dl = page.waitForEvent('download');
  await link.click();
  const file = await (await dl).path();
  copyFileSync(file, 'artifacts/browser-merged.pdf');
  const doc = await PDFDocument.load(readFileSync(file));
  expect(doc.getPageCount()).toBe(32);
  // 月ごとの PDF も保存できる
  const dl2 = page.waitForEvent('download');
  await page.locator('.month-parts li').nth(1).getByRole('link', { name: '保存' }).click();
  const part = await PDFDocument.load(readFileSync(await (await dl2).path()));
  expect(part.getPageCount()).toBe(8 + 1 + 0); // 1月の8日分＋裏表紙（本文30ページは偶数なので白紙なし）
});

test('500ページを超える期間は、分冊を提案する', async ({ page }) => {
  const gas = new GasSandbox();
  const entries = Array.from({ length: 540 }, (_, i) => {
    const d = new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    return { date: d, text: `${d} の日記` };
  });
  await seed(gas, entries);
  await setupMocks(page, gas);
  await page.goto('./#/export');
  await page.locator('#from').fill('2025-01-01');
  await page.locator('#to').fill('2026-06-30');
  await page.locator('#from').dispatchEvent('change');
  await expect(page.locator('.summary')).toContainText('500ページまで');
  const vols = page.locator('.volumes li');
  await expect(vols).toHaveCount(2);
  await expect(vols.nth(0)).toContainText('2025年1月1日 〜 2025年9月30日（273日）');
  await page.locator('.volumes').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/15-export-volumes.png` });
  await vols.nth(1).getByRole('button', { name: '2冊目の期間にする' }).click();
  await expect(page.locator('#from')).toHaveValue('2025-10-01');
  await expect(page.locator('.summary')).toHaveText('267日分 → 全270ページ（表紙・裏表紙＋本文268ページ、うち白紙1ページ）');
  await expect(page.locator('.volumes')).toBeEmpty();
});

test('バックアップ: 全部の写真と文章を ZIP に書き出し、その ZIP からドライブに戻せる', async ({ page }) => {
  const gas = new GasSandbox();
  const entries = sampleEntries(7).map((e, i) => (i === 1 ? { ...e, font: 'aiko' } : e));
  await seed(gas, entries);
  const original = new Map(gas.files.filter((f) => !f.trashed && !f.name.includes('thumb')).map((f) => [f.name, f.bytes]));
  await setupMocks(page, gas);
  await page.goto('./#/backup');
  await page.getByRole('button', { name: 'ZIPに書き出す' }).click();
  const link = page.getByRole('link', { name: 'ZIPを保存する' });
  await expect(link).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/7日分（写真6枚）/)).toBeVisible();
  const dl = page.waitForEvent('download');
  await link.click();
  const download = await dl;
  expect(download.suggestedFilename()).toBe('photo-diary-backup_2026-12-23.zip');
  const zipPath = 'artifacts/backup-test.zip';
  copyFileSync(await download.path(), zipPath);
  await page.screenshot({ path: `${SHOTS}/16-backup.png`, fullPage: true });

  // ドライブが空になった（別のアカウントに移した）つもりで、ZIP から戻す
  gas.files = [];
  page.on('dialog', (d) => void d.accept());
  await page.reload();
  await page.locator('#restore-file').setInputFiles(zipPath);
  await expect(page.getByText(/7日分（2026-12-10 〜 2026-12-16、写真6枚）。うち0日は/)).toBeVisible();
  await page.getByRole('button', { name: 'ドライブに戻す' }).click();
  await expect(page.getByText('7日分を戻しました。')).toBeVisible({ timeout: 60_000 });
  for (const [name, bytes] of original) {
    const now = gas.file(name);
    expect(now, name).toBeTruthy();
    if (name.endsWith('.jpg')) expect(Buffer.from(now!.bytes).equals(Buffer.from(bytes)), name).toBe(true);
    else {
      const a = JSON.parse(new TextDecoder().decode(bytes));
      const b = JSON.parse(new TextDecoder().decode(now!.bytes));
      expect({ text: b.text, font: b.font, photoMeta: !!b.photoMeta, createdAt: b.createdAt }, name).toEqual({ text: a.text, font: a.font, photoMeta: !!a.photoMeta, createdAt: a.createdAt });
    }
  }
  // 戻した記録は一覧に出る
  await page.goto('./#/calendar');
  await page.reload();
  await expect(page.locator('.entry-list li')).toHaveCount(7);

  // もう一度戻すと、すでにある日はとばす（既定）
  await page.goto('./#/backup');
  await page.locator('#restore-file').setInputFiles(zipPath);
  await expect(page.getByText(/うち7日は、ドライブにもう記録があります/)).toBeVisible();
  const saves = gas.calls.filter((c) => c.action === 'save').length;
  await page.getByRole('button', { name: 'ドライブに戻す' }).click();
  await expect(page.getByText('戻す日がありません')).toBeVisible();
  expect(gas.calls.filter((c) => c.action === 'save').length).toBe(saves);
});

test('日ごとの文章のフォント: 入力欄は Noto Sans JP のまま、下のプレビューと保存後の表示はそのフォント（PDF と同じ字形）', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  acceptDialogs(page);
  await page.goto('./#/day/2026-12-21');
  await expect(page.locator('#day-font')).toHaveAttribute('data-value', '');
  await page.locator('#diary-text').fill('きょうは ゆきが ふった。雪だるま。');
  const preview = page.locator('.text-preview svg');
  await expect(preview.locator('use').first()).toBeAttached({ timeout: 30_000 });
  const svgOf = async () => (await preview.locator('defs').innerHTML()).replace(/id="t[a-z0-9]+/g, 'id="');
  const byDefault = await svgOf();
  await pickFont(page, '#day-font', 'amayadori');
  await expect.poll(svgOf, { timeout: 30_000 }).not.toBe(byDefault);
  const byAmayadori = await svgOf();
  // 入力欄のフォントは変えない
  await expect(page.locator('#diary-text')).toHaveCSS('font-family', /pd-noto/);
  await page.screenshot({ path: `${SHOTS}/17-day-font.png`, fullPage: true });
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(readJson(gas, '2026-12-21.json').font).toBe('amayadori');
  // 一覧でも、その日のフォントで文章の先頭を描く
  await page.goto('./#/calendar');
  await expect(page.locator('.entry-text svg use').first()).toBeAttached({ timeout: 30_000 });
  await expect(page.locator('.entry-text').first()).toHaveText('きょうは ゆきが ふった。雪だるま。');
  await page.screenshot({ path: `${SHOTS}/18-list-font.png`, fullPage: true });
  // 開き直すと、選んだフォントとプレビューが戻る
  await page.goto('./#/day/2026-12-21');
  await page.reload();
  await expect(page.locator('#day-font')).toHaveAttribute('data-value', 'amayadori');
  await expect.poll(svgOf, { timeout: 30_000 }).toBe(byAmayadori);
  await pickFont(page, '#day-font', 'aiko');
  await expect.poll(svgOf, { timeout: 30_000 }).not.toBe(byAmayadori);
  await expect(page.locator('.badge')).toHaveText('未保存');
  await pickFont(page, '#day-font', 'amayadori');
  await expect(page.locator('.badge')).toHaveText('保存済み');
});

test('スマホの幅（412px・360px）で、文字やボタンが切れない', async ({ page }) => {
  const gas = new GasSandbox();
  const entries = sampleEntries(10, { start: '2026-12-10' });
  entries[3] = { ...entries[3], text: Array.from({ length: 10 }, (_, i) => `${i + 1}行目`).join('\n') };
  await seed(gas, entries);
  await setupMocks(page, gas);
  const screens: [string, string, (() => Promise<void>) | null][] = [
    ['today', './#/day/2026-12-23', null],
    ['day', './#/day/2026-12-12', async () => { await expect(page.locator('.photo-box img')).toBeVisible(); }],
    ['calendar', './#/calendar', async () => { await expect(page.locator('.cal-day.has')).toHaveCount(10); }],
    ['export', './#/export', async () => {
      await page.locator('#from').fill('2026-12-01');
      await page.locator('#to').fill('2026-12-31');
      await page.locator('#from').dispatchEvent('change');
      await page.getByRole('button', { name: 'チェックとプレビュー' }).click();
      await expect(page.locator('.pv-page').first()).toBeVisible({ timeout: 60_000 });
    }],
    ['backup', './#/backup', null],
    ['settings', './#/settings', null],
  ];
  for (const width of [412, 360]) {
    await page.setViewportSize({ width, height: width === 412 ? 915 : 740 });
    for (const [name, url, prepare] of screens) {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await expect(page.locator('main')).toBeVisible();
      if (prepare) await prepare();
      const problems = await page.evaluate(() => {
        const out: string[] = [];
        const vw = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth > vw + 1) out.push(`横にはみ出し: ${document.documentElement.scrollWidth} > ${vw}`);
        for (const el of document.querySelectorAll<HTMLElement>('button, a.btn, label.btn, .bar-btn, select, input, textarea, h1, h2, .summary, .check-list li, .counter')) {
          if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue;
          if (el.classList.contains('visually-hidden')) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0) continue;
          const label = `${el.tagName.toLowerCase()}「${(el.textContent || (el as HTMLInputElement).value || el.id).trim().slice(0, 20)}」`;
          // 横に流せる帯（表紙の素材の一覧）の中は、はみ出していてよい
          let scroller = el.parentElement;
          while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowX)) scroller = scroller.parentElement;
          if (scroller) continue;
          if (r.left < -1 || r.right > vw + 1) out.push(`${label} が画面の外 (${Math.round(r.left)}〜${Math.round(r.right)})`);
          if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'auto') out.push(`${label} の文字が切れている (${el.scrollWidth} > ${el.clientWidth})`);
        }
        return out;
      });
      expect(problems, `${width}px ${name}`).toEqual([]);
      await page.screenshot({ path: `${SHOTS}/mobile-${width}-${name}.png`, fullPage: true });
    }
  }
});
