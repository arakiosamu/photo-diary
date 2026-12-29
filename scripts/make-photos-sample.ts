/**
 * 1日に写真を1〜4枚並べた見本: npx tsx scripts/make-photos-sample.ts
 *   artifacts/sample-photos.pdf        … 1・2・3・4枚の日（縦長・横長・正方形まじり）。中綴じ・表紙なし（check_pdf.py で確かめる）
 *   artifacts/photo-layouts.svg        … 写真の縦横の組み合わせごとに、並べ方の候補を全部並べ、選ばれたものに印を付けた見本
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buildDiaryPdf } from '../src/pdf';
import { DIARY } from '../src/layout';
import { layoutCandidates, layoutPhotos, type Size } from '../src/photoLayout';
import { makePhoto } from './sample-data';
import type { PrintEntry } from '../src/types';

mkdirSync('artifacts', { recursive: true });
const font = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
const subsetWasm = new Uint8Array(readFileSync('node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm'));

const L: [number, number] = [2400, 1800];
const P: [number, number] = [1800, 2400];
const S: [number, number] = [2400, 2400];
const PANO: [number, number] = [2400, 1000];
const days: { text: string; sizes: [number, number][] }[] = [
  { text: '写真1枚の日（横長）。今までと同じに、枠に収めて真ん中。', sizes: [L] },
  { text: '写真2枚の日（縦長2枚）。左右に並べる。', sizes: [P, P] },
  { text: '写真2枚の日（横長2枚）。上下に並べる。', sizes: [L, L] },
  { text: '写真2枚の日（縦長と横長）。', sizes: [P, L] },
  { text: '写真3枚の日（横長3枚）。大1（上）+小2。', sizes: [L, L, L] },
  { text: '写真3枚の日（縦長・横長・横長）。大1（左）+小2。', sizes: [P, L, L] },
  { text: '写真3枚の日（横長・縦長・縦長）。', sizes: [L, P, P] },
  { text: '写真4枚の日（横長4枚）。2×2。', sizes: [L, L, L, L] },
  { text: '写真4枚の日（縦長・横長まじり）。', sizes: [L, P, L, P] },
  { text: '写真4枚の日（正方形・パノラマ・縦長・横長）。', sizes: [S, PANO, P, L] },
  { text: '写真1枚の日（縦長）。', sizes: [P] },
  { text: '写真4枚の日（縦長4枚）。', sizes: [P, P, P, P] },
];
const cache = new Map<string, Uint8Array>();
const photo = (w: number, h: number, seed: number) => {
  const k = `${w}x${h}-${seed}`;
  if (!cache.has(k)) cache.set(k, makePhoto(w, h, seed, 40));
  return { jpeg: cache.get(k)!, width: w, height: h };
};
const entries: PrintEntry[] = days.map((d, i) => ({
  date: `2026-12-${String(i + 1).padStart(2, '0')}`,
  text: d.text,
  photos: d.sizes.map(([w, h], k) => photo(w, h, ((i * 4 + k) % 14) + 1)),
}));
const { bytes } = await buildDiaryPdf({ title: '写真日記（写真1〜4枚の見本）', from: entries[0].date, to: entries[entries.length - 1].date, folio: true, fontBytes: font, subsetWasm, binding: 'saddle', covers: false, entries });
writeFileSync('artifacts/sample-photos.pdf', bytes);
console.log(`artifacts/sample-photos.pdf（${(bytes.length / 1024 / 1024).toFixed(1)}MB、${entries.length}日）`);

// 並べ方の候補の見本（SVG）
const mixes: [string, [number, number][]][] = [
  ['横長2', [L, L]], ['縦長2', [P, P]], ['縦+横', [P, L]],
  ['横長3', [L, L, L]], ['縦長3', [P, P, P]], ['縦+横+横', [P, L, L]], ['横+縦+縦', [L, P, P]],
  ['横長4', [L, L, L, L]], ['縦長4', [P, P, P, P]], ['横縦横縦', [L, P, L, P]], ['縦+横3', [P, L, L, L]], ['正方形4', [S, S, S, S]],
];
const BOX = DIARY.photo.w;
const CELL = 150;
const sc = CELL / BOX;
const COLORS = ['#5a6fd6', '#d68a5a', '#5ab88a', '#b85a9e'];
let y = 10;
let body = '';
for (const [label, list] of mixes) {
  const sizes: Size[] = list.map(([width, height]) => ({ width, height }));
  const best = layoutPhotos(sizes, BOX, BOX)!;
  const cands = layoutCandidates(sizes, BOX, BOX);
  body += `<text x="10" y="${y + 16}" font-size="15" font-weight="700">${label}</text>`;
  cands.forEach((c, i) => {
    const x0 = 130 + i * (CELL + 24);
    const chosen = c.template.id === best.template.id;
    body += `<rect x="${x0}" y="${y}" width="${CELL}" height="${CELL}" fill="#fff" stroke="${chosen ? '#c0392b' : '#ccc'}" stroke-width="${chosen ? 4 : 1}"/>`;
    c.rects.forEach((r, k) => {
      body += `<rect x="${x0 + r.x * sc}" y="${y + r.y * sc}" width="${r.width * sc}" height="${r.height * sc}" fill="${COLORS[k]}"/>`;
      body += `<text x="${x0 + (r.x + r.width / 2) * sc}" y="${y + (r.y + r.height / 2) * sc + 5}" font-size="13" fill="#fff" text-anchor="middle">${k + 1}</text>`;
    });
    body += `<text x="${x0}" y="${y + CELL + 15}" font-size="11" fill="${chosen ? '#c0392b' : '#555'}">${chosen ? '★ ' : ''}${c.template.label} 面積${Math.round(c.coverage * 100)}% 点${Math.round(c.score * 100)}</text>`;
  });
  y += CELL + 34;
}
const width = 130 + 6 * (CELL + 24);
writeFileSync('artifacts/photo-layouts.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}" font-family="Hiragino Sans, Noto Sans JP, sans-serif"><rect width="100%" height="100%" fill="#f4f4f4"/>${body}</svg>`);
console.log('artifacts/photo-layouts.svg');
