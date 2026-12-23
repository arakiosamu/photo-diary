/**
 * 公開フォルダの config.json の読み込み（なくてもよい。ビルドし直さずに差し替えられる）。
 * 中継（Apps Script）の URL と合言葉は、ここにもリポジトリにも書かない。画面で入れて端末に保存する（src/relay.ts）。
 */
import type { FontSources } from './titleFonts';

export type AppConfig = FontSources;

/**
 * config.json の例:
 *   { "fontBaseUrl": "./fonts/extra/",
 *     "titleFonts": { "asago": "https://example.com/fonts/asago.otf" } }
 */
export async function loadConfig(fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<AppConfig> {
  let j: any = null;
  try {
    const res = await fetchImpl('./config.json', { cache: 'no-store' });
    if (res.ok) j = await res.json();
  } catch { /* config.json はなくてもよい */ }
  return {
    fontBaseUrl: typeof j?.fontBaseUrl === 'string' ? j.fontBaseUrl : undefined,
    titleFonts: j?.titleFonts && typeof j.titleFonts === 'object' ? j.titleFonts : undefined,
  };
}
