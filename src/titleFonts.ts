import type { LegacyMapId } from './legacyKana';

/**
 * 表紙・裏表紙のタイトルと期間、日記の本文と日付に使うフォントの候補。
 *
 * フォントファイルは public/fonts/extra/ にあり、選んだものだけを読み込む。読み込む順:
 *   1. Google ドライブの「写真日記」フォルダに保存したフォント（画面でファイルを選ぶと保存される）
 *   2. config.json の titleFonts.<id>（URL）。なければ fontBaseUrl（既定 ./fonts/extra/）＋ file
 * 「OSのフォント」はブラウザから OS のフォントファイルを読めないので、PDF では Noto Sans JP を使う。
 * フォントにない字（漢字・数字など）は、1文字ずつ Noto Sans JP で補う（大きさとベースラインを合わせる）。
 * PDF では選んだフォントの字はアウトラインにして描く（src/textface.ts）。TrueType で埋め込みが許されるもの（明朝体）は、使った字だけを埋め込む。
 */
export interface TitleFontDef {
  id: string;
  label: string;
  /** 既定の置き場所（public/fonts/extra/）でのファイル名（null は OS のフォント＝ Noto Sans JP） */
  file: string | null;
  /** ない字を補うフォント（今は Noto Sans JP だけ） */
  fallback?: 'noto';
  /**
   * ない字を先に補うフォントの id（findFont で引く。FALLBACK_FONTS のものでもよい）。そこにもない字は Noto Sans JP で補う。
   * 漢字のないフォントを、見た目の近い漢字入りのフォントで補うため（かもめ明朝 → しっぽり明朝、クッキー → もちポップ など）
   */
  fallbackId?: string;
  /**
   * OS に入っているフォント（ヒラギノ明朝）。ファイルはリポジトリに入れない。
   * 画面は CSS の family で描き（入っていない端末では fallbackId のフォント）、PDF は Mac の Chrome で
   * Local Font Access API（queryLocalFonts）から postscript の書体を読んで、使った字だけ埋め込む
   */
  system?: { family: string; postscript: string };
  note: string;
  /**
   * 古い Mac の1バイトのかなフォント（かなが英数字の位置にある）。描くときに対応表（src/legacyKana.ts）で
   * かなをそのフォントの文字コードに置き換える。extra は2つ目のファイル（SAKURA の英字など）で、
   * file の表にない字はこちらで描く。
   */
  legacy?: { map: LegacyMapId; extra?: { id: string; label: string; file: string; map: LegacyMapId } };
}

/** 丸ゴシックと手書き風（本文とタイトルの両方で選べる。ほかのフォントの漢字を補うのにも使う） */
const ROUND_FONTS: TitleFontDef[] = [
  { id: 'zenmaru', label: 'Zen丸ゴシック', file: 'ZenMaruGothic-Medium.ttf', note: 'やさしく上品な丸ゴシック' },
  { id: 'hachimaru', label: 'はちまるポップ', file: 'HachiMaruPop-Regular.ttf', note: '丸文字の手書き風。いちばんかわいい' },
  { id: 'yusei', label: '油性マジック', file: 'YuseiMagic-Regular.ttf', note: 'マジックで書いたような、手作り感のある字' },
];

/**
 * 漢字などを補うためだけのフォント（一覧には出さない）。漢字のないフォントの fallbackId から使う。
 * そのフォントと太さ・丸み・手書き感の近いものを選んである（README の表）
 */
export const FALLBACK_FONTS: TitleFontDef[] = [
  { id: 'mochiy', label: 'もちポップ', file: 'MochiyPopOne-Regular.ttf', note: '' },
  { id: 'klee', label: 'Klee One', file: 'KleeOne-Regular.ttf', note: '' },
];

/** 明朝体（本文とタイトルの両方で選べる） */
const MINCHO_FONTS: TitleFontDef[] = [
  { id: 'shippori', label: 'しっぽり明朝', file: 'ShipporiMincho-Regular.ttf', note: 'やわらかく古風な明朝' },
  { id: 'bizudp', label: 'BIZ UDP明朝', file: 'BIZUDPMincho-Regular.ttf', note: 'すっきり読みやすい明朝' },
  { id: 'kamome', label: 'かもめ明朝', file: 'KamomeMincho-Free.ttf', fallbackId: 'shippori', note: 'かなは手書き風、漢字と数字はしっぽり明朝' },
  {
    id: 'hiragino', label: 'ヒラギノ明朝', file: null, fallbackId: 'shippori',
    system: { family: 'Hiragino Mincho ProN', postscript: 'HiraMinProN-W3' },
    note: '端正で品のある、本や雑誌でおなじみの明朝',
  },
];

export const TITLE_FONTS: TitleFontDef[] = [
  { id: 'os', label: 'OSのフォント', file: null, note: 'ふつうのゴシック（PDFはNoto Sans JP）' },
  { id: 'asago', label: 'あさご本丸ゴシック', file: 'asago-honmaru-gothic.otf', note: '丸みのある、やわらかく親しみやすいゴシック' },
  { id: 'cookie', label: 'クッキーあんどクリーム', file: 'CookieandCream-U.otf', fallbackId: 'mochiy', note: 'ころんと丸い、ポップな手書き風。漢字はもちポップ' },
  { id: 'kohaku', label: 'こはくとう', file: 'Kohakutou-U.otf', fallbackId: 'yusei', note: '筆で書いたような強弱のある、レトロなかな。漢字と数字は油性マジック' },
  ...ROUND_FONTS,
  ...MINCHO_FONTS,
];

export const DEFAULT_TITLE_FONT = 'os';

/**
 * 日記の本文と日付のフォントの候補。
 * フォントを足すには、ファイルを public/fonts/extra/ に置き、ここに1行足す（表示名・ファイル・補うフォント・説明）。
 * 足す前に `npx tsx scripts/check-font-cmap.ts <ファイル>` で、かなが Unicode の位置にあるか確かめる。
 * 例: { id: 'example', label: '例のフォント', file: 'Example.otf', fallback: 'noto', note: 'かな・英数字のみ。漢字は Noto Sans JP で補う' },
 * かなが英数字の位置にある古い Mac のフォントは、src/legacyKana.ts に対応表を足して legacy に書く。
 */
export const BODY_FONTS: TitleFontDef[] = [
  { id: 'default', label: 'デフォルト', file: null, note: 'ふつうのゴシック（Noto Sans JP）' },
  { id: 'flop', label: 'フロップデザインフォント', file: 'flop-design-web.otf', fallbackId: 'zenmaru', note: '線の端が丸い、素直でやさしい手書き風。漢字と句読点はZen丸ゴシック' },
  { id: 'aiko', label: 'Aiko', file: 'AikoWeb.otf', fallbackId: 'hachimaru', note: '細くかろやかな手書き風。漢字と句読点ははちまるポップ' },
  { id: 'cookieB', label: 'クッキーあんどクリーム B', file: 'CookieandCream-B.otf', fallbackId: 'mochiy', note: 'ころんと太い、元気な手書き風。漢字はもちポップ' },
  { id: 'amayadori', label: 'AMAYADORI', file: 'AMAYA48.TTF', legacy: { map: 'amayadori' }, fallbackId: 'zenmaru', note: '太い縦線と細い横線の、レトロでおしゃれなかな。かな以外はZen丸ゴシック' },
  { id: 'cinetime', label: 'CinemaTime', file: 'CINETIME.TTF', legacy: { map: 'cinetime' }, fallbackId: 'klee', note: '細い直線の、映画の字幕のようなレトロなかな。かな以外はKlee One' },
  {
    id: 'sakura', label: 'SAKURA', file: 'SAKURAh.TTF',
    legacy: { map: 'sakuraKana', extra: { id: 'sakuraAlp', label: 'SAKURA（英字）', file: 'SAKURA.TTF', map: 'sakuraAlp' } },
    fallbackId: 'mochiy',
    note: '太く丸い線の、ポップで元気なかなと英字。カタカナ・漢字はもちポップ',
  },
  ...ROUND_FONTS,
  ...MINCHO_FONTS,
];

/** id からフォントの定義を引く（本文・タイトル・補うためだけのフォントのどれでも） */
export function findFont(id: string): TitleFontDef | undefined {
  return BODY_FONTS.find((f) => f.id === id) ?? TITLE_FONTS.find((f) => f.id === id) ?? FALLBACK_FONTS.find((f) => f.id === id);
}

export const DEFAULT_BODY_FONT = 'default';

export interface FontSources {
  fontBaseUrl?: string;
  titleFonts?: Record<string, string>;
}

/** URL で読む時の場所。 */
export function titleFontUrl(def: TitleFontDef, src: FontSources = {}): string | null {
  if (!def.file) return null;
  const override = src.titleFonts?.[def.id];
  if (override) return override;
  const base = src.fontBaseUrl ?? './fonts/extra/';
  return base.replace(/\/?$/, '/') + encodeURIComponent(def.file);
}
