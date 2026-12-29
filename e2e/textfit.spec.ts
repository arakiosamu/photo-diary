import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { GasSandbox } from '../tests/gasSandbox';
import { RelayClient } from '../src/relay';
import { wrapLikePdf } from '../src/svgText';
import { MAX_GRAPHEMES } from '../src/text';
import { bodyFaceOf } from '../scripts/body-faces';
import { textOfLength } from '../scripts/sample-data';
import { setupMocks, RELAY_URL, pickFont } from './helpers';

/** 文章の多い日は字を 0.5pt ずつ 8.5pt まで小さくする。画面写真は artifacts/textfit/ */
const OUT = 'artifacts/textfit';
mkdirSync(OUT, { recursive: true });
const MANY_BREAKS = Array.from({ length: 12 }, (_, i) => `${i + 1}行目の文。`).join('\n');

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:00:00+09:00'));
});

/** node で、PDF と同じ組み方の字の大きさと行数（画面と同じ字形の測り方。tests/textFit.test.ts で PDF と同じことを確かめている） */
async function expected(text: string, font: string) {
  const r = wrapLikePdf(text, await bodyFaceOf(font));
  return { size: r.size, lines: Math.max(1, r.lines.length) };
}

/** 記録の画面のプレビューが、その大きさと行数で描けるまで待つ */
async function expectPreview(page: Page, text: string, font: string) {
  const want = await expected(text, font);
  const svg = page.locator('.text-preview svg');
  await expect(svg.locator('use').first()).toBeAttached({ timeout: 60_000 });
  await expect.poll(() => page.locator('.text-preview').getAttribute('data-size'), { timeout: 60_000 }).toBe(String(want.size));
  await expect.poll(() => svg.locator('g').count()).toBe(want.lines);
  // 文字の大きさの一言は、小さくした日だけ
  if (want.size < 11) await expect(page.locator('.size-note')).toHaveText(`文字の大きさ ${want.size}pt`);
  else await expect(page.locator('.size-note')).toBeHidden();
  return want;
}

/** フォントを選ぶ（iPad の WebKit では、長いページを動かしたあとの click が届かないことがあるので、押した時の出来事を直接送る） */
async function chooseFont(page: Page, value: string) {
  await page.locator('#day-font').dispatchEvent('click');
  await page.locator(`.font-sheet [role="option"][data-value="${value}"]`).dispatchEvent('click');
  await expect(page.locator('.font-sheet')).toHaveCount(0);
}

async function seedLong(gas: GasSandbox) {
  const relay = new RelayClient({ url: RELAY_URL, token: gas.token }, gas.fetch);
  await relay.saveDay({ date: '2026-12-18', text: textOfLength(200), font: null });
  await relay.saveDay({ date: '2026-12-19', text: textOfLength(300), font: 'shippori' });
  await relay.saveDay({ date: '2026-12-20', text: textOfLength(MAX_GRAPHEMES), font: 'aiko' });
  await relay.saveDay({ date: '2026-12-21', text: MANY_BREAKS, font: 'amayadori' });
  await relay.saveDay({ date: '2026-12-22', text: `${textOfLength(150)}\n\n${textOfLength(120)}`, font: 'kamome' });
}

test('文章の多い日: 字を小さくしてプレビュー・保存後の表示・本のプレビューで同じ大きさと折り返し。上限の400字まで保存でき、全文が残る', async ({ page }) => {
  test.setTimeout(300_000);
  const gas = new GasSandbox();
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  await page.goto('./#/day/2026-12-20');
  // 200字は 11pt のまま（一言は出ない）
  await page.locator('#diary-text').fill(textOfLength(200));
  await expectPreview(page, textOfLength(200), 'default');
  // 300字・400字は小さくする
  await page.locator('#diary-text').fill(textOfLength(300));
  const w300 = await expectPreview(page, textOfLength(300), 'default');
  expect(w300.size).toBeLessThan(11);
  const full = textOfLength(MAX_GRAPHEMES);
  await page.locator('#diary-text').fill(full);
  await expect(page.locator('#counter')).toHaveText('残り 0 字');
  await pickFont(page, '#day-font', 'shippori');
  const want = await expectPreview(page, full, 'shippori');
  expect(want.size).toBeLessThanOrEqual(w300.size);
  await expect(page.locator('#text-warn')).toBeEmpty();
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  // 中継には全文（説明欄は先頭101字だけ）
  expect(JSON.parse(new TextDecoder().decode(gas.file('2026-12-20.json')!.bytes)).text).toBe(full);
  // 開き直しても（保存後の表示）同じ大きさと折り返し
  await page.goto('./#/calendar');
  await page.goto('./#/day/2026-12-20');
  await expect(page.locator('#diary-text')).toHaveValue(full);
  await expectPreview(page, full, 'shippori');

  // 改行の多い日は 8.5pt でもあふれる: 入力中と保存の時に知らせる
  await page.goto('./#/day/2026-12-21');
  await page.locator('#diary-text').fill(MANY_BREAKS);
  await expectPreview(page, MANY_BREAKS, 'default');
  await expect(page.locator('.size-note')).toHaveText('文字の大きさ 8.5pt');
  await expect(page.locator('#text-warn')).toContainText('8.5ptまで小さくしても');
  const dialogs: string[] = [];
  page.on('dialog', (d) => dialogs.push(d.message()));
  await page.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText(/保存しました/)).toBeVisible();
  expect(dialogs.some((m) => m.includes('8.5ptまで小さくしても'))).toBe(true);

  // 本を作る画面の本文ページのプレビューも、同じ大きさと行（書き出し前のチェックで、あふれる日を知らせる）
  await page.goto('./#/export');
  await page.locator('#from').fill('2026-12-01');
  await page.locator('#to').fill('2026-12-31');
  await page.locator('#from').dispatchEvent('change');
  await page.locator('#binding').selectOption('saddle');
  await page.getByRole('button', { name: 'PDFを作る' }).click();
  const anyway = page.getByRole('button', { name: 'このまま作る' });
  await expect(anyway).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.check-list')).toContainText('8.5ptまで小さくしても枠に入りきりません');
  await page.locator('#preview-day').selectOption({ label: '1ページ: 2026年12月20日（日）' });
  await expect.poll(() => page.locator('.pv-text svg g').count(), { timeout: 30_000 }).toBe(want.lines);
  await page.locator('.pv-spread').screenshot({ path: `${OUT}/export-preview-400.png` });
});

test('iPad（WebKit）: 200字・300字・400字・改行の多い日のプレビュー（フォントごと）と、一覧のカードの全文', async ({ page }) => {
  test.setTimeout(400_000);
  const gas = new GasSandbox();
  await seedLong(gas);
  await setupMocks(page, gas);
  page.on('dialog', (d) => void d.accept());
  await page.setViewportSize({ width: 810, height: 1080 });
  const cases: [string, string][] = [['200', textOfLength(200)], ['300', textOfLength(300)], [String(MAX_GRAPHEMES), textOfLength(MAX_GRAPHEMES)], ['breaks', MANY_BREAKS]];
  // 同じ日のまま、フォントを替えて描き直す（保存していない日から移ると、確かめのダイアログが出るため）
  await page.goto('./#/day/2026-12-23');
  for (const font of ['default', 'shippori', 'aiko', 'amayadori', 'kamome']) {
    if (font !== 'default') await chooseFont(page, font);
    for (const [name, text] of cases) {
      await page.locator('#diary-text').fill(text);
      await expectPreview(page, text, font);
      // プレビューは枠に収まり、横にはみ出さない
      const box = (await page.locator('.text-preview').boundingBox())!;
      const svg = (await page.locator('.text-preview svg').boundingBox())!;
      expect(svg.x + svg.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(810);
      await page.locator('.text-preview').scrollIntoViewIfNeeded();
      // 入力欄の下からプレビューと一言まで
      const top = (await page.locator('#diary-text').boundingBox())!.y;
      const note = (await page.locator('.size-note').boundingBox()) ?? box;
      await page.screenshot({ path: `${OUT}/preview-ipad-${font}-${name}.png`, clip: { x: 0, y: Math.max(0, top - 40), width: 810, height: note.y + note.height - top + 60 } });
    }
  }
  // 保存後の表示（開き直した日）: 保存した日のフォントと大きさ
  await page.goto('./#/day/2026-12-19');
  await expectPreview(page, textOfLength(300), 'shippori');
  await page.screenshot({ path: `${OUT}/saved-ipad-300-shippori.png`, fullPage: true });

  // 一覧のカードは全文（字は小さくしない。カードの幅で折り返し、改行もそのまま）
  await page.goto('./#/calendar');
  const card = (d: string) => page.locator('.entry-list li').filter({ hasText: `2026年12月${d}日` }).locator('.entry-text');
  await expect(card('20').locator('.visually-hidden')).toHaveText(textOfLength(MAX_GRAPHEMES), { timeout: 60_000 });
  await expect(card('22').locator('.visually-hidden')).toHaveText(`${textOfLength(150)}\n\n${textOfLength(120)}`);
  await expect(card('20').locator('svg use').first()).toBeAttached({ timeout: 60_000 });
  await expect(page.locator('.entry-list')).not.toContainText('…');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(810);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${OUT}/list-ipad.png`, fullPage: true });
});

test('iPhone（WebKit）の幅: 一覧のカードは全文をカードの幅で折り返す', async ({ page }) => {
  test.setTimeout(240_000);
  const gas = new GasSandbox();
  await seedLong(gas);
  const stats = await setupMocks(page, gas);
  await page.goto('./#/calendar');
  const card = (d: string) => page.locator('.entry-list li').filter({ hasText: `2026年12月${d}日` }).locator('.entry-text');
  await expect(card('20').locator('.visually-hidden')).toHaveText(textOfLength(MAX_GRAPHEMES), { timeout: 60_000 });
  await expect(card('19').locator('.visually-hidden')).toHaveText(textOfLength(300));
  await expect(card('21').locator('.visually-hidden')).toHaveText(MANY_BREAKS);
  // 100字を超える日の全文は、1回の texts でまとめて読む
  expect(stats.actions.filter((a) => a === 'texts')).toHaveLength(1);
  for (const d of ['19', '20']) await expect(card(d).locator('svg use').first()).toBeAttached({ timeout: 60_000 });
  await expect.poll(() => card('21').locator('svg g').count(), { timeout: 60_000 }).toBe(12);
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${OUT}/list-${test.info().project.name}.png`, fullPage: true });
});
