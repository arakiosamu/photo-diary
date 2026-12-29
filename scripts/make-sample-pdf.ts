// 見本PDFを作る: npm run sample-pdf
//   artifacts/sample-set{1,2,3}.pdf … 無線綴じ・表紙自動コース。表紙と裏表紙の組み合わせの案ごと（写真は明るさ補正あり）
//   artifacts/sample-saddle.pdf      … 中綴じ・表紙不要コース（補正なし）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { BODY_FONTS, TITLE_FONTS, findFont, type TitleFontDef } from '../src/titleFonts';
import { faceByPostScriptName } from '../src/fontFile';
import jpeg from 'jpeg-js';
import { buildDiaryPdf, type BuildOptions } from '../src/pdf';
import { applyLut, brightenLut, DEFAULT_BRIGHTEN } from '../src/color';
import { COVER_ARTS, COVER_KEYS, COVER_SETS, coverArt } from '../src/coverDesign';
import type { CoverArt } from '../src/coverDesign';
import { sampleEntries, textOfLength } from './sample-data';
import { MAX_GRAPHEMES } from '../src/text';
import { loadEmojiFiles } from './emoji-loader';

const read = (rel: string) => new Uint8Array(readFileSync(new URL(rel, import.meta.url)));
const font = read('../public/fonts/NotoSansJP-Regular.ttf');
const subsetWasm = read('../node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm');
const art = (key: string): CoverArt => coverArt(key, read(`../public/covers/${COVER_ARTS[key].file}`));

const entries = sampleEntries();
const KANA_CHECK = [
  'あいうえお かきくけこ さしすせそ たちつてと なにぬねの はひふへほ まみむめも やゆよ らりるれろ わをん ゐゑ',
  'がぎぐげご ざじずぜぞ だぢづでど ばびぶべぼ ぱぴぷぺぽ ゔ',
  'ぁぃぅぇぉ ゃゅょっ ー、。「」！？・゛゜',
  'カタカナ 漢字 ABC xyz 123 ！',
].join('\n');
mkdirSync('artifacts', { recursive: true });

// ヒラギノ明朝は、この Mac のファイルから読む（リポジトリには入れない。見本PDFは artifacts/ に置くだけで、コミットしない）
const HIRAGINO = '/System/Library/Fonts/ヒラギノ明朝 ProN.ttc';
const fileCache = new Map<string, Uint8Array>();
/** 同じファイルは同じ配列にする（アプリと同じ。本文と表紙で1つの埋め込みを分け合う） */
const fileBytes = (f: string) => {
  if (!fileCache.has(f)) fileCache.set(f, new Uint8Array(readFileSync(`public/fonts/extra/${f}`)));
  return fileCache.get(f)!;
};
let hiraginoFace: Uint8Array | null | undefined;
const cffToEmbed: Uint8Array[] = [];
/** フォントのファイル（OS のフォントは、この Mac にあれば取り出す。なければ undefined で見本を作らない） */
const bytesFor = (def: TitleFontDef): Uint8Array | null | undefined => {
  if (def.system) {
    if (!existsSync(HIRAGINO)) return undefined;
    if (hiraginoFace === undefined) {
      hiraginoFace = faceByPostScriptName(new Uint8Array(readFileSync(HIRAGINO)), def.system.postscript);
      if (hiraginoFace) cffToEmbed.push(hiraginoFace);
    }
    return hiraginoFace ?? undefined;
  }
  return def.file ? fileBytes(def.file) : null;
};
/** 先に補うフォント（かもめ明朝 → しっぽり明朝） */
const fallbackFor = (list: TitleFontDef[], def: TitleFontDef) => {
  const fb = def.fallbackId && !def.system ? findFont(def.fallbackId) : undefined;
  return fb?.file ? fileBytes(fb.file) : null;
};
const MINCHO_IDS = ['shippori', 'bizudp', 'kamome', 'hiragino'];
const MINCHO_TEXTS = [
  'かもめ明朝で書く。2026年12月21日、雨のち晴れ。ABCも123も、しっぽり明朝で補う。',
  '朝から雪。駅までの道で、子どもたちが小さな雪だるまを3つ作っていた。気温は-2℃。',
  'きょうは いちにち しずかな ひ。ほんを よんで、おちゃを のんだ。',
];

// 絵文字の見本: 絵文字を何種類か含む日（ZWJ の組・肌の色・国旗・キーキャップ・FE0F つき。最後の日は絵のない並び＝「〓」）
const EMOJI_TEXTS = [
  'みかん🍊をたべた😀 おいしかった👍🏽',
  'かぞく👨‍👩‍👧で旗🇯🇵をふった。1️⃣ばん❤️',
  '🍊😀👍🏽👨‍👩‍👧🇯🇵1️⃣❤️ 絵文字だけの行と、ABC123 のまじった行。',
  'ねこ🐈‍🍊（絵のない並び）と、ふつうの字。',
];
const EMOJI_FONT_IDS = ['default', 'shippori', 'aiko', 'amayadori', 'cinetime'];

// 文章の多い日の見本: 200字（11pt のまま）・300字・上限の字数（小さくする）・改行の多い日（8.5pt でもあふれる）。絵文字も1つ入れる
const TEXTFIT_TEXTS = [
  textOfLength(200),
  textOfLength(300),
  `${textOfLength(MAX_GRAPHEMES - 1)}🍊`,
  Array.from({ length: 12 }, (_, i) => `${i + 1}行目の文。`).join('\n'),
];
const TEXTFIT_FONT_IDS = ['default', 'shippori', 'aiko', 'amayadori', 'kamome'];

const lut = brightenLut(DEFAULT_BRIGHTEN);
const brighten = async (bytes: Uint8Array) => {
  const img = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 1024 });
  applyLut(img.data, lut);
  return new Uint8Array(jpeg.encode(img, 92).data);
};

const variants = [
  {
    // 見本の30日分（無線綴じ・表紙自動コース・表紙E／裏表紙D・明るさ補正あり）
    file: 'artifacts/sample-30days.pdf',
    label: '見本30日分',
    binding: 'perfect' as const,
    covers: true,
    coverArt: { front: art('E'), back: art('D') },
    transformPhoto: brighten,
    entries: sampleEntries(30),
    title: '写真日記 2026年12月〜2027年1月',
  },
  {
    // あふれの確かめ用: 改行の多い日（枠は8行まで）。書き出し前のチェックで知らせ、入る行までだけ描く
    file: 'artifacts/sample-overflow.pdf',
    label: 'あふれる日（確かめ用）',
    binding: 'saddle' as const,
    covers: false,
    coverArt: undefined,
    transformPhoto: undefined,
    entries: [
      { date: '2026-12-10', text: Array.from({ length: 8 }, (_, i) => `${i + 1}行目。`).join('\n') },
      { date: '2026-12-11', text: Array.from({ length: 12 }, (_, i) => `${i + 1}行目。`).join('\n') },
    ],
  },
  ...COVER_SETS.map((set) => ({
    file: `artifacts/sample-set${set.id}.pdf`,
    label: set.label,
    binding: 'perfect' as const,
    covers: true,
    coverArt: { front: art(set.front), back: art(set.back) },
    transformPhoto: brighten,
  })),
  {
    // 自動チェックの警告を確かめる用: 画面用の小さい素材（480x630px）を表紙に使う
    file: 'artifacts/sample-lowres.pdf',
    label: '低解像度の表紙（警告の確認用）',
    binding: 'perfect' as const,
    covers: true,
    coverArt: {
      front: coverArt('B', read('../assets/web/sozai_B_480.jpg')),
      back: coverArt('C', read('../assets/web/sozai_C_480.jpg')),
    },
    transformPhoto: undefined,
  },
  // 素材ごとの見本: 同じ素材を表紙と裏表紙の両方に使い、文字の置き方を確かめる
  ...COVER_KEYS.map((key) => ({
    file: `artifacts/cover-${key}.pdf`,
    label: `素材${key}を表紙・裏表紙に`,
    binding: 'perfect' as const,
    covers: true,
    coverArt: { front: art(key), back: art(key) },
    transformPhoto: undefined,
  })),
  // 明朝体の見本: フォントごとに3日分（漢字と数字の混じった文。表紙の文字も同じフォント）
  ...BODY_FONTS.filter((f) => MINCHO_IDS.includes(f.id) && bytesFor(f) !== undefined).map((f) => ({
    file: `artifacts/sample-mincho-${f.id}.pdf`,
    label: `明朝体: ${f.label}`,
    binding: 'saddle' as const,
    covers: true,
    coverArt: { front: art('E'), back: art('D') },
    transformPhoto: undefined,
    title: `${f.label}の写真日記 2026`,
    entries: entries.slice(0, 3).map((e, i) => ({ ...e, text: MINCHO_TEXTS[i] })),
    bodyFontBytes: bytesFor(f),
    bodyFontId: f.id,
    bodyFontFallback: fallbackFor(BODY_FONTS, f),
    titleFontBytes: bytesFor(TITLE_FONTS.find((t) => t.id === f.id)!),
    titleFontFallback: fallbackFor(TITLE_FONTS, f),
  })),
  // 本文のフォントごとの見本（表紙なし・中綴じ）
  ...BODY_FONTS.filter((f) => bytesFor(f) !== undefined).map((f) => ({
    file: `artifacts/body-${f.id}.pdf`,
    label: `本文のフォント: ${f.label}`,
    binding: 'saddle' as const,
    covers: false,
    coverArt: undefined,
    transformPhoto: undefined,
    bodyFontBytes: bytesFor(f),
    bodyFontId: f.id,
    bodyFontFallback: fallbackFor(BODY_FONTS, f),
    bodyLegacy: f.legacy
      ? { map: f.legacy.map, extra: f.legacy.extra ? { bytes: new Uint8Array(readFileSync(`public/fonts/extra/${f.legacy.extra.file}`)), map: f.legacy.extra.map } : undefined }
      : null,
    // かなを全部並べた日（古い Mac のかなフォントの対応表の確かめ用）
    extraEntries: [{ date: '2026-12-17', text: KANA_CHECK }],
  })),
  // 表紙のフォントごとの見本（案1）
  ...TITLE_FONTS.filter((f) => bytesFor(f) !== undefined).map((f) => ({
    file: `artifacts/font-${f.id}.pdf`,
    label: `表紙のフォント: ${f.label}`,
    binding: 'perfect' as const,
    covers: true,
    coverArt: { front: art('E'), back: art('D') },
    transformPhoto: undefined,
    title: 'まいにちの写真日記 2026',
    titleFontBytes: bytesFor(f),
    titleFontFallback: fallbackFor(TITLE_FONTS, f),
  })),
  {
    // 日ごとの文章のフォント: 7日それぞれ別のフォント（本の本文フォントはデフォルト＝Noto Sans JP）
    file: 'artifacts/sample-dayfont.pdf',
    label: '日ごとのフォント',
    binding: 'saddle' as const,
    covers: false,
    coverArt: undefined,
    transformPhoto: undefined,
    entries: entries.map((e, i) => ({ ...e, text: 'きょうは あさから ゆきが ふった。駅まで歩いて、雪だるまを見た。', font: BODY_FONTS.filter((d) => !d.system)[i % (BODY_FONTS.length - 1)].id })),
    dayFonts: Object.fromEntries(BODY_FONTS.filter((d) => !d.system).map((d) => [d.id, {
      bytes: d.file ? new Uint8Array(readFileSync(`public/fonts/extra/${d.file}`)) : null,
      fallback: fallbackFor(BODY_FONTS, d),
      legacy: d.legacy ? { map: d.legacy.map, extra: d.legacy.extra ? { bytes: new Uint8Array(readFileSync(`public/fonts/extra/${d.legacy.extra.file}`)), map: d.legacy.extra.map } : undefined } : null,
    }])),
  },
  // 絵文字の見本（本文のフォントごと。表紙なし・中綴じ）
  ...BODY_FONTS.filter((f) => EMOJI_FONT_IDS.includes(f.id) && bytesFor(f) !== undefined).map((f) => ({
    file: `artifacts/sample-emoji-${f.id}.pdf`,
    label: `絵文字: ${f.label}`,
    binding: 'saddle' as const,
    covers: false,
    coverArt: undefined,
    transformPhoto: undefined,
    entries: entries.slice(0, EMOJI_TEXTS.length).map((e, i) => ({ ...e, text: EMOJI_TEXTS[i] })),
    bodyFontBytes: bytesFor(f),
    bodyFontId: f.id,
    bodyFontFallback: fallbackFor(BODY_FONTS, f),
    bodyLegacy: f.legacy
      ? { map: f.legacy.map, extra: f.legacy.extra ? { bytes: new Uint8Array(readFileSync(`public/fonts/extra/${f.legacy.extra.file}`)), map: f.legacy.extra.map } : undefined }
      : null,
  })),
  // 文章の多い日の見本（本文のフォントごと。表紙なし・中綴じ）
  ...BODY_FONTS.filter((f) => TEXTFIT_FONT_IDS.includes(f.id)).map((f) => ({
    file: `artifacts/sample-textfit-${f.id}.pdf`,
    label: `文章の多い日: ${f.label}`,
    binding: 'saddle' as const,
    covers: false,
    coverArt: undefined,
    transformPhoto: undefined,
    entries: entries.slice(0, TEXTFIT_TEXTS.length).map((e, i) => ({ ...e, text: TEXTFIT_TEXTS[i] })),
    bodyFontBytes: bytesFor(f),
    bodyFontId: f.id,
    bodyFontFallback: fallbackFor(BODY_FONTS, f),
    bodyLegacy: f.legacy
      ? { map: f.legacy.map, extra: f.legacy.extra ? { bytes: new Uint8Array(readFileSync(`public/fonts/extra/${f.legacy.extra.file}`)), map: f.legacy.extra.map } : undefined }
      : null,
  })),
  { file: 'artifacts/sample-saddle.pdf', label: '中綴じ・表紙なし', binding: 'saddle' as const, covers: false, coverArt: undefined, transformPhoto: undefined },
];
for (const v of variants) {
  const { bytes, plan, report } = await buildDiaryPdf({
    entries: [...((v as { entries?: typeof entries }).entries ?? entries), ...((v as { extraEntries?: typeof entries }).extraEntries ?? [])],
    binding: v.binding,
    covers: v.covers,
    title: (v as { title?: string }).title ?? '写真日記 2026年12月',
    titleFontBytes: (v as { titleFontBytes?: Uint8Array | null }).titleFontBytes ?? null,
    titleFontFallback: (v as { titleFontFallback?: Uint8Array | null }).titleFontFallback ?? null,
    bodyFontBytes: (v as { bodyFontBytes?: Uint8Array | null }).bodyFontBytes ?? null,
    bodyFontId: (v as { bodyFontId?: string }).bodyFontId,
    bodyFontFallback: (v as { bodyFontFallback?: Uint8Array | null }).bodyFontFallback ?? null,
    embedCff: cffToEmbed,
    bodyLegacy: (v as { bodyLegacy?: BuildOptions['bodyLegacy'] }).bodyLegacy ?? null,
    dayFonts: (v as { dayFonts?: BuildOptions['dayFonts'] }).dayFonts,
    from: ((v as { entries?: typeof entries }).entries ?? entries)[0].date,
    to: ((v as { entries?: typeof entries }).entries ?? entries).at(-1)!.date,
    folio: true,
    fontBytes: font,
    subsetWasm,
    loadEmoji: loadEmojiFiles,
    transformPhoto: v.transformPhoto,
    coverArt: v.coverArt,
  });
  writeFileSync(v.file, bytes);
  console.log(`${v.file}（${v.label}）: ${plan.totalPages}ページ（日記${plan.diaryPages}、白紙${plan.blankPages}、本文${plan.bodyPages}）${(bytes.length / 1e6).toFixed(1)}MB、印刷面積率 平均${(report.areaRatio * 100).toFixed(1)}%${report.emojiImages ? `、絵文字の絵${report.emojiImages}個` : ''}${report.missingEmoji.length ? `、〓にした絵文字: ${report.missingEmoji.map((m) => m.chars.join('')).join(' ')}` : ''}${report.overflow.length ? `、あふれ: ${report.overflow.map((o) => `${o.date}（${o.lines}/${o.maxLines}行）`).join(' ')}` : ''}`);
}
