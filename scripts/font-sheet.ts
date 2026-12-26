// フォントの見本を1枚の画像にする: npx tsx scripts/font-sheet.ts
//   artifacts/font-sheet.png … 選べるフォントごとに、漢字・かな・カタカナ・数字・英字の混ざった文（画面・PDF と同じ描き方。補う字も同じ）。
//   11pt・行送り17pt の割合で、補正なしと、フォントごとの大きさと字間（src/fontSizes.ts）で補正したものを並べる
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { BODY_FONTS, TITLE_FONTS, findFont, type TitleFontDef } from '../src/titleFonts';
import { openBodyOutline } from '../src/bodyFont';
import { openOutlineFont } from '../src/hbfont';
import { bodyOutlineFace, outlineFace, linesSvg, type OutlineFace } from '../src/svgText';
import { sizeAdjust, trackingOf } from '../src/fontSizes';
import { DIARY } from '../src/layout';
import type { OutlineFont } from '../src/textface';

const rd = (p: string) => new Uint8Array(readFileSync(p));
const fontFile = (f: string) => rd(`public/fonts/extra/${f}`);
const TEXT = ['2026年12月26日、雪の日。駅まで', '「カタカナ」のメニューとABCの看板。'];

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
    // 11pt・行送り17pt の本文と同じ割合で、補正なし（左）と、フォントごとに見た目の大きさと字間をそろえたもの（右）を並べる
    const body = BODY_FONTS.some((b) => b.id === def.id);
    const k = sizeAdjust(def.id);
    const t = trackingOf(def.id);
    const svg = (f: OutlineFace) => linesSvg(TEXT, f, { width: 230, height: 46, size: DIARY.textSize, lineGap: DIARY.lineGap }).replace('<svg ', '<svg width="460" ');
    rows.push(`<div class="row"><div class="name">${def.label}<small>${def.note}${fb ? `<br>補い: ${fb}` : ''}<br>${body ? `大きさ ×${k}（${(DIARY.textSize * k).toFixed(2)}pt）・字間 ${t}（全角の送り ${(DIARY.textSize * k * t).toFixed(2)}pt）` : '表紙の文字用（表紙は枠に合わせるので補正しない）'}</small></div>${svg(face)}${body ? svg(bodyOutlineFace(face, k, t)) : '<div class="col">（補正しない）</div>'}</div>`);
  }
  mkdirSync('artifacts', { recursive: true });
  const head = `<div class="row"><div class="name"></div><div class="col">11pt・補正なし</div><div class="col">11pt・フォントごとに大きさと字間を補正</div></div>`;
  const html = `<meta charset="utf-8"><style>.col{width:460px;font-size:13px;color:#555}body{margin:12px;font-family:sans-serif;color:#222}.row{display:flex;gap:12px;align-items:center;border-bottom:1px solid #ddd;padding:6px 0}.name{width:250px;font-size:15px;font-weight:600}.name small{display:block;font-weight:400;color:#888;font-size:11px;margin-top:2px}</style>${head}${rows.join('')}`;
  writeFileSync('artifacts/font-sheet.html', html);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1220, height: 800 } });
  await page.setContent(html);
  await page.screenshot({ path: 'artifacts/font-sheet.png', fullPage: true });
  await browser.close();
  console.log('artifacts/font-sheet.png');
};
void main();
