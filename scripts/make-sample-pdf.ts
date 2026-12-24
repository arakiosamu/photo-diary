// 見本PDFを作る: npm run sample-pdf
//   artifacts/sample-set{1,2,3}.pdf … 無線綴じ・表紙自動コース。表紙と裏表紙の組み合わせの案ごと（写真は明るさ補正あり）
//   artifacts/sample-saddle.pdf      … 中綴じ・表紙不要コース（補正なし）
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { BODY_FONTS, TITLE_FONTS } from '../src/titleFonts';
import jpeg from 'jpeg-js';
import { buildDiaryPdf, type BuildOptions } from '../src/pdf';
import { applyLut, brightenLut, DEFAULT_BRIGHTEN } from '../src/color';
import { COVER_ARTS, COVER_KEYS, COVER_SETS, coverArt } from '../src/coverDesign';
import type { CoverArt } from '../src/coverDesign';
import { sampleEntries } from './sample-data';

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

const lut = brightenLut(DEFAULT_BRIGHTEN);
const brighten = async (bytes: Uint8Array) => {
  const img = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 1024 });
  applyLut(img.data, lut);
  return new Uint8Array(jpeg.encode(img, 92).data);
};

const variants = [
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
  // 本文のフォントごとの見本（表紙なし・中綴じ）
  ...BODY_FONTS.map((f) => ({
    file: `artifacts/body-${f.id}.pdf`,
    label: `本文のフォント: ${f.label}`,
    binding: 'saddle' as const,
    covers: false,
    coverArt: undefined,
    transformPhoto: undefined,
    bodyFontBytes: f.file ? new Uint8Array(readFileSync(`public/fonts/extra/${f.file}`)) : null,
    bodyLegacy: f.legacy
      ? { map: f.legacy.map, extra: f.legacy.extra ? { bytes: new Uint8Array(readFileSync(`public/fonts/extra/${f.legacy.extra.file}`)), map: f.legacy.extra.map } : undefined }
      : null,
    // かなを全部並べた日（古い Mac のかなフォントの対応表の確かめ用）
    extraEntries: [{ date: '2026-12-17', text: KANA_CHECK }],
  })),
  // 表紙のフォントごとの見本（案1）
  ...TITLE_FONTS.map((f) => ({
    file: `artifacts/font-${f.id}.pdf`,
    label: `表紙のフォント: ${f.label}`,
    binding: 'perfect' as const,
    covers: true,
    coverArt: { front: art('E'), back: art('D') },
    transformPhoto: undefined,
    title: 'まいにちの写真日記 2026',
    titleFontBytes: f.file ? new Uint8Array(readFileSync(`public/fonts/extra/${f.file}`)) : null,
  })),
  { file: 'artifacts/sample-saddle.pdf', label: '中綴じ・表紙なし', binding: 'saddle' as const, covers: false, coverArt: undefined, transformPhoto: undefined },
];
for (const v of variants) {
  const { bytes, plan } = await buildDiaryPdf({
    entries: [...entries, ...((v as { extraEntries?: typeof entries }).extraEntries ?? [])],
    binding: v.binding,
    covers: v.covers,
    title: (v as { title?: string }).title ?? '写真日記 2026年12月',
    titleFontBytes: (v as { titleFontBytes?: Uint8Array | null }).titleFontBytes ?? null,
    bodyFontBytes: (v as { bodyFontBytes?: Uint8Array | null }).bodyFontBytes ?? null,
    bodyLegacy: (v as { bodyLegacy?: BuildOptions['bodyLegacy'] }).bodyLegacy ?? null,
    from: entries[0].date,
    to: entries[entries.length - 1].date,
    folio: true,
    fontBytes: font,
    subsetWasm,
    transformPhoto: v.transformPhoto,
    coverArt: v.coverArt,
  });
  writeFileSync(v.file, bytes);
  console.log(`${v.file}（${v.label}）: ${plan.totalPages}ページ（日記${plan.diaryPages}、白紙${plan.blankPages}、本文${plan.bodyPages}）${(bytes.length / 1e6).toFixed(1)}MB`);
}
