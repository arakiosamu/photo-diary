// PWA のアイコンを作る（素材Eの縮小版の上に「日」）。node scripts/make-icons.mjs
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const art = 'data:image/jpeg;base64,' + readFileSync('assets/web/sozai_E_480.jpg').toString('base64');
const html = (size, pad) => `<html><body style="margin:0"><div style="width:${size}px;height:${size}px;background:url(${art}) 60% 70%/cover;display:grid;place-items:center">
<div style="width:${size * pad}px;height:${size * pad}px;background:#fff;display:grid;place-items:center;font:600 ${size * pad * 0.62}px 'Hiragino Mincho ProN','Noto Serif JP',serif;color:#24336b;border-radius:${size * 0.04}px">日</div></div></body></html>`;
const b = await chromium.launch();
const p = await b.newPage();
for (const [name, size, pad] of [['icon-192', 192, 0.56], ['icon-512', 512, 0.56], ['icon-maskable-512', 512, 0.42]]) {
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(html(size, pad));
  await p.screenshot({ path: `public/icons/${name}.png` });
}
await b.close();
