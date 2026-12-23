/**
 * OAuth クライアント ID の読み込み。優先順:
 *   1. 公開フォルダの config.json（{"googleClientId": "..."}。ビルドし直さずに差し替えられる）
 *   2. ビルド時の環境変数 VITE_GOOGLE_CLIENT_ID（GitHub Actions ではリポジトリ変数 GOOGLE_CLIENT_ID から渡す）
 * クライアント ID は秘密ではないが、コードには書かない。
 */
export interface AppConfig {
  googleClientId: string | null;
}

export async function loadConfig(fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<AppConfig> {
  try {
    const res = await fetchImpl('./config.json', { cache: 'no-store' });
    if (res.ok) {
      const j = await res.json();
      if (typeof j?.googleClientId === 'string' && j.googleClientId.trim()) {
        return { googleClientId: j.googleClientId.trim() };
      }
    }
  } catch { /* config.json はなくてもよい */ }
  const env = (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID as string | undefined;
  return { googleClientId: env && env.trim() ? env.trim() : null };
}
