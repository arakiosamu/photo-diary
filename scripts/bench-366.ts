/**
 * 366日分の書き出しの実測（時間・ファイルサイズ・メモリ）。
 *   npx tsx --expose-gc scripts/bench-366.ts [one|monthly|both]
 * 写真は1枚およそ 1MB（noise 40）。写真なしの日を7日に1日混ぜる（sampleEntries と同じ並び）。
 * one: まとめて1回で作る。monthly: 月ごとに作って最後に1つにまとめる。
 * EMOJI=1 なら、毎日の文章に絵文字を3つ足す（60種類から順に。絵文字の絵の分の時間と大きさを測る）。
 * PHOTOS=4 なら、毎日（写真なしの日も）写真を4枚にする（縦長・横長まじり。1日に4枚まで並べる時の上限の見積もり）。
 * 結果は artifacts/bench-366.json（EMOJI=1 は bench-366-emoji.json）に書き、PDF は artifacts/bench-366-*.pdf に置く（check_pdf で確かめる）。
 */
import { closeSync, openSync, readFileSync, writeFileSync, writeSync, mkdirSync } from 'node:fs';
import { buildDiaryPdf, mergePdfs } from '../src/pdf';
import { sampleEntries } from './sample-data';
import { printPhotos, type PrintEntry } from '../src/types';
import { loadEmojiFiles } from './emoji-loader';
import { EMOJI_FILES } from '../src/emojiList';

const withEmoji = process.env.EMOJI === '1';
const perDay = Math.min(4, Math.max(1, Number(process.env.PHOTOS ?? 1)));
const tag = (withEmoji ? '-emoji' : '') + (perDay > 1 ? `-photos${perDay}` : '');
// 人の顔・食べ物・動物などの60種類（1つの文字の絵文字）
const POOL = EMOJI_FILES.split(' ').filter((k) => /^1f[0-9a-f]{3}$/.test(k)).slice(300, 360).map((k) => String.fromCodePoint(parseInt(k, 16)));

const mode = process.argv[2] ?? 'both';
const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));
mkdirSync('artifacts', { recursive: true });

let peak = 0;
const sample = () => { peak = Math.max(peak, process.memoryUsage().rss); };
const timer = setInterval(sample, 50);
const mb = (n: number) => Math.round(n / 1024 / 1024);

console.log('見本の写真を作っています…');
const t0 = Date.now();
const base0 = sampleEntries(366, { noise: 40, start: '2028-01-01' });
// 4枚の日: その日から始まる4つの見本の写真（写真なしの日はとばす）を並べる（縦長・横長・正方形・パノラマがまざる）
const pool = base0.filter((e) => e.photo).map((e) => e.photo!);
const entries = base0.map((e, i) => {
  const t = withEmoji ? { ...e, text: `${e.text}${POOL[(i * 3) % 60]}${POOL[(i * 3 + 1) % 60]}${POOL[(i * 3 + 2) % 60]}` } : e;
  return perDay > 1 ? { ...t, photo: undefined, photos: Array.from({ length: perDay }, (_, k) => pool[(i + k) % pool.length]) } : t;
});
const photoList = entries.flatMap((e) => printPhotos(e));
const photoBytes = photoList.reduce((a, p) => a + p.jpeg.length, 0);
console.log(`366日（写真${photoList.length}枚、写真の合計 ${mb(photoBytes)}MB 相当。同じ画像を使い回すので実メモリはもっと少ない）: ${((Date.now() - t0) / 1000).toFixed(1)}秒`);

const base = { binding: 'perfect' as const, covers: true, title: '写真日記 2028', from: '2028-01-01', to: '2028-12-31', folio: true, fontBytes: font, subsetWasm, loadEmoji: loadEmojiFiles };
const results: Record<string, unknown> = { emoji: withEmoji, perDay, days: 366, photos: photoList.length, photoMB: mb(photoBytes), node: process.version };

async function run(name: string, fn: () => Promise<Uint8Array>) {
  (globalThis as any).gc?.();
  sample();
  const before = process.memoryUsage().rss;
  peak = before;
  const t = Date.now();
  const bytes = await fn();
  const sec = (Date.now() - t) / 1000;
  sample();
  const path = `artifacts/bench-366-${name}${tag}.pdf`;
  // 2GB を超える PDF も書けるように、少しずつ書く
  const fd = openSync(path, 'w');
  for (let o = 0; o < bytes.length; o += 1 << 28) writeSync(fd, bytes, o, Math.min(1 << 28, bytes.length - o));
  closeSync(fd);
  const r = { seconds: Math.round(sec * 10) / 10, sizeMB: mb(bytes.length), peakRssMB: mb(peak), startRssMB: mb(before), path };
  console.log(name, r);
  results[name] = r;
}

if (mode === 'one' || mode === 'both') {
  await run('one', async () => (await buildDiaryPdf({ ...base, entries })).bytes);
}
if (mode === 'monthly' || mode === 'both') {
  await run('monthly', async () => {
    const months = new Map<string, PrintEntry[]>();
    for (const e of entries) {
      const k = e.date.slice(0, 7);
      if (!months.has(k)) months.set(k, []);
      months.get(k)!.push(e);
    }
    const parts: Uint8Array[] = [];
    let bodyStart = 1;
    const keys = [...months.keys()];
    for (const [index, k] of keys.entries()) {
      const m = months.get(k)!;
      parts.push((await buildDiaryPdf({ ...base, entries: m, part: { index, count: keys.length, bodyStart, totalDiary: entries.length } })).bytes);
      bodyStart += m.length;
    }
    return mergePdfs(parts, base.title);
  });
}
clearInterval(timer);
writeFileSync(`artifacts/bench-366${tag}.json`, JSON.stringify(results, null, 2));
