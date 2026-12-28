// 絵文字の絵（Noto Color Emoji の1文字ずつの PNG）を public/emoji/ に置き、一覧 src/emojiList.ts を作る。
//   npx tsx scripts/make-emoji-assets.ts <noto-emoji を clone したディレクトリ>
// 元: https://github.com/googlefonts/noto-emoji
//   - 2D/png/128/emoji_u*.png（128×128。Apache License 2.0）をそのまま写す（名前は emoji_u を外す）
//   - 国旗（third_party/region-flags/waved-svg。パブリックドメイン）は 2D/png/128 にないので、
//     Chromium（Playwright）で 128×128 の PNG に描く
//   - emoji_aliases.txt・unknown_flag_aliases.txt の別名（同じ絵を使う並び）も一覧に入れる
// 名前は、異体字セレクタ（FE0F）を外したコードポイントを16進で _ でつないだもの（Noto と同じ）。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const src = process.argv[2];
if (!src || !existsSync(join(src, '2D/png/128'))) {
  console.error('使い方: npx tsx scripts/make-emoji-assets.ts <noto-emoji のディレクトリ>');
  process.exit(1);
}
const out = 'public/emoji';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const keys = new Set<string>();
const pngDir = join(src, '2D/png/128');
for (const f of readdirSync(pngDir)) {
  const m = /^emoji_u([0-9a-f_]+)\.png$/.exec(f);
  if (!m) continue;
  copyFileSync(join(pngDir, f), join(out, `${m[1]}.png`));
  keys.add(m[1]);
}

const flagDir = join(src, 'third_party/region-flags/waved-svg');
const flags = readdirSync(flagDir).map((f) => /^emoji_u([0-9a-f_]+)\.svg$/.exec(f)?.[1]).filter((k): k is string => !!k && !keys.has(k));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 128, height: 128 }, deviceScaleFactor: 1 });
for (const k of flags) {
  const svg = readFileSync(join(flagDir, `emoji_u${k}.svg`), 'utf8');
  await page.setContent(`<html><body style="margin:0;background:transparent"><img style="display:block;width:128px;height:128px" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`);
  await page.locator('img').evaluate((img: HTMLImageElement) => img.decode());
  await page.screenshot({ path: join(out, `${k}.png`), omitBackground: true, clip: { x: 0, y: 0, width: 128, height: 128 } });
  keys.add(k);
}
await browser.close();

// 別名（from → to）。to の絵があるものだけ
const aliases: [string, string][] = [];
for (const file of ['emoji_aliases.txt', 'unknown_flag_aliases.txt']) {
  const p = join(src, file);
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = /^([0-9a-f_]+);([0-9a-f_]+)/.exec(line.trim());
    if (m && keys.has(m[2]) && !keys.has(m[1])) aliases.push([m[1], m[2]]);
  }
}

const sorted = [...keys].sort();
writeFileSync(
  'src/emojiList.ts',
  `// npx tsx scripts/make-emoji-assets.ts で作るファイル（手で直さない）。
// 絵のある絵文字（public/emoji/<名前>.png）。名前は FE0F を外したコードポイントの16進を _ でつないだもの。
// 元: Noto Color Emoji（googlefonts/noto-emoji、Apache License 2.0。国旗はパブリックドメイン）
export const EMOJI_FILES = ${JSON.stringify(sorted.join(' '))};
/** 別名（同じ絵を使う並び）: "from:to from:to …" */
export const EMOJI_ALIASES = ${JSON.stringify(aliases.map(([a, b]) => `${a}:${b}`).join(' '))};
`,
);
console.log(`${sorted.length}個（うち国旗 ${flags.length}個）、別名 ${aliases.length}個`);
