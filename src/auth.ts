/**
 * Google Identity Services（GIS）のトークンクライアントでアクセストークンを得る。
 * スコープは drive.file のみ。トークンはメモリと sessionStorage にだけ置く。
 */
export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const STORE_KEY = 'photo-diary.token';

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
}

interface TokenClient {
  requestAccessToken(opts?: { prompt?: string }): void;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient(cfg: {
            client_id: string;
            scope: string;
            callback: (r: TokenResponse) => void;
            error_callback?: (e: { type: string; message?: string }) => void;
          }): TokenClient;
          revoke(token: string, done?: () => void): void;
        };
      };
    };
  }
}

function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Google のログイン部品を読み込めませんでした'));
    document.head.appendChild(s);
  });
}

export class GoogleAuth {
  private client: TokenClient | null = null;
  private token: string | null = null;
  private expiresAt = 0;
  private pending: { resolve: (t: string) => void; reject: (e: Error) => void } | null = null;

  constructor(private clientId: string) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? 'null');
      if (saved && saved.expiresAt > Date.now() + 60_000) {
        this.token = saved.token;
        this.expiresAt = saved.expiresAt;
      }
    } catch { /* 無視 */ }
  }

  get signedIn(): boolean {
    return !!this.token && this.expiresAt > Date.now();
  }

  async init(): Promise<void> {
    await loadGis();
    this.client = window.google!.accounts.oauth2.initTokenClient({
      client_id: this.clientId,
      scope: SCOPE,
      callback: (r) => this.onToken(r),
      error_callback: (e) => {
        this.pending?.reject(new Error(e.type === 'popup_closed' ? 'ログインが閉じられました' : `ログインできませんでした（${e.type}）`));
        this.pending = null;
      },
    });
  }

  private onToken(r: TokenResponse) {
    const p = this.pending;
    this.pending = null;
    if (r.error || !r.access_token) {
      p?.reject(new Error(r.error_description || r.error || 'ログインできませんでした'));
      return;
    }
    this.token = r.access_token;
    this.expiresAt = Date.now() + Number(r.expires_in ?? 3600) * 1000;
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify({ token: this.token, expiresAt: this.expiresAt })); } catch { /* 無視 */ }
    p?.resolve(this.token);
  }

  /** ポップアップでトークンを得る。ボタンを押した時など、ユーザー操作の中で呼ぶ。 */
  requestToken(prompt: '' | 'consent' | 'select_account' = ''): Promise<string> {
    if (!this.client) return Promise.reject(new Error('ログインの準備ができていません'));
    this.pending?.reject(new Error('cancelled'));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.client!.requestAccessToken({ prompt });
    });
  }

  /** 有効なトークンを返す（切れていれば取り直す）。 */
  getToken = async (opts?: { forceRefresh?: boolean }): Promise<string> => {
    if (!opts?.forceRefresh && this.token && this.expiresAt > Date.now() + 60_000) return this.token;
    return this.requestToken('');
  };

  signOut() {
    if (this.token) window.google?.accounts.oauth2.revoke(this.token);
    this.token = null;
    this.expiresAt = 0;
    sessionStorage.removeItem(STORE_KEY);
  }
}
