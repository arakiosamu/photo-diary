// 古い Mac のかなフォントの対応表の図を作る: npx tsx scripts/legacy-font-chart.ts
//   docs/legacy-fonts/<id>.png … 上段がかな（Unicode）、中段がそのフォントの字形（対応表を通して取り出したもの）、
//   下段がフォントでの文字コード（(3,1) cmap の値）。表にない字は Noto Sans JP で補う。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { openOutlineFont } from '../src/hbfont';
import { LEGACY_MAPS, remapFont, type LegacyPart } from '../src/legacyKana';
import { BODY_FONTS } from '../src/titleFonts';
import type { OutlineGlyph } from '../src/textface';

const ROWS: [string, string][] = [
  ['あ行〜な行', 'あいうえおかきくけこさしすせそたちつてとなにぬねの'],
  ['は行〜ん', 'はひふへほまみむめもやゆよらりるれろわをんゐゑ'],
  ['濁音・半濁音', 'がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽゔ'],
  ['小さいかな・記号', 'ぁぃぅぇぉゃゅょっー、。「」！？・゛゜゙゚'],
  ['英数字（SAKURA）', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'],
  ['記号（SAKURA）', `!"#$%&'()*+,-./:;<=>?@[\\]^_{|}~`],
];

const pathD = (g: OutlineGlyph) =>
  g.path.commands
    .map((c) => {
      const a = c.args.map((v, i) => (i % 2 ? -v : v).toFixed(0));
      return { moveTo: 'M', lineTo: 'L', quadraticCurveTo: 'Q', bezierCurveTo: 'C', closePath: 'Z' }[c.command] + a.join(' ');
    })
    .join('');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
mkdirSync('docs/legacy-fonts', { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const def of BODY_FONTS.filter((f) => f.legacy)) {
  const leg = def.legacy!;
  const parts: LegacyPart[] = [{ font: await openOutlineFont(new Uint8Array(readFileSync(`public/fonts/extra/${def.file}`))), map: LEGACY_MAPS[leg.map] }];
  if (leg.extra) parts.push({ font: await openOutlineFont(new Uint8Array(readFileSync(`public/fonts/extra/${leg.extra.file}`))), map: LEGACY_MAPS[leg.extra.map] });
  const font = remapFont(parts);
  const files = [def.file, leg.extra?.file].filter(Boolean).join(' ＋ ');
  let html = `<h1>${esc(def.label)} の対応表 <small>${esc(files)}</small></h1>
<p>上: かな（Unicode）　中: フォントの字形　下: フォントでの文字コード${leg.extra ? `（<b>赤字は ${esc(leg.extra.file)}</b>）` : ''}。灰色の枠は表にない字（Noto Sans JP で補う）。</p>`;
  for (const [title, chars] of ROWS) {
    if (title.includes('SAKURA') && !leg.extra) continue;
    html += `<h2>${title}</h2><div class="row">`;
    for (const ch of chars) {
      const cp = ch.codePointAt(0)!;
      const label = cp === 0x3099 ? '◌゙' : cp === 0x309a ? '◌゚' : ch;
      if (!font.hasGlyphForCodePoint(cp)) {
        html += `<div class="cell miss"><div class="k">${esc(label)}</div><div class="g"></div><div class="c">—</div></div>`;
        continue;
      }
      const part = parts.findIndex((p) => p.map.has(cp) && p.font.hasGlyphForCodePoint(p.map.get(cp)!));
      const code = parts[part].map.get(cp)!;
      const g = font.glyphForCodePoint(cp);
      const adv = Math.max(g.advanceWidth, g.bbox.maxX, 200);
      const minX = Math.min(0, g.bbox.minX);
      html += `<div class="cell"><div class="k">${esc(label)}</div><svg class="g" viewBox="${minX - 40} -900 ${adv - minX + 80} 1150"><line x1="${minX - 40}" x2="${adv + 40}" y1="0" y2="0" stroke="#9cf" stroke-width="8"/><path d="${pathD(g)}"/></svg><div class="c${part ? ' x' : ''}">${code.toString(16).toUpperCase().padStart(2, '0')}${code >= 0x21 && code <= 0x7e ? ` <span>${esc(String.fromCharCode(code))}</span>` : ''}</div></div>`;
    }
    html += '</div>';
  }
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
body{font-family:'Hiragino Sans','Noto Sans JP',sans-serif;margin:16px;width:1180px;background:#fff}
h1{font-size:22px;margin:0 0 4px} h1 small{font-size:14px;color:#666;font-weight:normal} p{font-size:13px;margin:0 0 8px;color:#333}
h2{font-size:15px;margin:12px 0 4px;color:#225}
.row{display:flex;flex-wrap:wrap;gap:4px}
.cell{width:52px;border:1px solid #bbb;border-radius:4px;text-align:center;padding:2px 0}
.cell.miss{border-color:#ddd;background:#f3f3f3;color:#aaa}
.k{font-size:18px;line-height:24px}.g{width:48px;height:48px;display:block;margin:0 auto}
.c{font:11px Menlo,monospace;color:#333}.c span{color:#888}.c.x{color:#c00}
</style>${html}`);
  const out = `docs/legacy-fonts/${def.id}.png`;
  writeFileSync(out, await page.screenshot({ fullPage: true }));
  console.log(out);
}
await browser.close();
