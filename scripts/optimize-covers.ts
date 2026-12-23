// 表紙・裏表紙の素材（assets/sozai_*.jpg, 2123x2977px）を、画素数はそのままに JPEG 品質 90 で再圧縮して
// public/covers/ に置く（アプリと見本PDFはこちらを使う）。素材を差し替えたら npm run covers を実行する。
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import jpeg from 'jpeg-js';

mkdirSync('public/covers', { recursive: true });
for (const name of readdirSync('assets').filter((n) => /^sozai_[A-Z]\.jpg$/.test(n))) {
  const src = readFileSync(`assets/${name}`);
  const img = jpeg.decode(src, { maxMemoryUsageInMB: 2048, formatAsRGBA: true });
  const out = jpeg.encode(img, 90).data;
  writeFileSync(`public/covers/${name}`, out);
  console.log(`${name}: ${img.width}x${img.height} ${(src.length / 1e6).toFixed(1)}MB → ${(out.length / 1e6).toFixed(1)}MB`);
}
