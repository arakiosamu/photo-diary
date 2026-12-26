// フォントの見本を1枚の画像にする: npx tsx scripts/font-sheet.ts
//   artifacts/font-sheet.png … 選べるフォントごとに、漢字・かな・カタカナ・数字・英字の混ざった文（画面・PDF と同じ描き方。補う字も同じ）
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { BODY_FONTS, TITLE_FONTS, findFont, type TitleFontDef } from '../src/titleFonts';
import { openBodyOutline } from '../src/bodyFont';
import { openOutlineFont } from '../src/hbfont';
import { outlineFace, linesSvg, type OutlineFace } from '../src/svgText';
import type { OutlineFont } from '../src/textface';

const rd = (p: string) => new Uint8Array(readFileSync(p));
const fontFile = (f: string) => rd(`public/fonts/extra/${f}`);
const TEXT = ['2026年12月26日、雪の日。駅まで歩いて、', 'カタカナのメニューとABCの看板を見た。'];

const main = async () => {
  const noto = await openOutlineFont(rd('public/fonts/NotoSansJP-Regular.ttf'));
  const faces = new Map<string, { face: OutlineFace; font: OutlineFont | null }>();
  const faceOf = async (def: TitleFontDef): Promise<{ face: OutlineFace; font: OutlineFont | null }> => {
    const got = faces.get(def.id);
    if (got) return got;
    const ex = def.legacy?.extra;
    const font = def.file ? await openBodyOutline(fontFile(def.file), def.legacy ? { map: def.legacy.map, extra: ex ? { bytes: fontFile(ex.file), map: ex.map } : undefined } : null) : null;
    const fb = def.fallbackId && !def.system ? findFont(def.fallbackId) : undefined;
    let face = outlineFace(font, noto);
    if (fb?.file && font) {
      const s = await faceOf(fb);
      face = outlineFace(font, noto, { font: s.font!, face: s.face });
    }
    const out = { face, font };
    faces.set(def.id, out);
    return out;
  };
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const def of [...BODY_FONTS, ...TITLE_FONTS]) {
    if (seen.has(def.id) || def.system) continue;
    seen.add(def.id);
    const { face } = await faceOf(def);
    const fb = def.fallbackId ? findFont(def.fallbackId)!.label : def.file ? 'Noto Sans JP' : '';
    rows.push(`<div class="row"><div class="name">${def.label}<small>${def.note}${fb ? `<br>補い: ${fb}` : ''}</small></div>${linesSvg(TEXT, face, { width: 300, height: 52, size: 14, lineGap: 22 }).replace('<svg ', '<svg width="720" ')}</div>`);
  }
  mkdirSync('artifacts', { recursive: true });
  const html = `<meta charset="utf-8"><style>body{margin:12px;font-family:sans-serif;color:#222}.row{display:flex;gap:12px;align-items:center;border-bottom:1px solid #ddd;padding:6px 0}.name{width:250px;font-size:15px;font-weight:600}.name small{display:block;font-weight:400;color:#888;font-size:11px;margin-top:2px}</style>${rows.join('')}`;
  writeFileSync('artifacts/font-sheet.html', html);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1010, height: 800 } });
  await page.setContent(html);
  await page.screenshot({ path: 'artifacts/font-sheet.png', fullPage: true });
  await browser.close();
  console.log('artifacts/font-sheet.png');
};
void main();
