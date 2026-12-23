/**
 * OAuth クライアント ID の読み込み。優先順:
 *   1. 公開フォルダの config.json（{"googleClientId": "..."}。ビルドし直さずに差し替えられる）
 *   2. ビルド時の環境変数 VITE_GOOGLE_CLIENT_ID（GitHub Actions ではリポジトリ変数 GOOGLE_CLIENT_ID から渡す）
 * クライアント ID は秘密ではないが、コードには書かない。
 */
import type { FontSources } from './titleFonts';

export interface AppConfig extends FontSources {
  googleClientId: string | null;
}

/**
 * config.json の例:
 *   { "googleClientId": "xxxx.apps.googleusercontent.com",
 *     "fontBaseUrl": "./fonts/extra/",
 *     "titleFonts": { "asago": "https://example.com/fonts/asago.otf" } }
 */
export async function loadConfig(fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<AppConfig> {
  let j: any = null;
  try {
    const res = await fetchImpl('./config.json', { cache: 'no-store' });
    if (res.ok) j = await res.json();
  } catch { /* config.json はなくてもよい */ }
  const env = (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID as string | undefined;
  const fromFile = typeof j?.googleClientId === 'string' && j.googleClientId.trim() ? j.googleClientId.trim() : null;
  return {
    googleClientId: fromFile ?? (env && env.trim() ? env.trim() : null),
    fontBaseUrl: typeof j?.fontBaseUrl === 'string' ? j.fontBaseUrl : undefined,
    titleFonts: j?.titleFonts && typeof j.titleFonts === 'object' ? j.titleFonts : undefined,
  };
}
