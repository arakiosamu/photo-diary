// フォントごとの見た目の大きさをそろえる倍率を測る: npm run font-sizes
//   src/fontSizes.ts … 本文のフォントの id ごとの倍率（Noto Sans JP の字と同じ見た目の高さになる大きさ ÷ 基準の大きさ）
// 代表的なかな・漢字・英数字を、画面・PDF と同じ描き方（補う字も同じ）で描き、字の輪郭の高さ（5割）・字の送り（3割）・
// 英数字の高さ（2割）を Noto Sans JP と比べる。範囲は 9〜12.5pt 相当で、外れるものは端にそろえる。
// 字間（t。全角の字を入れる箱の幅を、字の大きさの何倍にするか）: かな（7割）・漢字（3割）の輪郭の幅の平均に、
// 本に近いフォント（Noto Sans JP・しっぽり明朝・Zen丸ゴシック・はちまるポップ）の字と字のすき間を足した幅。
// 本に近いフォントと、0.95 以上のフォントは 1（ベタ組み）にし、0.8 より狭くはしない。
// ヒラギノ明朝は、この Mac にファイルがある時だけ測る（なければ前の値のまま）。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { BODY_FONTS, findFont, type TitleFontDef } from '../src/titleFonts';
import { openBodyOutline } from '../src/bodyFont';
import { openOutlineFont } from '../src/hbfont';
import { bodyOutlineFace, outlineFace, wrapLikePdf, type OutlineFace } from '../src/svgText';
import { graphemeCount } from '../src/text';
import { fallbackFit, type OutlineFont } from '../src/textface';
import { faceByPostScriptName } from '../src/fontFile';
import { FONT_SIZE_ADJUST, FONT_TRACKING } from '../src/fontSizes';
import { DIARY } from '../src/layout';

const rd = (p: string) => new Uint8Array(readFileSync(p));
const fontFile = (f: string) => rd(`public/fonts/extra/${f}`);
const HIRAGINO = '/System/Library/Fonts/ヒラギノ明朝 ProN.ttc';
export const SAMPLE_KANA = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん';
export const SAMPLE_KANJI = '日月年雪空見駅歩今朝夜晴雨花書';
const SAMPLE_ALNUM = '0123456789ABCabc';
const SAMPLE_SENTENCE = '2026年12月26日、雪の日。駅まで歩いて、ABCの看板を見た。';
const MIN = 9 / DIARY.textSize;
const MAX = 12.5 / DIARY.textSize;

/** 字の輪郭の高さの平均（1em に対する割合） */
function visualHeight(face: OutlineFace, text: string): number {
  const size = 100;
  let sum = 0;
  let n = 0;
  for (const ch of text) {
    for (const g of face.layout(ch, size)) {
      const b = g.glyph.bbox;
      const h = (b.maxY - b.minY) * g.scale;
      if (h > 0) { sum += h; n++; }
    }
  }
  return n ? sum / n / size : 0;
}

/** 字の輪郭の幅の平均（1em に対する割合） */
function inkWidth(face: OutlineFace, text: string): number {
  let sum = 0;
  let n = 0;
  for (const ch of text) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const g of face.layout(ch, 1)) {
      const b = g.glyph.bbox;
      if (b.maxX > b.minX) { lo = Math.min(lo, g.x + b.minX * g.scale); hi = Math.max(hi, g.x + b.maxX * g.scale); }
    }
    if (hi > lo) { sum += hi - lo; n++; }
  }
  return n ? sum / n : 0;
}
const textInk = (face: OutlineFace) => 0.7 * inkWidth(face, SAMPLE_KANA) + 0.3 * inkWidth(face, SAMPLE_KANJI);
const BOOK_LIKE = ['default', 'shippori', 'zenmaru', 'hachimaru'];

const main = async () => {
  const noto = await openOutlineFont(rd('public/fonts/NotoSansJP-Regular.ttf'));
  const faces = new Map<string, { face: OutlineFace; font: OutlineFont | null }>();
  const faceOf = async (def: TitleFontDef): Promise<{ face: OutlineFace; font: OutlineFont | null }> => {
    const got = faces.get(def.id);
    if (got) return got;
    let font: OutlineFont | null = null;
    if (def.system) {
      if (existsSync(HIRAGINO)) font = await openOutlineFont(faceByPostScriptName(rd(HIRAGINO), def.system.postscript)!);
    } else if (def.file) {
      const ex = def.legacy?.extra;
      font = await openBodyOutline(fontFile(def.file), def.legacy ? { map: def.legacy.map, extra: ex ? { bytes: fontFile(ex.file), map: ex.map } : undefined } : null);
    }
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
  const notoFace = outlineFace(null, noto);
  const ref = visualHeight(notoFace, SAMPLE_KANA + SAMPLE_KANJI);
  const alnumRef = visualHeight(notoFace, SAMPLE_ALNUM);
  const out: Record<string, number> = {};
  const rows: string[] = [];
  const seen = new Set<string>();
  // 本文のフォントだけ（表紙の文字は枠に合わせて大きさを決めるので、倍率を掛けない）
  for (const def of BODY_FONTS) {
    if (seen.has(def.id)) continue;
    seen.add(def.id);
    if (def.system && !existsSync(HIRAGINO)) { if (FONT_SIZE_ADJUST[def.id]) out[def.id] = FONT_SIZE_ADJUST[def.id]; continue; }
    const { face, font } = await faceOf(def);
    const kana = visualHeight(face, SAMPLE_KANA);
    const kanji = visualHeight(face, SAMPLE_KANJI);
    // 見た目の大きさ: 字の輪郭の高さ（5割）・字の送り（3割）・英数字の高さ（2割）を、Noto Sans JP と比べる
    const hRatio = ref / visualHeight(face, SAMPLE_KANA + SAMPLE_KANJI);
    const advRatio = notoFace.width(SAMPLE_SENTENCE, 100) / face.width(SAMPLE_SENTENCE, 100);
    const alnumRatio = alnumRef / visualHeight(face, SAMPLE_ALNUM);
    const raw = hRatio ** 0.5 * advRatio ** 0.3 * alnumRatio ** 0.2;
    const k = Math.floor(Math.min(MAX, Math.max(MIN, raw)) * 100) / 100;
    out[def.id] = k;
    const fb = def.fallbackId && !def.system ? findFont(def.fallbackId) : undefined;
    const fit = fb && font ? fallbackFit(font, (await faceOf(fb)).font!) : null;
    rows.push(`| ${def.label} | ${kana.toFixed(3)} | ${kanji.toFixed(3)} | ${hRatio.toFixed(3)} | ${advRatio.toFixed(3)} | ${alnumRatio.toFixed(3)} | ${(DIARY.textSize * raw).toFixed(2)}pt | ×${k}（${(DIARY.textSize * k).toFixed(2)}pt）${raw > MAX ? ' 上限' : raw < MIN ? ' 下限' : ''} | ${fit ? `${findFont(def.fallbackId!)!.label} ×${fit.scale.toFixed(2)}` : ''} |`);
  }
  // 字間: 本に近いフォントの、字と字のすき間（基準の大きさに対する割合）
  const gaps: number[] = [];
  for (const id of BOOK_LIKE) gaps.push(out[id] * (1 - textInk(faces.get(id)!.face)));
  const gap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const track: Record<string, number> = {};
  const trackRows: string[] = [];
  for (const def of BODY_FONTS) {
    const f = faces.get(def.id);
    if (!f || !out[def.id]) { if (FONT_TRACKING[def.id]) track[def.id] = FONT_TRACKING[def.id]; continue; }
    const ink = textInk(f.face);
    const raw = ink + gap / out[def.id];
    const t = raw >= 0.95 || BOOK_LIKE.includes(def.id) ? 1 : Math.round(Math.max(0.8, raw) * 100) / 100;
    track[def.id] = t;
    trackRows.push(`| ${def.label} | ${ink.toFixed(3)} | ${raw.toFixed(3)} | ${t}（${(DIARY.textSize * out[def.id] * t).toFixed(2)}pt） |`);
  }
  console.log(`字間（本に近いフォントのすき間 ${gap.toFixed(3)}em）\n| フォント | 輪郭の幅 | 測った t | 採用（全角の送り） |\n|---|---|---|---|\n${trackRows.join('\n')}\n`);
  // 200字の文（改行 0〜3つ）が、新しい大きさで8行に収まるか
  const paras = [
    '今日は朝から雪が降っていて、駅までの道がまっ白だった。子どもたちが小さな雪だるまを三つ作っていて、通りかかった人がみんな笑顔になっていた。',
    '早く寝よう。',
    '昼は近所のパン屋さんで、焼きたてのクロワッサンとあたたかいスープを買った。店の人が「今年もあと少しですね」と言った。',
    '夜はこたつで本を読み、みかんを2つ食べた。明日は晴れるらしいので、朝のうちに洗濯をして、午後は図書館まで歩いてみようと思う。帰りに八百屋さんで大根と白菜を買う予定。',
  ];
  const textWith = (n: number) => {
    let t = paras.map((p, i) => (i > 0 && i <= n ? '\n' : '') + p).join('');
    while (graphemeCount(t) > 200) t = t.slice(0, -1);
    return t;
  };
  const fit8: string[] = [];
  for (const def of BODY_FONTS) {
    const f = faces.get(def.id);
    if (!out[def.id] || !f) continue;
    const cells = [0, 1, 2, 3].map((n) => {
      const before = wrapLikePdf(textWith(n), f.face);
      const after = wrapLikePdf(textWith(n), bodyOutlineFace(f.face, out[def.id], track[def.id] ?? 1));
      const cell = (r: typeof after) => `${r.lines.length}${r.size < DIARY.textSize ? `（${r.size}pt）` : ''}`;
      return `${cell(before)}→${cell(after)}${after.overflow ? '✗' : ''}`;
    });
    fit8.push(`| ${def.label} | ${cells.join(' | ')} |`);
  }
  console.log(`200字の文の行数（補正なし→大きさと字間の補正あり。11ptで8行に入らない時は小さくした大きさ、✗は8.5ptでもあふれ）\n| フォント | 改行なし | 改行1つ | 改行2つ | 改行3つ |\n|---|---|---|---|---|\n${fit8.join('\n')}\n`);
  console.log(`| フォント | かなの高さ | 漢字の高さ | 高さの比 | 送りの比 | 英数字の比 | 測った大きさ | 採用 | 補い先と、補う字の倍率 |\n|---|---|---|---|---|---|---|---|---|\n${rows.join('\n')}`);
  const body = Object.entries(out).map(([id, k]) => `  ${JSON.stringify(id)}: ${k},`).join('\n');
  const trackBody = Object.entries(track).map(([id, t]) => `  ${JSON.stringify(id)}: ${t},`).join('\n');
  writeFileSync(
    new URL('../src/fontSizes.ts', import.meta.url),
    `// npm run font-sizes で作るファイル（手で直さない）。\n// フォントの id ごとの、見た目の大きさを Noto Sans JP にそろえる倍率（本文の基準の大きさに掛ける）。\n// 字の輪郭の高さ・字の送り・英数字の高さで比べる（scripts/measure-font-sizes.ts）。範囲は 9〜12.5pt 相当（基準 ${DIARY.textSize}pt）\nexport const FONT_SIZE_ADJUST: Record<string, number> = {\n${body}\n};\n\n/** フォントの倍率（ないフォントは 1） */\nexport function sizeAdjust(id: string | null | undefined): number {\n  return (id && FONT_SIZE_ADJUST[id]) || 1;\n}\n\n// フォントの id ごとの字間（全角の字を入れる箱の幅 ÷ 補正後の字の大きさ。src/spacing.ts）。\n// 本に近いフォントと字と字のすき間が同じになる幅（本に近いフォントと 0.95 以上は 1、0.8 より狭くしない）\nexport const FONT_TRACKING: Record<string, number> = {\n${trackBody}\n};\n\n/** フォントの字間（ないフォントは 1） */\nexport function trackingOf(id: string | null | undefined): number {\n  return (id && FONT_TRACKING[id]) || 1;\n}\n`,
  );
};
void main();
