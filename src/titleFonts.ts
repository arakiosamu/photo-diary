/**
 * 表紙・裏表紙のタイトルと期間、日記の本文と日付に使うフォントの候補。
 *
 * フォントファイルは public/fonts/extra/ にあり、選んだものだけを読み込む。読み込む順:
 *   1. Google ドライブの「写真日記」フォルダに保存したフォント（画面でファイルを選ぶと保存される）
 *   2. config.json の titleFonts.<id>（URL）。なければ fontBaseUrl（既定 ./fonts/extra/）＋ file
 * 「OSのフォント」はブラウザから OS のフォントファイルを読めないので、PDF では Noto Sans JP を使う。
 * フォントにない字（漢字・数字など）は、1文字ずつ Noto Sans JP で補う（大きさとベースラインを合わせる）。
 * PDF では選んだフォントの字はアウトラインにして描く（src/textface.ts）。
 */
export interface TitleFontDef {
  id: string;
  label: string;
  /** 既定の置き場所（public/fonts/extra/）でのファイル名（null は OS のフォント＝ Noto Sans JP） */
  file: string | null;
  /** ない字を補うフォント（今は Noto Sans JP だけ） */
  fallback?: 'noto';
  note: string;
}

export const TITLE_FONTS: TitleFontDef[] = [
  { id: 'os', label: 'OSのフォント', file: null, note: 'PDF では Noto Sans JP（Android の標準の日本語フォントとほぼ同じ見た目）' },
  { id: 'asago', label: 'あさご本丸ゴシック', file: 'asago-honmaru-gothic.otf', note: '丸ゴシック。漢字あり' },
  { id: 'cookie', label: 'クッキーあんどクリーム', file: 'CookieandCream-U.otf', note: 'かな・英数字のみ。漢字は Noto Sans JP で補う' },
  { id: 'kohaku', label: 'こはくとう', file: 'Kohakutou-U.otf', note: 'かな・英字のみ。漢字と数字は Noto Sans JP で補う' },
];

export const DEFAULT_TITLE_FONT = 'os';

/**
 * 日記の本文と日付のフォントの候補。
 * フォントを足すには、ファイルを public/fonts/extra/ に置き、ここに1行足す（表示名・ファイル・補うフォント・説明）。
 * 足す前に `npx tsx scripts/check-font-cmap.ts <ファイル>` で、かなが Unicode の位置にあるか確かめる。
 * 例: { id: 'amayadori', label: 'AMAYADORI', file: 'AMAYADORI.otf', fallback: 'noto', note: 'かな・英数字のみ。漢字は Noto Sans JP で補う' },
 */
export const BODY_FONTS: TitleFontDef[] = [
  { id: 'default', label: 'デフォルト', file: null, note: 'PDF では Noto Sans JP' },
  { id: 'flop', label: 'フロップデザインフォント', file: 'flop-design-web.otf', note: '手書き風。漢字6720字。ない漢字は Noto Sans JP で補う' },
  { id: 'aiko', label: 'Aiko', file: 'AikoWeb.otf', note: 'かなと英数字のみ。漢字・句読点・かぎかっこは Noto Sans JP で補う' },
  { id: 'cookieB', label: 'クッキーあんどクリーム B', file: 'CookieandCream-B.otf', note: 'かな・英数字・句読点のみ。漢字とかぎかっこは Noto Sans JP で補う' },
];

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
