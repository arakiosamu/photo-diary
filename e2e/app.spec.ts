import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { GasSandbox } from '../tests/gasSandbox';
import { RelayClient } from '../src/relay';
import { sampleEntries } from '../scripts/sample-data';
import { setupMocks, jpegWithExif, decodeJpeg, RELAY_URL, pickFont } from './helpers';

const SHOTS = 'artifacts/screenshots';
mkdirSync(SHOTS, { recursive: true });

/** ドライブに見本の日記を入れておく（アプリと同じ RelayClient で、中継を通して書き込む） */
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

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

test('初回に中継の URL と合言葉を入れ、写真と文章を保存し、開き直して編集できる', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas, { withSettings: false });
  await page.goto('./');
  await expect(page.getByRole('heading', { name: '写真日記' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/01-settings.png` });

  // 合言葉が違うと、そう表示する（保存しない）
  await page.getByLabel('中継の URL').fill(RELAY_URL);
  await page.getByLabel('合言葉').fill('まちがい');
  await page.getByRole('button', { name: '確かめて保存' }).click();
  await expect(page.getByText('合言葉が違います')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('photo-diary.relay'))).toBeNull();

  await page.getByLabel('合言葉').fill(gas.token);
  await page.getByRole('button', { name: '確かめて保存' }).click();
  // 開くと今日の記録の画面
  await expect(page.getByRole('heading', { name: '2026年12月23日（水）' })).toBeVisible();
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem('photo-diary.relay')))!)).toEqual({ url: RELAY_URL, token: gas.token });

  // 横長 3000x2000 の画素に「時計回りに90度回す」向き（6）が付いた写真 → 縦長 1600x2400 になるはず
  await page.locator('#pick-gallery').setInputFiles({ name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: jpegWithExif(3000, 2000, 6) });
  // 最初のテストなので、CI ではブラウザの起動直後の写真の読み込み（3000x2000 の縮小）に5秒より長くかかることがある
  await expect(page.locator('.photo-box img')).toBeVisible({ timeout: 30_000 });
  const counter = page.locator('#counter');
  await expect(counter).toHaveText('残り 400 字');
  await page.locator('#diary-text').fill('冬至の次の日。🍊🐈‍🍊 ゆず湯の残りでみかんを温めた。');
  await expect(counter).toHaveText(`残り 375 字`);
  // 絵にできる絵文字（🍊）は PDF にカラーの絵で入るので知らせない。絵のない並び（🐈‍🍊）は、入力中と保存の時に知らせる
  await expect(page.locator('#text-warn')).toContainText('印刷できない字があります: 🐈‍🍊（');
  const dialogs: string[] = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); void d.accept(); });
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  await expect(page.locator('.badge')).toHaveText('保存済み');
  expect(dialogs.at(-1)).toContain('次の字は印刷できません');
  expect(dialogs.at(-1)).not.toContain('上書き');

  expect(gas.folders).toEqual(['写真日記']);
  const entry = readJson(gas, '2026-12-23.json');
  expect(entry).toMatchObject({ date: '2026-12-23', text: '冬至の次の日。🍊🐈‍🍊 ゆず湯の残りでみかんを温めた。', photoMeta: { width: 1600, height: 2400, originalOrientation: 6 } });
  const img = decodeJpeg(gas.file('2026-12-23.jpg')!.bytes);
  expect([img.width, img.height]).toEqual([1600, 2400]);
  // 向きの確認: 元の左上（赤）は、時計回りに90度回すと右上に来る
  const px = (x: number, y: number) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
  expect(px(img.width - 50, 50)[0]).toBeGreaterThan(180);
  expect(px(50, 50)[0]).toBeLessThan(100);

  // 開き直して編集（再読み込みしても設定は保たれる。一覧に文章の先頭が出る）
  await page.goto('./#/calendar');
  await page.reload();
  await expect(page.getByRole('heading', { name: '2026年12月' })).toBeVisible();
  // カレンダーに写真の小さな画像が出る
  await expect(page.locator('.cal-day.has-thumb img')).toHaveCount(1);
  await expect(page.locator('.entry-text').first()).toHaveText('冬至の次の日。🍊🐈‍🍊 ゆず湯の残りでみかんを温めた。');
  await page.getByRole('link', { name: /2026年12月23日（水）（記録あり）/ }).click();
  await expect(page.locator('#diary-text')).toHaveValue('冬至の次の日。🍊🐈‍🍊 ゆず湯の残りでみかんを温めた。');
  await expect(page.locator('.photo-box img')).toBeVisible();
  const photoBefore = gas.file('2026-12-23.jpg');
  await page.locator('#diary-text').fill('書き直した。');
  await expect(page.locator('.badge')).toHaveText('未保存');
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  // 記録のある日を保存し直す時は、上書きしてよいか聞く
  expect(dialogs.at(-1)).toContain('もう記録があります。上書きします');
  // 文章だけ直した時は写真を送らない（ドライブの写真はそのまま）
  expect(gas.file('2026-12-23.jpg')).toBe(photoBefore);
  expect(gas.files.filter((f) => f.name === '2026-12-23.json')).toHaveLength(1);
  expect(readJson(gas, '2026-12-23.json')).toMatchObject({ text: '書き直した。', photoMeta: { width: 1600, height: 2400 } });
  expect(gas.calls.filter((c) => c.action === 'save')).toHaveLength(2);

  // 設定はあとから変えられる
  await page.goto('./#/settings');
  await expect(page.getByLabel('中継の URL')).toHaveValue(RELAY_URL);
  await page.screenshot({ path: `${SHOTS}/09-settings-later.png` });
});

test('中継が古い版なら、デプロイし直すよう表示する', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  // 版 1 の中継のふり（ping の返事だけ差し替える）
  await page.route((u) => u.href.startsWith(RELAY_URL), (r) =>
    r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ ok: true, version: 1 }) }));
  await page.goto('./');
  await expect(page.getByRole('alert')).toContainText('古い版');
  await expect(page.getByRole('alert')).toContainText('デプロイし直して');
  await expect(page.getByRole('link', { name: '中継の設定を変える' })).toBeVisible();
});

test('400字を超えると保存できない', async ({ page }) => {
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  await page.goto('./#/day/2026-12-20');
  await expect(page.locator('#diary-text')).toHaveAttribute('placeholder', '今日のこと（400字まで）');
  await expect(page.locator('#counter')).toHaveText('残り 400 字');
  await page.locator('#diary-text').fill('あ'.repeat(399) + '👨‍👩‍👧');
  await expect(page.locator('#counter')).toHaveText('残り 0 字');
  await expect(page.getByRole('button', { name: '保存する' })).toBeEnabled();
  await page.locator('#diary-text').fill('あ'.repeat(401));
  await expect(page.locator('#counter')).toHaveText('1 字オーバー');
  await expect(page.getByRole('button', { name: '保存する' })).toBeDisabled();
});

test('一覧・記録・書き出しの画面写真と、PDF の書き出し', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  const stats = await setupMocks(page, gas);
  await page.goto('./#/calendar');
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
  await pickFont(page, '#title-font', 'kohaku');
  await pickFont(page, '#body-font', 'aiko');
  await expect.poll(() => fontRequests.some((u) => u.endsWith('AikoWeb.otf'))).toBe(true);
  await expect(page.locator('.font-sample[data-font="aiko"] svg use').first()).toBeAttached();
  await expect(page.locator('.cp-frame').first()).toHaveCSS('font-family', /pd-title-kohaku/);
  expect(fontRequests.some((u) => u.endsWith('Kohakutou-U.otf'))).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('AikoWeb.otf'))).toBe(true);
  expect(fontRequests.some((u) => u.includes('asago'))).toBe(false);
  await page.screenshot({ path: `${SHOTS}/07-export-fonts.png`, fullPage: true });

  const callsBefore = gas.calls.length;
  stats.maxInFlight = 0;
  await page.getByRole('button', { name: 'PDFを作る' }).click();
  // 書き出し前のチェック一覧と本文のプレビュー
  await expect(page.locator('.check-list > li')).toHaveCount(6, { timeout: 90_000 });
  await expect(page.locator('.pv-page').first()).toBeVisible();
  const link = page.getByRole('link', { name: 'PDFを保存する' });
  const anyway = page.getByRole('button', { name: 'このまま作る' });
  await expect(link.or(anyway)).toBeVisible({ timeout: 90_000 });
  if (await anyway.isVisible()) await anyway.click();
  await expect(link).toBeVisible({ timeout: 90_000 });
  await page.screenshot({ path: `${SHOTS}/06-export-done.png`, fullPage: true });
  const download = page.waitForEvent('download');
  await link.click();
  const file = await (await download).path();
  const { readFileSync, copyFileSync } = await import('node:fs');
  copyFileSync(file, 'artifacts/browser-export.pdf');
  const doc = await PDFDocument.load(readFileSync(file));
  expect(doc.getPageCount()).toBe(22);
  // 期間の日を1日ずつ get する（同じ日は1回だけ、同時に3つまで）
  const gets = gas.calls.slice(callsBefore).filter((c) => c.action === 'get').map((c) => c.date);
  expect(new Set(gets).size).toBe(7);
  expect(gets).toHaveLength(7);
  expect(stats.maxInFlight).toBeLessThanOrEqual(3);
  expect(stats.maxInFlight).toBeGreaterThan(1);
});

test('古い Mac のかなフォント（SAKURA）を本文に選ぶと、かなを置き換えて見せ、PDF も作れる', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  await page.goto('./#/calendar');
  await expect(page.locator('.entry-list li')).toHaveCount(7);
  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await page.locator('#binding').selectOption('saddle');

  const fontRequests: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/fonts/extra/')) fontRequests.push(decodeURIComponent(r.url())); });
  const defaultSvg = await page.locator('.font-sample svg defs').innerHTML();
  await pickFont(page, '#body-font', 'sakura');
  await expect.poll(() => fontRequests.some((u) => u.endsWith('SAKURA.TTF'))).toBe(true);
  await expect.poll(async () => (await page.locator('.font-sample svg defs').innerHTML()).replace(/id="t[a-z0-9]+/g, '') !== defaultSvg.replace(/id="t[a-z0-9]+/g, '')).toBe(true);
  // 見本は PDF と同じ描き方（対応表と輪郭）の SVG。フォントを変えると字形が変わる
  const sample = page.locator('.font-sample[data-font="sakura"] svg');
  await expect(sample.locator('use').first()).toBeAttached();
  const sakuraSvg = await sample.innerHTML();
  expect(sakuraSvg).toContain('<path');
  expect(fontRequests.some((u) => u.endsWith('SAKURAh.TTF'))).toBe(true);
  expect(fontRequests.some((u) => u.endsWith('SAKURA.TTF'))).toBe(true);
  await page.locator('.font-sample').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/08-export-body-sakura.png` });

  await page.getByRole('button', { name: 'PDFを作る' }).click();
  const link = page.getByRole('link', { name: 'PDFを保存する' });
  const anyway = page.getByRole('button', { name: 'このまま作る' });
  await expect(link.or(anyway)).toBeVisible({ timeout: 90_000 });
  if (await anyway.isVisible()) await anyway.click();
  await expect(link).toBeVisible({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await link.click();
  const file = await (await download).path();
  const { readFileSync, copyFileSync } = await import('node:fs');
  copyFileSync(file, 'artifacts/browser-export-sakura.pdf');
  const doc = await PDFDocument.load(readFileSync(file));
  expect(doc.getPageCount()).toBe(10);
});

test('日ごとの文章のフォント: 入力欄は Noto Sans JP のまま、下のプレビュー・一覧・PDF はそのフォント', async ({ page }) => {
  const gas = new GasSandbox();
  await seed(gas);
  await setupMocks(page, gas);
  await page.goto('./#/day/2026-12-21');
  await expect(page.locator('#day-font')).toHaveAttribute('data-value', '');
  await expect(page.locator('#day-font .fp-name')).toHaveText('本の設定に合わせる（デフォルト）');
  await page.locator('#diary-text').fill('きょうは ゆきが ふった。雪だるま。');
  const defsOf = async () => (await page.locator('.text-preview svg defs').innerHTML()).replace(/id="t[a-z0-9]+/g, '');
  await expect(page.locator('.text-preview svg use').first()).toBeAttached({ timeout: 30_000 });
  await expect.poll(async () => (await defsOf()).length).toBeGreaterThan(0);
  const byDefault = await defsOf();
  await pickFont(page, '#day-font', 'amayadori');
  await expect.poll(defsOf, { timeout: 30_000 }).not.toBe(byDefault);
  const byAmayadori = await defsOf();
  // 入力欄のフォントは変えない（Noto Sans JP）
  await expect(page.locator('#diary-text')).toHaveCSS('font-family', /pd-noto/);
  await page.screenshot({ path: `${SHOTS}/10-day-font.png`, fullPage: true });
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(readJson(gas, '2026-12-21.json').font).toBe('amayadori');
  // 一覧でも、その日のフォントで文章の先頭を描く。選んでいない日は本の本文フォント
  await page.goto('./#/calendar');
  const row = page.locator('.entry-list li').filter({ hasText: '2026年12月21日' });
  await expect(row.locator('.entry-text svg use').first()).toBeAttached({ timeout: 30_000 });
  await expect(row.locator('.entry-text')).toHaveText('きょうは ゆきが ふった。雪だるま。');
  await expect(page.locator('.entry-list li').filter({ hasText: '2026年12月10日' }).locator('.entry-text svg')).toBeAttached();
  await page.screenshot({ path: `${SHOTS}/11-list-font.png`, fullPage: true });
  // 開き直すと、選んだフォントとプレビューが戻る
  await page.goto('./#/day/2026-12-21');
  await page.reload();
  await expect(page.locator('#day-font')).toHaveAttribute('data-value', 'amayadori');
  await expect.poll(defsOf, { timeout: 30_000 }).toBe(byAmayadori);
  // フォントだけ変えても保存できる
  await pickFont(page, '#day-font', 'aiko');
  await expect(page.getByRole('button', { name: '保存する' })).toBeEnabled();
  await pickFont(page, '#day-font', 'amayadori');
  await expect(page.getByRole('button', { name: '保存する' })).toBeDisabled();

  // PDF: 12月21日のページはその日のフォントで描く（ほかの日は本の本文フォント）
  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await page.locator('#binding').selectOption('saddle');
  await page.getByRole('button', { name: 'PDFを作る' }).click();
  const link = page.getByRole('link', { name: 'PDFを保存する' });
  // 書き出し前のチェックで気になる点があれば、一覧を見せて止まる。その時は「このまま作る」で進める
  const anyway = page.getByRole('button', { name: 'このまま作る' });
  await expect(link.or(anyway)).toBeVisible({ timeout: 90_000 });
  if (await anyway.isVisible()) await anyway.click();
  await expect(link).toBeVisible({ timeout: 90_000 });
  const download = page.waitForEvent('download');
  await link.click();
  const { readFileSync, copyFileSync } = await import('node:fs');
  const file = await (await download).path();
  copyFileSync(file, 'artifacts/browser-export-dayfont.pdf');
  const doc = await PDFDocument.load(readFileSync(file));
  const { PDFDict, PDFName } = await import('pdf-lib');
  const xo = (i: number) => doc.getPage(i).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.keys().length ?? 0;
  // 表紙の次から日記。8日分（12/10〜16 と 12/21）の最後が 12/21
  expect(xo(1 + 7)).toBeGreaterThan(xo(1));
});

test('スマホの幅（360px）: 一覧のカードの文章はカードの幅で折り返し、記録画面のプレビューも枠の幅に収まる', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const gas = new GasSandbox();
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  const long = '今日は朝から雪が降っていて、駅までの道で子どもたちが小さな雪だるまをいくつも作っていた。帰りにパン屋で温かいスープを買った。';
  await relay.saveDay({ date: '2026-12-20', text: long, font: null });
  await relay.saveDay({ date: '2026-12-21', text: 'きょうは あさから ゆきが ふって、えきまで あるいて いった。かえりに パンを かった。', font: 'amayadori' });
  await relay.saveDay({ date: '2026-12-22', text: Array.from({ length: 12 }, (_, i) => `${i + 1}行目の文章`).join('\n'), font: 'aiko' });
  await setupMocks(page, gas);
  await page.goto('./#/calendar');
  for (const d of ['20', '21']) {
    const card = page.locator('.entry-list li').filter({ hasText: `2026年12月${d}日` });
    const svg = card.locator('.entry-text svg');
    await expect(svg.locator('use').first()).toBeAttached({ timeout: 30_000 });
    // 2行以上に折り返し、カードの中に収まる
    await expect.poll(() => svg.locator('g').count()).toBeGreaterThan(1);
    const [cardBox, svgBox] = [await card.boundingBox(), await svg.boundingBox()];
    expect(svgBox!.x + svgBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
  }
  // 改行はそのまま改行する（「1行目の文章」〜「12行目の文章」は100字以内なので、12行とも出る）
  const multi = page.locator('.entry-list li').filter({ hasText: '2026年12月22日' }).locator('.entry-text svg');
  await expect(multi.locator('use').first()).toBeAttached({ timeout: 30_000 });
  await expect.poll(() => multi.locator('g').count()).toBe(12);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.locator('.entry-list').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/12-list-wrap-360.png`, fullPage: true });

  // 記録画面のプレビュー: PDF の文章の枠と同じ組み方（字の大きさ・行送り・折り返し）。枠の幅（118mm）を画面の幅に合わせて縮める。印刷の点線は引かない
  for (const [d, lines] of [['20', 3], ['22', 12]] as const) {
    await page.goto(`./#/day/2026-12-${d}`);
    const svg = page.locator('.text-preview svg');
    await expect(svg.locator('use').first()).toBeAttached({ timeout: 30_000 });
    await expect.poll(() => svg.locator('g').count()).toBe(lines);
    const [boxB, svgB] = [await page.locator('.text-preview').boundingBox(), await svg.boundingBox()];
    expect(svgB!.x + svgB!.width).toBeLessThanOrEqual(boxB!.x + boxB!.width);
    // SVG の幅は PDF の枠の幅（118mm = 334.5pt）
    expect(await svg.evaluate((el) => (el as SVGSVGElement).viewBox.baseVal.width)).toBeCloseTo(334.5, 0);
    await expect(svg.locator('line')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.locator('.text-preview').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/13-preview-360-${d}.png` });
  }
  // 12行の日は 8.5pt でも枠（11行）に入らない: 文字の大きさの一言と、あふれの知らせ
  await expect(page.locator('.size-note')).toHaveText('文字の大きさ 8.5pt');
  await expect(page.locator('#text-warn')).toContainText('8.5ptまで小さくしても');
  // 空の行もそのまま（入力中のプレビュー）
  await page.locator('#diary-text').fill('一行目\n\n三行目');
  await expect.poll(() => page.locator('.text-preview svg g').count()).toBe(3);
  await expect.poll(() => page.locator('.text-preview svg g').nth(1).locator('use').count()).toBe(0);
  await expect(page.locator('.size-note')).toBeHidden();

  // 画面の幅が変わっても、折り返しは PDF と同じまま（縮めて見せるだけ）
  await page.locator('#diary-text').fill(long);
  await expect.poll(() => page.locator('.text-preview svg g').count()).toBe(3);
  await page.setViewportSize({ width: 300, height: 740 });
  await expect.poll(() => page.locator('.text-preview svg g').count()).toBe(3);
  const svgW = (await page.locator('.text-preview svg').boundingBox())!.width;
  const boxW = (await page.locator('.text-preview').boundingBox())!.width;
  expect(svgW).toBeLessThan(boxW);
  await page.setViewportSize({ width: 360, height: 740 });

  // フロップデザインフォント: かなと英数字はこのフォントの字形、漢字と句読点は Noto Sans JP（この字体のファイルには漢字・句読点がない）
  await pickFont(page, '#day-font', 'flop');
  const usedKeys = async () => page.locator('.text-preview svg use').evaluateAll((us) => us.map((u) => u.getAttribute('href')!.replace(/^#t[a-z0-9]{6}/, '')[0]));
  await expect.poll(async () => (await usedKeys()).filter((k) => k === 'p').length, { timeout: 30_000 }).toBeGreaterThan(30);
  await page.locator('.text-preview').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/13-preview-360-flop.png` });
});

test('入力欄で改行とスペースを薄い記号で見せる（Android Chrome・iPhone の WebKit）。記号は表示だけで、文章には入らない', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  await page.goto('./#/day/2026-12-22');
  const ta = page.locator('#diary-text');
  const text = '今日は 晴れ。　公園まで歩いた。\n帰りにパン屋で温かいスープを買って、家でゆっくり飲んだ。ABC def ghi jkl mno pqr\n\n最後の行';
  await ta.fill(text);
  await expect(ta).toHaveValue(text);
  const mirror = page.locator('.ws-mirror');
  await expect(mirror.locator('.ws-sp')).toHaveCount(6);
  await expect(mirror.locator('.ws-zsp')).toHaveCount(1);
  await expect(mirror.locator('.ws-nl')).toHaveCount(3);
  // 記号は入力の字数に入らない
  await expect(page.locator('#counter')).toHaveText(`残り ${400 - [...text].length} 字`);

  // 写しは textarea と同じ所で折り返す（高さと幅が同じ）。字の位置も同じ
  const geom = async () => page.evaluate(() => {
    const t = document.querySelector('#diary-text') as HTMLTextAreaElement;
    const m = document.querySelector('.ws-mirror') as HTMLElement;
    const tr = t.getBoundingClientRect();
    const mr = m.getBoundingClientRect();
    return { th: t.scrollHeight, mh: m.scrollHeight, tw: t.clientWidth, mw: m.clientWidth, dx: mr.left - tr.left, dy: mr.top - tr.top, ts: t.scrollTop, ms: m.scrollTop };
  });
  let g = await geom();
  expect(g.mh).toBe(g.th);
  expect(g.mw).toBe(g.tw);
  expect(Math.abs(g.dx)).toBeLessThan(0.5);
  expect(Math.abs(g.dy)).toBeLessThan(0.5);

  // 字の位置: 最後の行の頭（「最」）の位置が、textarea で選んだ時の位置と同じ行の高さにある
  const lineOf = await page.evaluate(() => {
    const m = document.querySelector('.ws-mirror') as HTMLElement;
    const nls = m.querySelectorAll('.ws-nl');
    const last = nls[nls.length - 1].getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(m).lineHeight);
    const top = m.getBoundingClientRect().top + parseFloat(getComputedStyle(m).paddingTop) + parseFloat(getComputedStyle(m).borderTopWidth);
    return (last.top - top) / lh;
  });
  // 1行目〜（折り返しを含めて）何行目かは整数になる（行の途中にずれていない）
  expect(Math.abs(lineOf - Math.round(lineOf))).toBeLessThan(0.15);

  // 長くしてスクロールしても、写しが一緒に動く
  await ta.fill(Array.from({ length: 20 }, (_, i) => `${i + 1}行目 の 文章`).join('\n'));
  await ta.evaluate((t: HTMLTextAreaElement) => { t.scrollTop = t.scrollHeight; t.dispatchEvent(new Event('scroll')); });
  await expect.poll(async () => { const x = await geom(); return x.ts > 0 && x.ms === x.ts; }).toBe(true);
  g = await geom();
  expect(g.mh).toBe(g.th);

  // 日本語入力の変換中（Chrome のみ CDP で再現できる）: 変換中の字も写し、位置がずれない
  if (browserName === 'chromium') {
    await ta.fill('あいう ');
    await ta.focus();
    await ta.press('End');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'へんかん', selectionStart: 4, selectionEnd: 4 });
    await expect(mirror).toContainText('へんかん');
    g = await geom();
    expect(g.mh).toBe(g.th);
    await cdp.send('Input.insertText', { text: '変換' });
    await expect(ta).toHaveValue('あいう 変換');
    await expect(mirror).toContainText('あいう 変換');
  }

  // 保存する文章・プレビューには記号が入らない
  await ta.fill('一行目　です\n二行目 です');
  const save = page.getByRole('button', { name: '保存する' });
  if (browserName === 'webkit') {
    // WebKit の iPhone まねでは、この画面の下の方のボタンを Playwright のクリックが押せない（記号を付けない main でも同じ）。キーで押す
    await save.focus();
    await page.keyboard.press('Enter');
  } else {
    await save.click();
  }
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(JSON.parse(new TextDecoder().decode(gas.file('2026-12-22.json')!.bytes)).text).toBe('一行目　です\n二行目 です');
  await expect(page.locator('.text-preview svg')).toHaveAttribute('aria-label', '一行目　です\n二行目 です');
  // 保存のあとに書き換えると「保存しました」は消え、プレビューも入力に合わせて描き直す
  const after = '今日は 晴れ。　公園まで歩いた。\n帰りにパン屋で温かいスープを買った。\n\n最後の行';
  await ta.fill(after);
  await expect(page.getByText(/保存しました/)).toHaveCount(0);
  await expect(page.locator('.text-preview svg')).toHaveAttribute('aria-label', after);
  await expect(save).toBeEnabled();
  await ta.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/14-whitespace-marks-${browserName}.png` });
});

test('一覧のカードは文章の全文を出す。説明欄の先頭（101字、前の版の中継では40字）で切れている日は、表示中の月の分だけ全文を読んで補う', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const gas = new GasSandbox();
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  const long = 'ハゲタカのえじきとナンジャモンジャを友達とやった。\nナンジャモンジャで色とりどりの生き物に名前を付けるのが楽しくて、みんなで大笑いした。次はもっと大人数で遊びたい。帰りにケーキを買って、家でゆっくり食べた。とてもおいしかった。';
  expect(Array.from(long).length).toBeGreaterThan(100);
  const old = '朝から雪。駅までの道で、子どもたちが小さな雪だるまを作っていた。帰りに見たら、だいぶ溶けて小さくなっていたけれど、まだちゃんと立っていた。夜はあたたかいスープ。';
  await relay.saveDay({ date: '2026-12-20', text: long, font: null });
  await relay.saveDay({ date: '2026-12-21', text: old, font: 'amayadori' });
  await relay.saveDay({ date: '2026-12-22', text: '短い日。', font: null });
  await relay.saveDay({ date: '2026-11-30', text: 'あ'.repeat(120), font: null });
  // 12月21日と11月30日は、前の版の中継が書いた説明欄（先頭40字）にする
  gas.file('2026-12-21.json')!.description = `${old.slice(0, 40)}\u001famayadori`;
  gas.file('2026-11-30.json')!.description = 'あ'.repeat(40);
  const stats = await setupMocks(page, gas);
  await page.goto('./#/calendar');
  const card = (d: string) => page.locator('.entry-list li').filter({ hasText: `2026年12月${d}日` }).locator('.entry-text');
  const hidden = (d: string) => card(d).locator('.visually-hidden');
  // 100字を超える日も全文（「…」なし）。改行はそのまま
  await expect(hidden('20')).toHaveText(long, { timeout: 30_000 });
  // 40字で切れていた日も、文章を読んで補う（フォントはその日のまま）
  await expect(hidden('21')).toHaveText(old, { timeout: 30_000 });
  await expect(hidden('22')).toHaveText('短い日。');
  // 文章は1回の texts でまとめて読み、写真つきの get はしない。表示中でない月（11月）の日は読まない
  expect(stats.actions.filter((a) => a === 'texts')).toHaveLength(1);
  // （get はママからのコメントの置き場 0000-00-00 を読む1回だけ。写真のある日は読まない）
  expect(gas.calls.filter((c) => c.action === 'get').map((c) => c.date)).toEqual(['0000-00-00']);
  // カードの幅で折り返し、改行で行が変わる
  const svg = card('20').locator('svg');
  await expect.poll(() => svg.locator('g').count()).toBeGreaterThanOrEqual(4);
  const [cardBox, svgBox] = [await card('20').boundingBox(), await svg.boundingBox()];
  expect(svgBox!.x + svgBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.screenshot({ path: `${SHOTS}/15-list-100.png` });
});
