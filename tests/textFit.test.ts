import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkBook } from '../src/pdf';
import { wrapLikePdf } from '../src/svgText';
import { DIARY, MIN_TEXT_SIZE, TEXT_SIZES, fitText, lineGapFor, maxTextLines } from '../src/layout';
import { MAX_GRAPHEMES, graphemeCount } from '../src/text';
import { estimateLines } from '../src/checks';
import { BODY_FONTS } from '../src/titleFonts';
import { bodyFaceOf, bodyFontBytes, dayFontOf } from '../scripts/body-faces';
import { MAX_CHAR_SAMPLES, textOfLength } from '../scripts/sample-data';
import { RelayClient, excerptMaybeCut } from '../src/relay';
import { makeBackupParts, readBackup } from '../src/backup';
import { GasSandbox } from './gasSandbox';

const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
const base = { title: '写真日記', from: '2026-12-01', to: '2026-12-31', folio: true, fontBytes: font, subsetWasm, binding: 'saddle' as const, covers: false };
const MANY_BREAKS = Array.from({ length: 12 }, (_, i) => `${i + 1}行目の文。`).join('\n');
const TEXTS = { '200字': textOfLength(200), '300字': textOfLength(300), [`${MAX_GRAPHEMES}字`]: textOfLength(MAX_GRAPHEMES), 改行が多い: MANY_BREAKS, 改行10行: Array.from({ length: 10 }, (_, i) => `${i + 1}行目`).join('\n') };

describe('文章の多い日は字を小さくする（11 → 8.5pt、0.5pt 刻み）', () => {
  it('大きさの候補は 11〜8.5pt の 0.5pt 刻み。行送りは同じ割合（17pt × 大きさ/11）で、入る行数は 8〜11行', () => {
    expect([...TEXT_SIZES]).toEqual([11, 10.5, 10, 9.5, 9, 8.5]);
    expect(MIN_TEXT_SIZE).toBe(8.5);
    for (const s of TEXT_SIZES) expect(lineGapFor(s)).toBeCloseTo((17 * s) / 11, 9);
    expect(TEXT_SIZES.map((s) => maxTextLines(s, lineGapFor(s)))).toEqual([8, 9, 9, 10, 10, 11]);
    // 枠の大きさ・位置は変えない
    expect(DIARY.text).toEqual({ y: 143, h: 53 });
    expect(DIARY.textSize).toBe(11);
    expect(DIARY.lineGap).toBe(17);
  });

  it('入るいちばん大きい字を選ぶ。どの大きさでも入らなければ 8.5pt のままあふれを知らせる', () => {
    const tried: number[] = [];
    // 大きさ s では、(11 - s) * 4 + 9 行になる（小さくするほど行は減る）とする
    const r = fitText((s) => { tried.push(s); return Array.from({ length: Math.round(9 - (11 - s) * 2) }, () => 'x'); });
    expect(tried).toEqual([11, 10.5]);
    expect(r).toMatchObject({ size: 10.5, maxLines: 9, overflow: false });
    expect(fitText(() => Array(12).fill('x'))).toMatchObject({ size: 8.5, maxLines: 11, overflow: true });
    // 末尾の空行は数えない
    expect(fitText(() => ['a', '', ''])).toMatchObject({ size: 11, lines: ['a'] });
  });

  it(`上限は ${MAX_GRAPHEMES} 字: 8.5pt で、改行なしの文章がどの本文フォントでも枠に入る（10字単位に切り下げた数）`, async () => {
    expect(MAX_GRAPHEMES).toBe(400);
    for (const def of BODY_FONTS) {
      if (bodyFontBytes(def) === undefined) continue; // ヒラギノ明朝は Mac だけ
      const face = await bodyFaceOf(def.id);
      for (const [name, sample] of Object.entries(MAX_CHAR_SAMPLES)) {
        const g = Array.from(new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(sample.repeat(20)), (s) => s.segment);
        const text = g.slice(0, MAX_GRAPHEMES).join('');
        expect(graphemeCount(text)).toBe(MAX_GRAPHEMES);
        expect(wrapLikePdf(text, face).overflow, `${def.id} ${name}`).toBe(false);
      }
    }
    // 保存の時の目安（フォントを読まない）も、上限の字数なら入ると見る
    expect(estimateLines('あ'.repeat(MAX_GRAPHEMES)).overflow).toBe(false);
  }, 120_000);

  it('画面（プレビュー）と PDF（書き出し前のチェック）で、字の大きさ・行送り・折り返しが同じ', async () => {
    const fonts = ['default', 'shippori', 'aiko', 'amayadori', 'kamome', 'yusei'];
    const entries = fonts.flatMap((id, fi) => Object.values(TEXTS).map((text, ti) => ({ date: `2026-12-${String(fi * 5 + ti + 1).padStart(2, '0')}`, text, font: id === 'default' ? undefined : id })));
    const dayFonts = Object.fromEntries(fonts.filter((id) => id !== 'default').map((id) => [id, dayFontOf(id)]));
    const check = await checkBook({ ...base, entries, dayFonts, to: entries.at(-1)!.date });
    const sizes: Record<string, number[]> = {};
    for (const [i, e] of entries.entries()) {
      const screen = wrapLikePdf(e.text, await bodyFaceOf(e.font ?? 'default'));
      const pdf = check.days[i];
      expect(pdf.size, `${e.font} ${e.date}`).toBe(screen.size);
      expect(pdf.lineGap).toBeCloseTo(screen.lineGap, 9);
      expect(pdf.maxLines).toBe(screen.maxLines);
      expect(pdf.lines, `${e.font} ${e.date}`).toEqual(screen.lines);
      (sizes[e.font ?? 'default'] ??= []).push(screen.size);
    }
    for (const id of fonts) {
      const [s200, s300, sMax, sBreaks, s10] = sizes[id];
      // 200字は11pt のまま（今までと同じ）。長いほど小さく、上限の字数でも 8.5pt までで入る
      expect(s200, id).toBe(11);
      expect(s300).toBeLessThan(11);
      expect(sMax).toBeLessThanOrEqual(s300);
      expect(sMax).toBeGreaterThanOrEqual(8.5);
      // 改行の多い日（12行）は 8.5pt でもあふれる。10行は 9.5pt で入る
      expect(sBreaks).toBe(8.5);
      expect(s10).toBe(9.5);
    }
    expect(check.overflow.map((o) => o.date)).toEqual(entries.filter((e) => e.text === MANY_BREAKS).map((e) => e.date));
    expect(check.overflow.every((o) => o.lines === 12 && o.maxLines === 11)).toBe(true);
  }, 180_000);
});

describe(`${MAX_GRAPHEMES}字の文章は、中継・バックアップを通しても切れない（中継のコードは変えない）`, () => {
  it('保存・読み込み・texts で全文が戻る。説明欄は先頭101字だけで、切れていることがわかる', async () => {
    const gas = new GasSandbox();
    const relay = new RelayClient({ url: 'https://script.google.com/macros/s/TEST/exec', token: gas.token }, gas.fetch);
    const text = `${textOfLength(MAX_GRAPHEMES - 3)}🍊\n終`;
    expect(graphemeCount(text)).toBe(MAX_GRAPHEMES);
    await relay.saveDay({ date: '2026-12-01', text, font: 'shippori' });
    expect(JSON.parse(new TextDecoder().decode(gas.file('2026-12-01.json')!.bytes)).text).toBe(text);
    expect((await relay.getDay('2026-12-01'))!.entry.text).toBe(text);
    const info = (await relay.listDays()).get('2026-12-01')!;
    expect(Array.from(info.excerpt)).toHaveLength(101);
    expect(excerptMaybeCut(info.excerpt)).toBe(true);
    expect((await relay.texts(['2026-12-01'])).get('2026-12-01')).toBe(text);
  });

  it('ZIP に書き出して戻しても全文のまま', async () => {
    const text = `${textOfLength(MAX_GRAPHEMES - 1)}\n`;
    const parts = makeBackupParts([{ date: '2026-12-01', entry: { date: '2026-12-01', text, font: 'aiko', updatedAt: '2026-12-01T00:00:00Z' } as never, photo: null }]);
    const zip = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { zip.set(p, o); o += p.length; }
    const days = await readBackup(zip);
    expect(days[0].text).toBe(text);
  });
});
