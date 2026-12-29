import { h } from './dom';
import { withWhitespaceMarks } from './whitespaceMarks';
import { fontPicker, type FontChoice } from './fontPicker';
import { sizeAdjust, trackingOf } from './fontSizes';
import { addDays, formatJa, formatJaShort, isYmd, monthBounds, parseYmd, today, type Ymd } from './dates';
import {
  FOLDER_NAME, RELAY_VERSION, THUMBS_VERSION, TEXTS_VERSION, cardExcerpt, cardFullText, excerptMaybeCut, RelayClient, RelayError, checkRelayUrl, clearRelaySettings, loadRelaySettings, saveRelaySettings,
  type DayInfo, type DayData, type SavePhoto,
} from './relay';
import { MAX_GRAPHEMES, graphemeCount, graphemes, normalizeText } from './text';
import { processPhoto, brightenJpeg, makeThumb, type ProcessedPhoto } from './image';
import { DIARY, MARGIN, CONTENT_W, TRIM_W_MM, TRIM_H_MM, FONT_ASCENT, FONT_DESCENT, MIN_TEXT_SIZE, contentLeft, mm, photoDpis, TARGET_DPI } from './layout';
import { MAX_PHOTOS } from './photoLayout';
import { photoMetas } from './photoSlots';
import { photoLayoutView } from './photoView';
import { BINDING_LABEL, planPages, splitVolumes, PageCountError, type Binding } from './pagination';
import { estimateLines, findUnprintable } from './checks';
import { emojiKey, emojiUrl } from './emoji';
import { readJpegSize } from './exif';
import { makeBackupParts, readBackupAll, type RestoreDay } from './backup';
import { COMMENT_PHOTO_EDGE, MAX_COMMENT_CHARS, MAX_COMMENT_PHOTOS, mergeComments, samePhotos, withComment, type CommentMap, type DayComment } from './comments';
import type { BookCheck, BuildOptions } from './pdf';
import type { OutlineFace } from './svgText';
import type { OutlineFont } from './textface';
import { COVER_ARTS, COVER_KEYS, COVER_SET, coverArt, type CoverArtSpec } from './coverDesign';
import { DEFAULT_BRIGHTEN } from './color';
import { printPhotos, type DiaryEntryJson, type PrintEntry } from './types';
import { BODY_FONTS, DEFAULT_BODY_FONT, DEFAULT_TITLE_FONT, TITLE_FONTS, findFont, titleFontUrl, type FontSources, type TitleFontDef } from './titleFonts';
import heroUrl from '../assets/web/sozai_A_480.jpg?url';
import headerUrl from '../assets/web/sozai_L_480.jpg?url';
import subsetWasmUrl from 'harfbuzzjs/dist/harfbuzz-subset.wasm?url';

/** 画面用の素材（480px 版） */
const THUMBS = import.meta.glob('../assets/web/*_480.jpg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const thumbUrl = (spec: CoverArtSpec) => THUMBS[`../assets/web/${spec.thumb}`];

const COVER_STORE = 'photo-diary.covers';
function loadCoverChoice(): { front: string; back: string } {
  try {
    const v = JSON.parse(localStorage.getItem(COVER_STORE) ?? 'null');
    if (v && COVER_ARTS[v.front] && COVER_ARTS[v.back]) return v;
  } catch { /* 既定に戻す */ }
  return { front: COVER_SET.front, back: COVER_SET.back };
}
const FONT_STORE = 'photo-diary.titleFont';
function loadFontChoice(): string {
  const v = localStorage.getItem(FONT_STORE);
  return TITLE_FONTS.some((f) => f.id === v) ? v! : DEFAULT_TITLE_FONT;
}

const BODY_FONT_STORE = 'photo-diary.bodyFont';
function loadBodyFontChoice(): string {
  const v = localStorage.getItem(BODY_FONT_STORE);
  return BODY_FONTS.some((f) => f.id === v) ? v! : DEFAULT_BODY_FONT;
}

function saveCoverChoice(v: { front: string; back: string }) {
  try { localStorage.setItem(COVER_STORE, JSON.stringify(v)); } catch { /* 保存できなくても続ける */ }
}

/** その日に選んだフォントを、この端末にも覚えておく（一覧で、開いていない日もそのフォントで描くため） */
const DAY_FONT_STORE = 'photo-diary.dayFonts';
function loadDayFonts(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(DAY_FONT_STORE) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
function rememberDayFont(date: string, font: string | undefined | null) {
  const map = loadDayFonts();
  if ((map[date] ?? null) === (font ?? null)) return;
  if (font) map[date] = font;
  else delete map[date];
  try { localStorage.setItem(DAY_FONT_STORE, JSON.stringify(map)); } catch { /* 無視 */ }
}

const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

interface State {
  days: Map<Ymd, DayInfo>;
  month: { y: number; m: number };
  loaded: boolean;
}

export class App {
  private relay: RelayClient | null = null;
  private state: State = { days: new Map(), month: { y: new Date().getFullYear(), m: new Date().getMonth() }, loaded: false };
  /** 読み込んだ日の日記と写真（中継の get は写真も一緒に返すので、まとめて覚える） */
  private dayCache = new Map<Ymd, DayData>();
  private leaveGuard: (() => boolean) | null = null;
  /** 中継の版（3 以上ならサムネイルを読める） */
  private relayVersion = 0;
  /** カレンダーのサムネイル（object URL。写真のない日・読めなかった日は null） */
  private thumbs = new Map<Ymd, string | null>();
  /** 撮影日の記録に移す時に持っていく写真と文章 */
  private carry: { date: Ymd; photos: (ProcessedPhoto & { name: string })[]; text: string | null } | null = null;
  /** 画面で文章を描く字形（フォントの id → 読み込み中または読み込んだもの） */
  private outlineFaces = new Map<string, Promise<OutlineFace>>();
  private notoOutline: Promise<OutlineFont> | null = null;

  private fontCache = new Map<string, Uint8Array>();
  private fontFaces = new Set<string>();

  /** ママからのコメント（src/comments.ts。印刷には出さない）。読めなかった時は空のまま */
  private comments: CommentMap = new Map();
  private commentsLoadedAt = 0;
  /** いまの画面のコメントの表示を描き直す（コメントを読み直した時に呼ぶ） */
  private onCommentsChanged: (() => void) | null = null;
  /** コメントの写真（日付#置き場#更新日時 → object URL。読めなかった時は null）。折りたたみを開いた時に読む */
  private commentPhotoUrls = new Map<string, Promise<string | null>>();

  constructor(private root: HTMLElement, private fontSources: FontSources = {}) {}

  /** フォントを読む（public/fonts/extra/ か config.json の URL）。OS のフォントは null（Noto Sans JP を使う）。 */
  private async loadTitleFont(def: TitleFontDef): Promise<Uint8Array | null> {
    if (!def.file) return null;
    const cached = this.fontCache.get(def.id);
    if (cached) return cached;
    let bytes: Uint8Array | null = null;
    const url = titleFontUrl(def, this.fontSources);
    try {
      const r = url ? await fetch(url) : null;
      const type = r?.headers.get('content-type') ?? '';
      if (r?.ok && !type.includes('text/html')) bytes = new Uint8Array(await r.arrayBuffer());
    } catch { /* 見つからない */ }
    if (!bytes) throw new Error(`「${def.label}」のフォントファイルが見つかりません。`);
    this.fontCache.set(def.id, bytes);
    return bytes;
  }

  /** 画面のプレビュー用に、フォントを CSS に登録する。 */
  private async registerFontFace(def: TitleFontDef, bytes: Uint8Array): Promise<string> {
    const family = `pd-title-${def.id}`;
    if (!this.fontFaces.has(family)) {
      const face = new FontFace(family, bytes.slice().buffer as ArrayBuffer);
      await face.load();
      document.fonts.add(face);
      this.fontFaces.add(family);
    }
    return family;
  }

  /** OS に入っているフォント（ヒラギノ明朝）が、この端末の画面で使えるか（字の幅を比べて調べる） */
  private systemFontOk = new Map<string, boolean>();
  private hasSystemFont(family: string): boolean {
    let ok = this.systemFontOk.get(family);
    if (ok === undefined) {
      ok = false;
      try {
        const ctx = document.createElement('canvas').getContext('2d');
        if (ctx) {
          const sample = '永あア日記 0123';
          ok = ['monospace', 'serif', 'sans-serif'].some((base) => {
            ctx.font = `40px ${base}`;
            const a = ctx.measureText(sample).width;
            ctx.font = `40px '${family}', ${base}`;
            return Math.abs(ctx.measureText(sample).width - a) > 0.5;
          });
        }
      } catch { /* 調べられなければ、ないものとする */ }
      this.systemFontOk.set(family, ok);
    }
    return ok;
  }

  /**
   * 画面で OS のフォント（ヒラギノ明朝）を使う時の CSS の family（引用符の中身として使う形。前後の ' は使う側で付ける）。
   * その端末になければ、代わりのフォント（しっぽり明朝）を読んで並べる
   */
  private async systemCssFamily(def: TitleFontDef): Promise<string> {
    const family = def.system!.family;
    if (this.hasSystemFont(family)) return family;
    const fb = def.fallbackId ? findFont(def.fallbackId) : undefined;
    if (!fb?.file) return family;
    return `${family}', '${await this.registerFontFace(fb, (await this.loadTitleFont(fb))!)}`;
  }

  /**
   * PDF に埋め込むための OS のフォント（ヒラギノ明朝）を、Local Font Access API（Mac の Chrome）で読む。
   * 1つのファイルに複数の書体がある時（.ttc）は、postscript 名の書体だけを取り出す。読めなければ null。
   * 権限の確認はボタンを押した直後でないと出ないので、ボタンの処理の最初で呼んでおく。
   */
  private systemFontBytes = new Map<string, Promise<Uint8Array | null>>();
  private loadSystemFont(def: TitleFontDef): Promise<Uint8Array | null> {
    let p = this.systemFontBytes.get(def.id);
    if (!p) {
      p = (async () => {
        const query = (window as unknown as { queryLocalFonts?: (o: { postscriptNames: string[] }) => Promise<{ postscriptName: string; blob(): Promise<Blob> }[]> }).queryLocalFonts;
        if (!def.system || typeof query !== 'function') return null;
        try {
          const fonts = await query.call(window, { postscriptNames: [def.system.postscript] });
          const f = fonts.find((x) => x.postscriptName === def.system!.postscript);
          if (!f) return null;
          const bytes = new Uint8Array(await (await f.blob()).arrayBuffer());
          const { faceByPostScriptName } = await import('./fontFile');
          return faceByPostScriptName(bytes, def.system.postscript);
        } catch {
          return null;
        }
      })();
      // 読めなかった時は、次に押した時にもう一度たずねる
      void p.then((b) => { if (!b) this.systemFontBytes.delete(def.id); });
      this.systemFontBytes.set(def.id, p);
    }
    return p;
  }

  async start() {
    // iPad ではページを開いたまま何日も使うので、アプリに戻った時にコメントを読み直す（5分に1回まで）
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.state.loaded && Date.now() - this.commentsLoadedAt > 5 * 60_000) void this.loadComments();
    });
    window.addEventListener('hashchange', () => {
      if (this.leaveGuard && !this.leaveGuard()) return;
      this.leaveGuard = null;
      void this.route();
    });
    const settings = loadRelaySettings();
    if (!settings) return this.renderSettings(true);
    this.relay = new RelayClient(settings);
    await this.connect();
  }

  /** 中継を確かめて、日記の一覧を読む。 */
  private async connect() {
    this.renderBusy('Google ドライブを読み込んでいます…');
    try {
      const version = await this.relay!.ping();
      this.relayVersion = version;
      if (version < RELAY_VERSION) {
        throw new RelayError(`中継（Apps Script）が古い版（version ${version}）です。リポジトリの gas/Code.gs で中継を新しい版にして、「デプロイを管理」から新しいバージョンでデプロイし直してください。`, 'old_relay');
      }
      const [days] = await Promise.all([this.relay!.listDays(), this.loadComments()]);
      this.state.days = days;
      this.state.loaded = true;
    } catch (e) {
      return this.renderError(e, true);
    }
    await this.route();
  }

  /** ママからのコメントを読む（読めなくても日記は使える） */
  private async loadComments(): Promise<void> {
    const relay = this.relay;
    if (!relay) return;
    try {
      const got = await relay.getComments();
      if (relay !== this.relay) return;
      const changed = got.size !== this.comments.size || [...got].some(([d, c]) => this.comments.get(d)?.text !== c.text || !samePhotos(this.comments.get(d)?.photos, c.photos));
      this.comments = got;
      this.commentsLoadedAt = Date.now();
      if (changed) this.onCommentsChanged?.();
    } catch { /* コメントなしで続ける */ }
  }

  private async route() {
    this.onCommentsChanged = null;
    const hash = location.hash.replace(/^#\/?/, '');
    const [view, arg] = hash.split('/');
    if (view === 'settings') return this.renderSettings(false);
    if (!this.relay) return this.renderSettings(true);
    if (!this.state.loaded) return this.connect();
    if (view === 'day' && arg && isYmd(arg)) return this.renderDay(arg);
    if (view === 'export') return this.renderExport();
    if (view === 'backup') return this.renderBackup();
    if (view === 'calendar') return this.renderCalendar();
    // 開いた時は今日の記録の画面
    return this.renderDay(today());
  }

  // ---------- 共通 ----------

  private mount(...nodes: Node[]) {
    this.root.replaceChildren(...nodes);
    window.scrollTo(0, 0);
  }

  private header(title: string, opts: { back?: string; actions?: Node[] } = {}) {
    return h(
      'header',
      { class: 'bar', style: `--bar-art: url(${headerUrl})` },
      opts.back ? h('a', { class: 'bar-back', href: opts.back, 'aria-label': '戻る' }, '‹') : h('span', { class: 'bar-logo' }, '日'),
      h('h1', {}, title),
      h('div', { class: 'bar-actions' }, ...(opts.actions ?? [])),
    );
  }

  private renderBusy(message: string) {
    this.mount(h('main', { class: 'center' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', {}, message)));
  }

  private renderError(e: unknown, withSettings = false) {
    const msg = e instanceof Error ? e.message : String(e);
    this.mount(
      this.header('写真日記'),
      h(
        'main',
        { class: 'center' },
        h('p', { class: 'error', role: 'alert' }, msg),
        h('button', { class: 'btn', onclick: () => location.reload() }, 'もう一度読み込む'),
        withSettings ? h('a', { class: 'btn link', href: '#/settings' }, '中継の設定を変える') : null,
      ),
    );
  }

  /** 中継の設定（URL と合言葉）。初回と、あとから変える時。端末（localStorage）にだけ保存する。 */
  private renderSettings(first: boolean) {
    const cur = loadRelaySettings();
    const url = h('input', { type: 'url', id: 'relay-url', value: cur?.url ?? '', placeholder: 'https://script.google.com/macros/s/…/exec', autocomplete: 'off', inputmode: 'url' }) as HTMLInputElement;
    const token = h('input', { type: 'password', id: 'relay-token', value: cur?.token ?? '', autocomplete: 'off' }) as HTMLInputElement;
    const status = h('p', { class: 'small', role: 'status' });
    const btn = h('button', { class: 'btn primary', type: 'submit' }, '確かめて保存') as HTMLButtonElement;
    const form = h(
      'form',
      { class: 'settings' },
      h('div', { class: 'field' }, h('label', { for: 'relay-url' }, '中継の URL'), url, h('p', { class: 'small muted' }, 'Apps Script の「ウェブアプリ」のデプロイの URL（…/exec）')),
      h('div', { class: 'field' }, h('label', { for: 'relay-token' }, '合言葉'), token, h('p', { class: 'small muted' }, '中継のコード（gas/Code.gs）の TOKEN と同じもの')),
      btn,
      status,
    );
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const bad = checkRelayUrl(url.value);
      if (bad) { status.textContent = bad; return; }
      if (!token.value) { status.textContent = '合言葉を入れてください。'; return; }
      btn.disabled = true;
      status.textContent = '中継を確かめています…';
      const s = { url: url.value.trim(), token: token.value };
      const client = new RelayClient(s);
      try {
        const version = await client.ping();
        saveRelaySettings(s);
        this.relay = client;
        this.state.loaded = false;
        this.dayCache.clear();
        this.comments = new Map();
        this.relayVersion = version;
        status.textContent = version < RELAY_VERSION ? '' : '保存しました。';
        if (location.hash !== '#/') location.hash = '#/';
        else await this.connect();
      } catch (e) {
        status.textContent = e instanceof Error ? e.message : String(e);
        btn.disabled = false;
      }
    });
    const forget = cur
      ? h('button', {
          class: 'btn link danger',
          type: 'button',
          onclick: () => {
            if (!confirm('この端末から中継の URL と合言葉を消しますか？（ドライブの日記は消えません）')) return;
            clearRelaySettings();
            this.relay = null;
            this.state = { ...this.state, days: new Map(), loaded: false };
            this.dayCache.clear();
            this.comments = new Map();
            this.renderSettings(true);
          },
        }, 'この端末から設定を消す')
      : null;
    this.mount(
      first ? h('span') : this.header('中継の設定', { back: '#/calendar' }),
      h(
        'main',
        { class: first ? 'hero' : 'page' },
        first ? h('img', { class: 'hero-art', src: heroUrl, alt: '' }) : null,
        first ? h('h1', {}, '写真日記') : null,
        first ? h('p', {}, `毎日、写真1〜4枚と${MAX_GRAPHEMES}字までの文章を記録します。`) : null,
        h('p', { class: 'small' }, `記録は Google ドライブの「${FOLDER_NAME}」フォルダに保存されます。ドライブへは、自分でデプロイした Google Apps Script の中継を通して保存します（README の手順）。URL と合言葉はこの端末にだけ保存します。`),
        form,
        cur ? h('p', {}, h('a', { class: 'btn', href: '#/backup' }, 'バックアップ（ZIP）と復元')) : null,
        cur && this.state.loaded ? this.commentForm() : null,
        cur && this.relayVersion && this.relayVersion < TEXTS_VERSION
          ? h('p', { class: 'small muted' }, `中継は version ${this.relayVersion} です。gas/Code.gs の新しい版（version ${TEXTS_VERSION}）でデプロイし直すと、${this.relayVersion < THUMBS_VERSION ? 'カレンダーに写真の小さな画像が出て、' : ''}一覧の文章（100字まで）を写真を読まずに出せます。`)
          : null,
        forget,
      ),
    );
  }

  /**
   * ママからのコメントを手で入れる欄（設定の画面のいちばん下に、閉じた折りたたみで置く。ふだんはボットが
   * scripts/put-comment.mjs で入れる）。保存の前にドライブの最新を読み直し、その日の分だけを変える。
   */
  private commentForm(): HTMLElement {
    const date = h('input', { type: 'date', id: 'comment-date', value: today() }) as HTMLInputElement;
    const text = h('textarea', { id: 'comment-text', rows: 4, maxlength: MAX_COMMENT_CHARS }) as HTMLTextAreaElement;
    // 写真（目立たせない）: 今の枚数と、足す・外す
    const files = h('input', { type: 'file', id: 'comment-photos', accept: 'image/*', multiple: true, class: 'small' }) as HTMLInputElement;
    const removeAll = h('input', { type: 'checkbox', id: 'comment-photos-remove' }) as HTMLInputElement;
    const photoNote = h('span', { class: 'small muted' });
    const removeRow = h('label', { class: 'small muted', for: 'comment-photos-remove' }, removeAll, ' いまの写真を外す');
    const status = h('p', { class: 'small', role: 'status' });
    const fill = () => {
      const c = this.comments.get(date.value);
      text.value = c?.text ?? '';
      const n = c?.photos?.length ?? 0;
      photoNote.textContent = n ? `いまの写真: ${n}枚` : '';
      removeRow.hidden = !n;
      removeAll.checked = false;
      files.value = '';
      status.textContent = '';
    };
    date.addEventListener('change', fill);
    fill();
    const save = async (value: string, clear = false) => {
      if (!isYmd(date.value)) { status.textContent = '日付を選んでください。'; return; }
      const d = date.value;
      const picked = clear ? [] : [...(files.files ?? [])];
      status.textContent = 'Google ドライブに保存しています…';
      try {
        const latest = await this.relay!.getComments();
        const prev = latest.get(d)?.photos ?? [];
        const kept = clear || removeAll.checked ? [] : prev;
        if (kept.length + picked.length > MAX_COMMENT_PHOTOS) throw new Error(`写真は${MAX_COMMENT_PHOTOS}枚までです（いま${kept.length}枚）。`);
        let next: CommentMap;
        let remove: number[] = [];
        if (picked.length || kept.length !== prev.length) {
          const fresh = [];
          for (const f of picked) {
            status.textContent = `写真を縮めています… ${fresh.length + 1}/${picked.length}`;
            const p = await processPhoto(f, { maxEdge: COMMENT_PHOTO_EDGE, quality: 0.85 });
            fresh.push({ blob: p.blob, width: p.width, height: p.height });
          }
          // 文面のチェック（長すぎるなど）を、写真を送る前にする
          withComment(latest, d, value);
          status.textContent = 'Google ドライブに保存しています…';
          const stored = await this.relay!.storeCommentPhotos(d, [...kept, ...fresh], prev);
          next = withComment(latest, d, value, new Date(), stored.photos);
          remove = stored.remove;
        } else {
          next = withComment(latest, d, value);
        }
        if (!next.has(d)) remove = prev.map((p) => p.slot);
        await this.relay!.saveComments(next);
        await this.relay!.deleteCommentPhotos(d, remove);
        this.comments = next;
        this.commentsLoadedAt = Date.now();
        fill();
        status.textContent = next.has(d) ? `${formatJa(d)}のコメントを保存しました。` : `${formatJa(d)}のコメントを消しました。`;
      } catch (e) {
        status.textContent = `保存できませんでした: ${e instanceof Error ? e.message : String(e)}`;
      }
    };
    return h(
      'details',
      { class: 'comment-admin' },
      h('summary', { class: 'small muted' }, 'ママからのコメントを入れる（保護者用）'),
      h('p', { class: 'small muted' }, 'その日の記録の画面に、折りたたみで出ます。本の PDF には入りません。'),
      h('div', { class: 'field' }, h('label', { for: 'comment-date' }, '日付'), date),
      h('div', { class: 'field' }, h('label', { for: 'comment-text' }, 'コメント'), text),
      h('div', { class: 'field comment-photo-field' },
        h('label', { class: 'small muted', for: 'comment-photos' }, `写真を足す（${MAX_COMMENT_PHOTOS}枚まで）`), files, photoNote, removeRow),
      h('div', { class: 'suggest-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => void save(text.value) }, 'コメントを保存'),
        h('button', { class: 'btn link danger', type: 'button', onclick: () => { if (confirm('この日のコメントを消しますか？（写真も外します）')) void save('', true); } }, 'この日のコメントを消す'),
      ),
      status,
    );
  }

  // ---------- カレンダーと一覧 ----------

  private renderCalendar() {
    const { y, m } = this.state.month;
    const { first, last } = monthBounds(y, m);
    const startPad = parseYmd(first).getDay();
    const t = today();
    const grid = h('div', { class: 'cal-grid', role: 'grid' }, ...WEEK.map((w, i) => h('div', { class: `cal-wd ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}` }, w)));
    for (let i = 0; i < startPad; i++) grid.append(h('div', { class: 'cal-pad' }));
    const cells = new Map<Ymd, HTMLElement>();
    for (let d = first; d <= last; d = addDays(d, 1)) {
      const info = this.state.days.get(d);
      const wd = parseYmd(d).getDay();
      const cell = h(
        'a',
        {
          class: `cal-day ${info ? 'has' : ''} ${d === t ? 'today' : ''} ${wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''} ${d > t ? 'future' : ''}`,
          href: `#/day/${d}`,
          'aria-label': `${formatJa(d)}${info ? '（記録あり）' : ''}${(info?.photoCount ?? 0) > 1 ? `（写真${info!.photoCount}枚）` : ''}`,
        },
        h('span', {}, String(parseYmd(d).getDate())),
        // 写真が2枚以上の日は、右下に枚数の小さな印（カレンダーの写真は1枚目）
        (info?.photoCount ?? 0) > 1 ? h('span', { class: 'cal-count', 'aria-hidden': 'true' }, `${info!.photoCount}`) : null,
      );
      cells.set(d, cell);
      grid.append(cell);
    }
    const showThumb = (d: Ymd) => {
      const url = this.thumbs.get(d);
      const cell = cells.get(d);
      if (!url || !cell || cell.querySelector('img')) return;
      cell.classList.add('has-thumb');
      cell.prepend(h('img', { src: url, alt: '', class: 'cal-thumb' }));
    };
    const monthEntries = [...this.state.days.values()].filter((d) => d.date >= first && d.date <= last).sort((a, b) => b.date.localeCompare(a.date));
    // サムネイル: 読んだことのある日の写真から作り、ほかは中継から読む（version 3 から）
    void (async () => {
      const want = monthEntries.filter((d) => d.hasPhoto && !this.thumbs.has(d.date)).map((d) => d.date);
      for (const d of want) {
        const cached = this.dayCache.get(d)?.photo;
        if (cached) {
          const b = await makeThumb(cached.blob);
          this.thumbs.set(d, b ? URL.createObjectURL(b) : null);
        }
      }
      monthEntries.forEach((d) => showThumb(d.date));
      const rest = want.filter((d) => !this.thumbs.has(d));
      if (!rest.length || this.relayVersion < THUMBS_VERSION) return;
      try {
        const got = await this.relay!.thumbs(rest);
        for (const d of rest) {
          const bytes = got.get(d);
          this.thumbs.set(d, bytes ? URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' })) : null);
          showThumb(d);
        }
      } catch { /* サムネイルがなくても使える */ }
    })();
    const bookFontId = loadBodyFontChoice();
    /** 日付ごとの、カードの文章を差し替える関数（全文を読んだら描き直す） */
    const setCardText = new Map<Ymd, (raw: string, cut?: boolean) => void>();
    /** カードの、ママからのコメントがあることの印の欄 */
    const setMark = new Map<Ymd, HTMLElement>();
    const list = h(
      'ul',
      { class: 'entry-list' },
      ...monthEntries.map((d) => {
        const text = h('span', { class: 'entry-text' });
        const set = this.cardText(text, this.dayFontOf(d.date) ?? bookFontId);
        setCardText.set(d.date, set);
        const known = this.knownText(d);
        set(known, known === d.excerpt && excerptMaybeCut(d.excerpt));
        const mark = h('span', { class: 'entry-mark' });
        setMark.set(d.date, mark);
        return h('li', {}, h('a', { href: `#/day/${d.date}` }, h('span', { class: 'entry-date' }, formatJa(d.date), mark), text));
      }),
    );
    const showMarks = () => {
      for (const [date, mark] of setMark) {
        mark.replaceChildren(...(this.comments.has(date)
          ? [h('span', { class: 'entry-comment-mark', 'aria-hidden': 'true', title: 'ママからのコメントあり' }, '💬'), h('span', { class: 'visually-hidden' }, '（ママからのコメントあり）')]
          : []));
      }
    };
    showMarks();
    this.onCommentsChanged = showMarks;
    // カードには全文を出す。説明欄の先頭（101字。前の版の中継で保存した日は40字）で切れている日は、表示中の月の分だけ全文を読んで補う
    void this.fillCutTexts(monthEntries, setCardText);
    const shift = (n: number) => {
      const dt = new Date(y, m + n, 1);
      this.state.month = { y: dt.getFullYear(), m: dt.getMonth() };
      this.renderCalendar();
    };
    this.mount(
      this.header('写真日記', {
        actions: [h('a', { class: 'bar-btn', href: '#/export' }, 'PDF'), h('a', { class: 'bar-btn', href: '#/settings', 'aria-label': '中継の設定' }, '設定')],
      }),
      h(
        'main',
        { class: 'page' },
        h(
          'div',
          { class: 'cal-head' },
          h('button', { class: 'icon-btn', onclick: () => shift(-1), 'aria-label': '前の月' }, '‹'),
          h('h2', {}, `${y}年${m + 1}月`),
          h('button', { class: 'icon-btn', onclick: () => shift(1), 'aria-label': '次の月' }, '›'),
        ),
        grid,
        h('p', { class: 'muted small' }, `この月の記録: ${monthEntries.length}日／全部で ${this.state.days.size}日。日付を押すと、その日の記録を書き直したり削除したりできます。`),
        monthEntries.length ? list : h('p', { class: 'muted empty' }, 'この月の記録はまだありません。'),
        h('p', { class: 'links' }, h('a', { class: 'btn link', href: '#/backup' }, 'バックアップ（ZIP）と復元')),
        h('a', { class: 'fab', href: `#/day/${t}` }, '今日を書く'),
      ),
    );
  }

  // ---------- 1日の記録 ----------

  /** 一覧のカード用に読んだ文章の全体（更新日時が変わったら読み直す） */
  private fullTexts = new Map<Ymd, { updatedAt: string; text: string }>();

  /** いま手元にある、その日の文章（開いた日・読んだ日は全体、ほかは中継の一覧の先頭） */
  private knownText(d: DayInfo): string {
    const cached = this.dayCache.get(d.date);
    if (cached) return cached.entry.text;
    const full = this.fullTexts.get(d.date);
    if (full && full.updatedAt === d.updatedAt) return full.text;
    return d.excerpt;
  }

  /** 説明欄の先頭で切れていそうな日（100字を超える日と、前の版の中継で保存した40字の日）の全文を読み、カードを描き直す */
  private async fillCutTexts(days: DayInfo[], setCardText: Map<Ymd, (raw: string, cut?: boolean) => void>) {
    const relay = this.relay;
    if (!relay) return;
    const cut = days.filter((d) => this.knownText(d) === d.excerpt && excerptMaybeCut(d.excerpt)).map((d) => d.date);
    if (!cut.length) return;
    const put = (date: Ymd, text: string) => {
      const info = this.state.days.get(date);
      if (!info) return;
      this.fullTexts.set(date, { updatedAt: info.updatedAt, text });
      setCardText.get(date)?.(text);
    };
    try {
      if (this.relayVersion >= TEXTS_VERSION) {
        // 文章だけを1回で読む（写真は読まない）
        const got = await relay.texts(cut);
        for (const [date, text] of got) if (text !== null) put(date, text);
      } else {
        // 古い中継には文章だけを読む方法がないので、1日ずつ読む（写真も届くので、その日を開く時に使い回す）
        for (const date of cut) {
          const day = await this.getDay(date);
          if (day) put(date, day.entry.text);
        }
      }
    } catch { /* 読めなければ、先頭のまま */ }
  }

  /**
   * カードの文章の欄。返す関数に文章を渡すと、全文を、その日のフォントの PDF と同じ字形で描く（字は小さくしない）。
   * 改行はそのまま、カードの幅で折り返す（幅が変わったら描き直す）。
   * cut なら（説明欄の先頭しかなく、全文をまだ読んでいない）、100字まで（超える分は「…」）を見せる。
   */
  private cardText(el: HTMLElement, fontId: string): (raw: string, cut?: boolean) => void {
    const shown = (raw: string, cut?: boolean) => (cut ? cardExcerpt(raw) : cardFullText(raw));
    const sys = BODY_FONTS.find((f) => f.id === fontId && f.system);
    if (sys) {
      // OS のフォント（ヒラギノ明朝）は字形のデータを使わず、CSS の文字で描く
      el.classList.add('excerpt-css');
      el.style.fontSize = `${sizeAdjust(fontId)}em`;
      void this.systemCssFamily(sys).then((fam) => { el.style.fontFamily = `'${fam}', serif`; }).catch(() => { /* そのまま */ });
      return (raw: string, cut?: boolean) => { const t = shown(raw, cut); if (t) el.replaceChildren(...withEmojiImages(t)); else el.textContent = '（文章なし）'; };
    }
    let current = '';
    let drawnFor = -1;
    let draw: (() => void) | null = null;
    void Promise.all([this.bodyFaceFor(fontId), import('./svgText'), import('./wrap')]).then(([face, { linesSvg }, { wrapText }]) => {
      const size = DIARY.textSize;
      const gap = size * 1.6;
      draw = () => {
        const px = el.clientWidth;
        const fontPx = parseFloat(getComputedStyle(el).fontSize) || 16;
        if (!current || !px || px === drawnFor) return;
        drawnFor = px;
        // SVG の 10 単位 = 文字の大きさ 1em
        const width = (px / fontPx) * size;
        const lines = wrapText(face.sanitize(current), width, (t) => face.width(t, size), { hang: false });
        while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
        const height = (lines.length - 1) * gap + size * 1.5;
        const svg = linesSvg(lines, face, { width, height, size, lineGap: gap });
        el.replaceChildren(h('span', { class: 'visually-hidden' }, current));
        el.insertAdjacentHTML('beforeend', svg.replace('<svg ', '<svg class="excerpt-svg" '));
      };
      draw();
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => requestAnimationFrame(() => draw?.())).observe(el);
    }).catch(() => { /* 字形を読めなければ、ふつうの文字のまま */ });
    return (raw: string, cut?: boolean) => {
      current = shown(raw, cut);
      el.textContent = current || '（文章なし）';
      drawnFor = -1;
      draw?.();
    };
  }

  /** その日に選んだ文章のフォント（読んだ日の JSON か、中継の一覧（version 3）から）。選んでいなければ null */
  private dayFontOf(date: Ymd): string | null {
    // 読んだ日の JSON → 中継の一覧（version 3）→ この端末で覚えている分（古い中継の時）
    const cached = this.dayCache.get(date);
    const f = cached ? cached.entry.font : this.state.days.get(date)?.font ?? (this.relayVersion < THUMBS_VERSION ? loadDayFonts()[date] : undefined);
    return f && BODY_FONTS.some((b) => b.id === f) ? f : null;
  }

  /** その日の日記と写真（一度読んだら覚えておく）。ない日は null。 */
  private async getDay(date: Ymd): Promise<DayData | null> {
    const cached = this.dayCache.get(date);
    if (cached) return cached;
    const d = await this.relay!.getDay(date);
    if (d) {
      this.dayCache.set(date, d);
      rememberDayFont(date, d.entry.font);
    }
    return d;
  }

  /**
   * その日の文章を画面で描くための字形（PDF と同じ対応表と輪郭。ない字は Noto Sans JP の輪郭で補う）。
   * Noto Sans JP（約5.7MB）は、最初に使う時に1回だけ読む。
   */
  /** 本文の字（outlineFaceFor の字間と見た目の大きさを、フォントごとにそろえたもの。PDF と同じ） */
  private async bodyFaceFor(id: string): Promise<OutlineFace> {
    const [face, { bodyOutlineFace }] = await Promise.all([this.outlineFaceFor(id), import('./svgText')]);
    return bodyOutlineFace(face, sizeAdjust(id), trackingOf(id));
  }

  private outlineFaceFor(id: string): Promise<OutlineFace> {
    let p = this.outlineFaces.get(id);
    if (!p) {
      p = (async () => {
        const [{ outlineFace }, { openBodyOutline }, fontkit] = await Promise.all([import('./svgText'), import('./bodyFont'), import('@pdf-lib/fontkit')]);
        if (!this.notoOutline) {
          this.notoOutline = (async () => {
            const r = await fetch('./fonts/NotoSansJP-Regular.ttf');
            if (!r.ok) throw new Error('Noto Sans JP を読み込めませんでした');
            const bytes = new Uint8Array(await r.arrayBuffer());
            this.fontCache.set('./fonts/NotoSansJP-Regular.ttf', bytes);
            return fontkit.default.create(bytes as any) as unknown as OutlineFont;
          })();
        }
        const noto = await this.notoOutline;
        const def = findFont(id);
        let primary: OutlineFont | null = null;
        if (def?.file) {
          const bytes = await this.loadTitleFont(def);
          const extra = def.legacy?.extra;
          const extraBytes = extra ? await this.loadTitleFont({ id: extra.id, label: extra.label, file: extra.file, note: '' }) : null;
          primary = await openBodyOutline(bytes, def.legacy ? { map: def.legacy.map, extra: extra && extraBytes ? { bytes: extraBytes, map: extra.map } : undefined } : null);
        }
        // 先に補うフォント（かもめ明朝 → しっぽり明朝）
        if (def?.fallbackId && primary) {
          const fb = findFont(def.fallbackId);
          if (fb?.file) {
            const [fbFace, fbFont] = await Promise.all([this.outlineFaceFor(fb.id), openBodyOutline(await this.loadTitleFont(fb), null)]);
            if (fbFont) return outlineFace(primary, noto, { font: fbFont, face: fbFace });
          }
        }
        return outlineFace(primary, noto);
      })();
      p.catch(() => this.outlineFaces.delete(id));
      this.outlineFaces.set(id, p);
    }
    return p;
  }

  /** el の幅で折り返し直す関数（幅が変わったら描き直す） */
  private wrapRedraw = new WeakMap<HTMLElement, { width: number; draw: () => void }>();
  private drawTicket = new WeakMap<HTMLElement, number>();
  private wrapObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver((items) => {
      for (const it of items) {
        const el = it.target as HTMLElement;
        const w = this.wrapRedraw.get(el);
        if (w && w.width !== el.clientWidth) requestAnimationFrame(w.draw);
      }
    })
    : null;

  /**
   * 文章を、その日のフォントの字形（漢字などは Noto Sans JP で補う。PDF と同じ字形）で、SVG にして el に入れる。
   * page なら（記録の画面のプレビュー）、PDF の文章の枠と同じ組み方で描く: 字の大きさ（11〜8.5pt）・行送り・折り返しが PDF と同じで、
   * 枠の幅（118mm）を el の幅に合わせて縮める（入力欄の字より大きくはしない）。
   * page でなければ（書き出し画面の見本）、字の大きさは el の文字の大きさ（入力欄と同じ）で、el の幅で折り返す。
   * どちらも、PDF と同じ組み方での行数と字の大きさを返す（あふれの確かめと「文字の大きさ」の一言に使う）。
   */
  private async drawDayText(el: HTMLElement, text: string, fontId: string, opts: { page?: boolean } = {}): Promise<{ lines: number; maxLines: number; size: number } | null> {
    const ticket = (this.drawTicket.get(el) ?? 0) + 1;
    this.drawTicket.set(el, ticket);
    const sys = BODY_FONTS.find((f) => f.id === fontId && f.system);
    const [face, cssFamily] = await Promise.all([this.bodyFaceFor(fontId), sys ? this.systemCssFamily(sys) : Promise.resolve(null)]);
    const [{ linesSvg, wrapLikePdf }, { wrapText }] = await Promise.all([import('./svgText'), import('./wrap')]);
    // 読み込みを待つ間に、新しい文章で描き直しが始まっていたら、古い方は描かない
    if (this.drawTicket.get(el) !== ticket) return null;
    const pdf = wrapLikePdf(text, face);
    const result = { lines: pdf.lines.length, maxLines: pdf.maxLines, size: pdf.size };
    el.classList.toggle('page-text', !!opts.page);
    el.dataset.size = String(pdf.size);
    if (opts.page) {
      this.wrapRedraw.delete(el);
      const lines = pdf.lines.length ? pdf.lines : [''];
      if (cssFamily) {
        // OS のフォント（ヒラギノ明朝）は CSS の文字で描く。行は PDF と同じ所で切り、大きさは枠の幅（118mm）に対する割合で決める
        const k = sizeAdjust(fontId);
        el.replaceChildren(h('div', {
          class: 'css-text css-page',
          style: `font-family: '${cssFamily}', serif; --fs: ${(pdf.size * k / mm(CONTENT_W)).toFixed(5)}; --lh: ${(pdf.lineGap / (pdf.size * k)).toFixed(4)}`,
          'aria-label': text,
        }, ...lines.map((l) => h('div', { class: 'css-line' }, ...(l ? withEmojiImages(l) : ['\u200b'])))));
        return result;
      }
      // 1行目の字面の上端から最終行の字面の下端まで（PDF と同じ）
      const height = pdf.size * (FONT_ASCENT + FONT_DESCENT) + (lines.length - 1) * pdf.lineGap;
      el.innerHTML = linesSvg(lines, face, { width: mm(CONTENT_W), height, size: pdf.size, lineGap: pdf.lineGap, label: text });
      return result;
    }
    if (cssFamily) {
      // OS のフォント（ヒラギノ明朝）は CSS の文字で描く（折り返しは画面の幅で。行数の確かめは同じ幅の字で数える）
      this.wrapRedraw.delete(el);
      el.replaceChildren(h('div', { class: 'css-text', style: `font-family: '${cssFamily}', serif; font-size: ${sizeAdjust(fontId)}em` }, ...withEmojiImages(normalizeText(text))));
      return result;
    }
    const body = face.sanitize(normalizeText(text));
    const draw = () => {
      const cs = getComputedStyle(el);
      const width = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      // まだ画面に並んでいない（幅が 0）時は、並んだあと（大きさの変化）に描く
      this.wrapRedraw.set(el, { width: el.clientWidth, draw });
      if (width <= 0) return;
      const size = parseFloat(cs.fontSize) || 16;
      const gap = size * 1.7;
      const lines = wrapText(body, width, (t) => face.width(t, size), { hang: false });
      while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
      el.innerHTML = linesSvg(lines, face, { width, height: (lines.length - 1) * gap + size * 1.5, size, lineGap: gap, label: text });
    };
    draw();
    this.wrapObserver?.observe(el);
    return result;
  }

  private async renderDay(date: Ymd) {
    const files = this.state.days.get(date);
    let entry: DiaryEntryJson | null = null;
    /** 画面の写真（並び順。ドライブにあるものは slot つき、新しく選んだものは slot なし） */
    type Item = SavePhoto & { url: string };
    let items: Item[] = [];
    if (files) {
      this.renderBusy('読み込んでいます…');
      try {
        const d = await this.getDay(date);
        entry = d?.entry ?? null;
        items = (d?.photos ?? []).map((p) => ({ blob: p.blob, width: p.width, height: p.height, slot: p.slot, originalName: p.meta?.originalName, originalOrientation: p.meta?.originalOrientation, url: URL.createObjectURL(p.blob) }));
      } catch (e) {
        return this.renderError(e);
      }
    }
    /** 保存した時の並び（変わったかどうかを比べる） */
    let savedItems = items.slice();

    let photoDirty = false;
    let textDirty = false;
    let fontDirty = false;
    let failed = false;
    /** この画面で一度「上書きする」と答えたら、もう聞かない */
    let overwriteOk = false;
    const dirty = () => photoDirty || textDirty || fontDirty;
    const draftKey = `photo-diary.draft.${date}`;

    const preview = h('div', { class: 'photo-box' });
    const dpiNote = h('p', { class: 'small warn', role: 'status' });
    const strip = h('ol', { class: 'photo-strip', 'aria-label': '写真の並び（左から1枚目）' });
    const countNote = h('p', { class: 'small muted photo-count', 'aria-live': 'polite' });
    const suggest = h('div', { class: 'suggest', role: 'status' });
    const camLabel = h('label', { class: 'btn', for: 'pick-camera' }, 'カメラで撮る');
    const galLabel = h('label', { class: 'btn', for: 'pick-gallery' }, 'ギャラリーから選ぶ');
    const sameItems = (a: Item[], b: Item[]) => a.length === b.length && a.every((x, i) => x === b[i]);
    const showPhotos = () => {
      photoDirty = !sameItems(items, savedItems);
      const n = items.length;
      preview.replaceChildren(
        photoLayoutView(items, (i) => (n > 1 ? `${formatJa(date)}の写真（${i + 1}枚目）` : `${formatJa(date)}の写真`)) ?? h('span', { class: 'muted' }, '写真はまだありません'),
      );
      const dpis = photoDpis(items);
      const low = dpis.map((d, i) => ({ d, i })).filter((x) => x.d < TARGET_DPI);
      dpiNote.textContent = !low.length
        ? ''
        : n === 1
          ? `この写真は小さいため、印刷すると少しぼやけるかもしれません（約${Math.round(low[0].d)}dpi。300dpi 以上が目安）。`
          : `${low.map((x) => `${x.i + 1}枚目`).join('・')}の写真は小さいため、印刷すると少しぼやけるかもしれません（約${Math.round(Math.min(...low.map((x) => x.d)))}dpi。300dpi 以上が目安）。`;
      // 2枚以上の時だけ、並べ替えと1枚ずつ消すボタンを出す（1枚の日は今までと同じ見た目）
      strip.replaceChildren(...(n > 1 ? items.map((it, i) => h(
        'li',
        { class: 'photo-chip' },
        h('img', { src: it.url, alt: '' }),
        h('span', { class: 'photo-no', 'aria-hidden': 'true' }, String(i + 1)),
        h('div', { class: 'photo-actions' },
          n > 1 ? h('button', { class: 'chip-btn', type: 'button', disabled: i === 0, 'aria-label': `${i + 1}枚目を前へ`, onclick: () => move(i, -1) }, '‹') : null,
          n > 1 ? h('button', { class: 'chip-btn', type: 'button', disabled: i === n - 1, 'aria-label': `${i + 1}枚目を後ろへ`, onclick: () => move(i, 1) }, '›') : null,
          h('button', { class: 'chip-btn danger', type: 'button', 'aria-label': `${i + 1}枚目を外す`, onclick: () => removeAt(i) }, '×'),
        ),
      )) : []));
      strip.hidden = n < 2;
      countNote.replaceChildren(
        n ? `写真 ${n}/${MAX_PHOTOS}枚${n > 1 ? '（1枚目がカレンダーに出ます。‹ › で並べ替え、× で外す）' : ''}` : `写真は${MAX_PHOTOS}枚まで入れられます。`,
        n === 1 ? h('button', { class: 'btn link small remove-photo', type: 'button', onclick: () => removeAt(0) }, '写真を外す') : '',
      );
      const full = n >= MAX_PHOTOS;
      camera.disabled = gallery.disabled = full;
      camLabel.classList.toggle('disabled', full);
      galLabel.classList.toggle('disabled', full);
      camLabel.setAttribute('aria-disabled', String(full));
      galLabel.setAttribute('aria-disabled', String(full));
      camLabel.textContent = n ? 'カメラで撮って足す' : 'カメラで撮る';
      galLabel.textContent = n ? 'ギャラリーから足す' : 'ギャラリーから選ぶ';
      refreshSave?.();
    };
    const move = (i: number, d: number) => {
      const j = i + d;
      if (j < 0 || j >= items.length) return;
      const next = items.slice();
      [next[i], next[j]] = [next[j], next[i]];
      items = next;
      showPhotos();
    };
    const removeAt = (i: number) => {
      const it = items[i];
      if (it.slot !== undefined && !confirm(`${items.length > 1 ? `${i + 1}枚目の` : ''}写真を外しますか？（保存するまでドライブは変わりません）`)) return;
      items = items.filter((_, k) => k !== i);
      if (!savedItems.includes(it)) URL.revokeObjectURL(it.url);
      showPhotos();
    };

    const status = h('p', { class: 'small', role: 'status' });
    const badge = h('span', { class: 'badge' });

    /** 撮影日の記録に、選んだ写真を持って移る */
    const moveTo = (d: Ymd, picked: Item[]) => {
      const left = picked.filter((p) => items.includes(p));
      if (!left.length) return;
      const there = this.state.days.get(d)?.photoCount ?? (this.state.days.get(d)?.hasPhoto ? 1 : 0);
      if (there && !confirm(`${formatJa(d)}にはもう写真が${there}枚あります。この写真を足しますか？（${MAX_PHOTOS}枚まで。保存するまでドライブは変わりません）`)) return;
      const carryText = !files && textDirty && textarea.value.trim() ? textarea.value : null;
      this.carry = { date: d, photos: left.map((p) => (p as Item & { processed: ProcessedPhoto & { name: string } }).processed), text: carryText };
      items = items.filter((p) => !left.includes(p));
      photoDirty = !sameItems(items, savedItems);
      if (carryText !== null) textDirty = false;
      location.hash = `#/day/${d}`;
    };

    const toItem = (p: ProcessedPhoto & { name: string }): Item => Object.assign(
      { blob: p.blob, width: p.width, height: p.height, originalName: p.name, originalOrientation: p.orientation, thumb: p.thumb, url: URL.createObjectURL(p.blob) },
      { processed: p },
    );

    const onFile = async (input: HTMLInputElement) => {
      const all = [...(input.files ?? [])];
      input.value = '';
      if (!all.length) return;
      const room = MAX_PHOTOS - items.length;
      const list = all.slice(0, Math.max(0, room));
      if (!list.length) { status.textContent = `写真は${MAX_PHOTOS}枚までです。足す時は、先にどれかを外してください。`; return; }
      status.textContent = '写真を整えています…';
      suggest.replaceChildren();
      const added: Item[] = [];
      const taken = new Set<string>();
      try {
        for (const file of list) {
          const p = await processPhoto(file);
          const it = toItem({ ...p, name: file.name });
          added.push(it);
          items = [...items, it];
          if (p.dateTaken && isYmd(p.dateTaken)) taken.add(p.dateTaken);
        }
        status.textContent = all.length > list.length ? `写真は${MAX_PHOTOS}枚までなので、選んだうち${list.length}枚だけ入れました。` : '';
        showPhotos();
        // 撮影日の候補: 足した写真の撮影日がみな同じで、この日と違う時
        const d = taken.size === 1 ? [...taken][0] : null;
        if (d && d !== date && added.every((a) => (a as Item & { processed: ProcessedPhoto }).processed.dateTaken === d)) {
          suggest.replaceChildren(
            h('p', {}, `この写真${added.length > 1 ? `（${added.length}枚）` : ''}の撮影日は ${formatJa(d)}です。`),
            h('div', { class: 'suggest-row' },
              h('button', { class: 'btn', type: 'button', onclick: () => moveTo(d, added) }, '撮影日の記録にする'),
              h('button', { class: 'btn link', type: 'button', onclick: () => suggest.replaceChildren() }, 'この日のままにする'),
            ),
          );
        }
      } catch (e) {
        showPhotos();
        status.textContent = e instanceof Error ? e.message : '写真を読み込めませんでした';
      }
    };
    const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden', id: 'pick-camera' }) as HTMLInputElement;
    // ギャラリーは何枚かまとめて選べる（iPad の Safari でも、写真の一覧で複数を選べる）
    const gallery = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'visually-hidden', id: 'pick-gallery' }) as HTMLInputElement;
    camera.addEventListener('change', () => onFile(camera));
    gallery.addEventListener('change', () => onFile(gallery));
    let refreshSave: (() => void) | null = null;

    // 文章のフォント（その日ごと。選ばなければ本を作る画面の本文フォント）
    const bookFont = BODY_FONTS.find((f) => f.id === loadBodyFontChoice())!;
    const fontSel = fontPicker({
      id: 'day-font',
      title: '文章のフォント',
      choices: [{ value: '', label: `本の設定に合わせる（${bookFont.label}）`, note: '本を作る画面で選んだフォント' }, ...fontChoices(BODY_FONTS)],
      value: entry?.font && BODY_FONTS.some((f) => f.id === entry!.font) ? entry.font : '',
    });

    const textarea = h('textarea', { id: 'diary-text', rows: 7, placeholder: `今日のこと（${MAX_GRAPHEMES}字まで）`, 'aria-describedby': 'counter text-warn' }) as HTMLTextAreaElement;
    textarea.value = entry?.text ?? '';
    // 入力欄は Noto Sans JP のまま。選んだフォントでの見え方は、下のプレビュー（PDF と同じ描き方）で見せる
    textarea.style.fontFamily = `${notoFamily()}, system-ui, sans-serif`;
    const textPreview = h('div', { class: 'text-preview', 'aria-live': 'off' });
    /** 文字を小さくした日だけ出す一言（「文字の大きさ 9.5pt」） */
    const sizeNote = h('p', { class: 'size-note', 'aria-live': 'polite' });
    /** プレビューで測った行数と字の大きさ（フォントを読む前は null。読む前は目安で知らせる） */
    let exact: { lines: number; maxLines: number; size: number } | null = null;
    let previewSeq = 0;
    const applyFont = async () => {
      const id = fontSel.value || bookFont.id;
      const seq = ++previewSeq;
      try {
        const r = await this.drawDayText(textPreview, normalizeText(textarea.value), id, { page: true });
        if (seq !== previewSeq || !r) return;
        exact = r;
        updateSave();
      } catch (e) {
        if (seq !== previewSeq) return;
        textPreview.replaceChildren(h('p', { class: 'small muted' }, e instanceof Error ? e.message : String(e)));
      }
    };
    let previewTimer = 0;
    const schedulePreview = () => {
      clearTimeout(previewTimer);
      previewTimer = window.setTimeout(() => void applyFont(), 120);
    };
    fontSel.addEventListener('change', () => {
      fontDirty = fontSel.value !== (entry?.font ?? '');
      exact = null;
      void applyFont();
      updateSave();
    });

    // 撮影日から移ってきた写真・前に保存できなかった文章
    showPhotos();
    if (this.carry?.date === date) {
      const c = this.carry;
      this.carry = null;
      const had = items.length;
      const room = MAX_PHOTOS - had;
      items = [...items, ...c.photos.slice(0, Math.max(0, room)).map(toItem)];
      showPhotos();
      if (c.text !== null && !entry) { textarea.value = c.text; textDirty = true; }
      status.textContent = c.photos.length > room
        ? `写真は${MAX_PHOTOS}枚までなので、移した写真のうち${Math.max(0, room)}枚だけ入れました。保存してください。`
        : had ? '写真を足しました（保存するまでドライブの写真は変わりません）。' : '撮影日の記録に写真を移しました。保存してください。';
    }
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey) ?? 'null');
      if (draft && typeof draft.text === 'string' && draft.text !== (entry?.text ?? '')) {
        textarea.value = draft.text;
        if (typeof draft.font === 'string') fontSel.value = draft.font;
        textDirty = true;
        fontDirty = fontSel.value !== (entry?.font ?? '');
        status.textContent = '前に保存できなかった文章を戻しました。写真は戻せないので、選び直してください。';
      }
    } catch { /* 下書きなし */ }

    const counter = h('p', { id: 'counter', class: 'counter', 'aria-live': 'polite' });
    const textWarn = h('p', { id: 'text-warn', class: 'small warn', 'aria-live': 'polite' });
    const saveBtn = h('button', { class: 'btn primary', onclick: () => save() }, '保存する') as HTMLButtonElement;
    const updateSave = (refreshSave = () => {
      const text = normalizeText(textarea.value);
      const n = graphemeCount(text);
      const left = MAX_GRAPHEMES - n;
      counter.textContent = left >= 0 ? `残り ${left} 字` : `${-left} 字オーバー`;
      counter.classList.toggle('over', left < 0);
      const warns: string[] = [];
      const bad = findUnprintable(text);
      if (bad.length) warns.push(`印刷できない字があります: ${bad.join(' ')}（PDF では「〓」になるか、省かれます）`);
      const est = exact ? { ...exact, overflow: exact.lines > exact.maxLines } : estimateLines(text);
      if (est.overflow) warns.push(`文字を${MIN_TEXT_SIZE}ptまで小さくしても、PDF では${exact ? '' : '約'}${est.lines}行になり、${est.maxLines}行を超えた分は印刷されません。改行を減らしてください。`);
      // 文字を小さくした日だけ、プレビューの下に大きさを出す（11pt の日は出さない）。プレビューを描き直すまでは前の値のまま（目安とのちらつきを避ける）
      if (exact || !text.trim()) sizeNote.textContent = text.trim() && exact && exact.size < DIARY.textSize ? `文字の大きさ ${exact.size}pt` : '';
      textWarn.replaceChildren(...warns.flatMap((w, i) => (i ? [h('br'), w] : [w])));
      const saved = this.state.days.has(date);
      saveBtn.disabled = left < 0 || (!dirty() && saved);
      badge.textContent = failed ? '保存できていません' : dirty() ? '未保存' : saved ? '保存済み' : '';
      badge.className = `badge ${failed ? 'bad' : dirty() ? 'pending' : 'ok'}`;
      // 保存のあとに書き換えたら、「保存しました」を消す（まだ保存していないため）
      if (dirty() && status.textContent?.startsWith('保存しました')) status.textContent = '';
    });
    textarea.addEventListener('input', () => {
      textDirty = true;
      exact = null;
      updateSave();
      schedulePreview();
    });
    updateSave();
    void applyFont();

    const save = async () => {
      const text = normalizeText(textarea.value);
      if (graphemeCount(text) > MAX_GRAPHEMES) return;
      const notes: string[] = [];
      const bad = findUnprintable(text);
      if (bad.length) notes.push(`次の字は印刷できません（PDF では「〓」になるか、省かれます）: ${bad.join(' ')}`);
      const est = exact ? { ...exact, overflow: exact.lines > exact.maxLines } : estimateLines(text);
      if (est.overflow) notes.push(`この文章は、文字を${MIN_TEXT_SIZE}ptまで小さくしても PDF で${exact ? '' : '約'}${est.lines}行になり、${est.maxLines}行を超えた分は印刷されません（文字はそれより小さくしません）。`);
      if (this.state.days.has(date) && !overwriteOk) {
        const before = savedItems.length;
        const photoNote = !photoDirty ? '' : !items.length ? '（写真を外します）' : before ? `（写真を${items.length}枚にします）` : '';
        notes.push(`${formatJa(date)}にはもう記録があります。上書きします${photoNote}。`);
      }
      if (notes.length && !confirm(`${notes.join('\n\n')}\n\nこのまま保存しますか？`)) return;
      overwriteOk = true;
      saveBtn.disabled = true;
      status.textContent = 'Google ドライブに保存しています…';
      const font = fontSel.value || null;
      try {
        const res = await this.relay!.saveDay({
          date,
          text,
          previous: entry,
          // 写真を変えた時だけ写真の並びを渡す（置き場が変わる写真だけ送る）
          photos: photoDirty ? items.map(({ url: _u, ...p }) => p) : undefined,
          makeThumb,
          font,
        });
        const firstChanged = savedItems[0] !== items[0];
        // ドライブの置き場を覚え直す（次に保存する時に、送り直さないため）
        const metas = photoMetas(res.entry);
        if (photoDirty) items = items.map((it, i) => Object.assign(it, { slot: metas[i]?.slot ?? (i === 0 ? 1 : undefined) }));
        if (firstChanged) {
          const old = this.thumbs.get(date);
          if (old) URL.revokeObjectURL(old);
          if (items[0]) {
            const t = items[0].thumb ?? (await makeThumb(items[0].blob));
            this.thumbs.set(date, t ? URL.createObjectURL(t) : null);
          } else {
            this.thumbs.delete(date);
          }
        }
        const photos = await Promise.all(items.map(async (it) => ({ blob: it.blob, bytes: new Uint8Array(await it.blob.arrayBuffer()), width: it.width, height: it.height, slot: it.slot, meta: metas[items.indexOf(it)] })));
        this.state.days.set(date, res.info);
        this.dayCache.set(date, { entry: res.entry, photo: photos[0] ?? null, photos });
        entry = res.entry;
        for (const it of savedItems) if (!items.includes(it)) URL.revokeObjectURL(it.url);
        savedItems = items.slice();
        photoDirty = textDirty = fontDirty = false;
        failed = false;
        try { localStorage.removeItem(draftKey); } catch { /* 無視 */ }
        rememberDayFont(date, font);
        status.textContent = `保存しました（${new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}）`;
        updateSave();
      } catch (e) {
        // 入力はそのまま。文章は端末にも残す（画面を閉じても、次に開いた時に戻す）
        failed = true;
        try { localStorage.setItem(draftKey, JSON.stringify({ text, font: fontSel.value })); } catch { /* 無視 */ }
        status.textContent = `保存できませんでした: ${e instanceof Error ? e.message : String(e)}（入力はそのまま残っています。もう一度「保存する」を押してください）`;
        saveBtn.disabled = false;
        updateSave();
      }
    };

    const del = files
      ? h(
          'button',
          {
            class: 'btn link danger',
            onclick: async () => {
              if (!confirm(`${formatJa(date)}の記録を削除しますか？（Google ドライブのゴミ箱に移ります）`)) return;
              try {
                await this.relay!.deleteDay(date, photoMetas(entry).map((m) => m.slot!).filter((x) => x !== 1));
                this.state.days.delete(date);
                this.dayCache.delete(date);
                this.thumbs.delete(date);
                photoDirty = textDirty = fontDirty = false;
                location.hash = '#/calendar';
              } catch (e) {
                status.textContent = e instanceof Error ? e.message : String(e);
              }
            },
          },
          'この日の記録を削除',
        )
      : null;

    this.leaveGuard = () => !dirty() || confirm('保存していない変更があります。移動しますか？');

    // ママからのコメント（ある日だけ。最初は閉じておく。印刷には出さない）
    const commentSlot = h('div', { class: 'mama-comment-slot' });
    let shown: DayComment | null = null;
    const showComment = () => {
      const c = this.comments.get(date);
      const old = commentSlot.querySelector('details');
      if (!c) { commentSlot.replaceChildren(); shown = null; return; }
      if (old && shown && shown.text === c.text && shown.updatedAt === c.updatedAt && samePhotos(shown.photos, c.photos)) return;
      shown = c;
      commentSlot.replaceChildren(this.commentView(date, c, !!old?.open));
    };
    showComment();
    this.onCommentsChanged = showComment;

    this.mount(
      this.header(formatJa(date), {
        back: '#/calendar',
        actions: [
          h('a', { class: 'bar-btn', href: `#/day/${addDays(date, -1)}`, 'aria-label': '前の日' }, '‹'),
          h('a', { class: 'bar-btn', href: `#/day/${addDays(date, 1)}`, 'aria-label': '次の日' }, '›'),
        ],
      }),
      h(
        'main',
        { class: 'page editor' },
        date === today() ? null : h('p', { class: 'small' }, h('a', { href: `#/day/${today()}` }, '今日の記録へ')),
        preview,
        dpiNote,
        strip,
        countNote,
        h(
          'div',
          { class: 'pick-row' },
          camLabel,
          galLabel,
          camera,
          gallery,
        ),
        suggest,
        h('div', { class: 'text-head' }, h('label', { class: 'field-label', for: 'diary-text' }, '文章'), badge),
        withWhitespaceMarks(textarea),
        counter,
        textWarn,
        h('div', { class: 'field font-row' }, h('label', { for: 'day-font' }, '文章のフォント'), fontSel),
        textPreview,
        sizeNote,
        h('div', { class: 'save-row' }, saveBtn),
        status,
        commentSlot,
        h('p', { class: 'small muted' }, h('a', { href: '#/calendar' }, 'カレンダー（一覧）へ')),
        del,
      ),
    );
  }

  /**
   * 記録の画面の「ママからのコメント」の折りたたみ。文面の下に写真を並べる。
   * 写真は折りたたみを開いた時に初めて読む（開かない限り、写真の get を送らない）。押すと大きく見る。
   */
  private commentView(date: Ymd, c: DayComment, open: boolean): HTMLElement {
    const photos = c.photos ?? [];
    const grid = photos.length
      ? h('div', { class: 'mama-comment-photos', 'data-count': String(photos.length) },
          ...photos.map((p, i) => h('button', {
            type: 'button',
            class: 'mama-comment-photo',
            'aria-label': `ママからの写真 ${i + 1}枚目を大きく見る`,
            style: p.width && p.height ? `aspect-ratio:${p.width}/${p.height}` : undefined,
          })))
      : null;
    const details = h('details', { class: 'mama-comment', open },
      h('summary', {}, 'ママからのコメント', photos.length ? h('span', { class: 'mama-comment-count' }, `（写真${photos.length}枚）`) : null),
      c.text ? h('div', { class: 'mama-comment-text' }, c.text) : null,
      grid,
    ) as HTMLDetailsElement;
    let loaded = false;
    const load = () => {
      if (loaded || !details.open || !grid) return;
      loaded = true;
      const buttons = [...grid.children] as HTMLButtonElement[];
      photos.forEach((p, i) => {
        const btn = buttons[i];
        btn.classList.add('loading');
        void this.commentPhotoUrl(date, p.slot, c.updatedAt).then((url) => {
          btn.classList.remove('loading');
          if (!url) { btn.replaceChildren(h('span', { class: 'small muted' }, '写真を読めませんでした')); btn.disabled = true; return; }
          btn.replaceChildren(h('img', { src: url, alt: `ママからの写真 ${i + 1}枚目` }));
          btn.onclick = () => this.showLightbox(url, `ママからの写真 ${i + 1}枚目`);
        });
      });
    };
    details.addEventListener('toggle', load);
    queueMicrotask(load);
    return details;
  }

  /** コメントの写真の object URL（同じ写真は1回だけ読む。読めなかった時は次に開いた時に読み直す） */
  private commentPhotoUrl(date: Ymd, slot: number, updatedAt: string): Promise<string | null> {
    const key = `${date}#${slot}#${updatedAt}`;
    let p = this.commentPhotoUrls.get(key);
    if (!p) {
      const relay = this.relay!;
      p = relay.getCommentPhoto(date, slot).then(
        (bytes) => (bytes ? URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' })) : null),
        () => null,
      );
      void p.then((u) => { if (!u) this.commentPhotoUrls.delete(key); });
      this.commentPhotoUrls.set(key, p);
    }
    return p;
  }

  /** 写真を画面いっぱいに大きく見る（押すか Esc で閉じる） */
  private showLightbox(url: string, alt: string) {
    const dialog = h('dialog', { class: 'lightbox', 'aria-label': alt },
      h('img', { src: url, alt }),
      h('button', { type: 'button', class: 'lightbox-close', 'aria-label': '閉じる' }, '×'),
    ) as HTMLDialogElement;
    const close = () => { if (dialog.open) dialog.close(); dialog.remove(); };
    dialog.addEventListener('click', close);
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  // ---------- バックアップ（ZIP）と復元 ----------

  private renderBackup() {
    const status = h('p', { class: 'small', role: 'status' });
    const out = h('div', {});
    const exportBtn = h('button', { class: 'btn primary', type: 'button' }, 'ZIPに書き出す') as HTMLButtonElement;
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      out.replaceChildren();
      try {
        const dates = [...this.state.days.keys()].sort();
        if (!dates.length) throw new Error('ドライブに記録がありません。');
        let done = 0;
        const days: { date: Ymd; entry: DiaryEntryJson; photo: Uint8Array | null; photos: Uint8Array[] }[] = [];
        status.textContent = `ドライブから読んでいます… 0/${dates.length}`;
        await mapLimit(dates, 3, async (d) => {
          const day = await this.getDay(d);
          if (day) days.push({ date: d, entry: day.entry, photo: day.photo?.bytes ?? null, photos: day.photos.map((p) => p.bytes) });
          status.textContent = `ドライブから読んでいます… ${++done}/${dates.length}`;
        });
        // コメントはドライブの最新を入れる（読めなければ書き出さない）
        this.comments = await this.relay!.getComments();
        this.commentsLoadedAt = Date.now();
        // コメントの写真（並び順。読めなかった写真は入れない）
        const commentPhotos = new Map<Ymd, Uint8Array[]>();
        const withPhotos = [...this.comments].filter(([, c]) => c.photos?.length);
        let cdone = 0;
        for (const [d, c] of withPhotos) {
          status.textContent = `ママからのコメントの写真を読んでいます… ${cdone}/${withPhotos.length}`;
          const list: Uint8Array[] = [];
          for (const p of c.photos!) {
            const bytes = await this.relay!.getCommentPhoto(d, p.slot);
            if (bytes) list.push(bytes);
          }
          commentPhotos.set(d, list);
          cdone++;
        }
        const blob = new Blob(makeBackupParts(days, new Date(), this.comments, commentPhotos) as BlobPart[], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        status.textContent = '';
        out.replaceChildren(
          h('p', {}, `できました: ${days.length}日分（写真${days.reduce((n, d) => n + d.photos.length, 0)}枚${this.comments.size ? `、ママからのコメント${this.comments.size}日分` : ''}${commentPhotos.size ? `（写真${[...commentPhotos.values()].reduce((n, l) => n + l.length, 0)}枚）` : ''}）、${(blob.size / 1024 / 1024).toFixed(1)}MB`),
          h('a', { class: 'btn primary', href: url, download: `photo-diary-backup_${today()}.zip` }, 'ZIPを保存する'),
        );
      } catch (e) {
        status.textContent = e instanceof Error ? e.message : String(e);
      } finally {
        exportBtn.disabled = false;
      }
    });

    const file = h('input', { type: 'file', id: 'restore-file', accept: '.zip,application/zip' }) as HTMLInputElement;
    const policy = h('select', { id: 'restore-policy' },
      h('option', { value: 'skip' }, 'ドライブにすでにある日はとばす'),
      h('option', { value: 'overwrite' }, 'ドライブにすでにある日も、ZIP の内容で上書きする'),
    ) as HTMLSelectElement;
    const restoreInfo = h('div', { role: 'status' });
    const restoreBtn = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'ドライブに戻す') as HTMLButtonElement;
    let restoreDays: RestoreDay[] = [];
    let restoreComments: CommentMap = new Map();
    let restoreCommentPhotos = new Map<Ymd, (() => Promise<Uint8Array>)[]>();
    file.addEventListener('change', async () => {
      restoreDays = [];
      restoreComments = new Map();
      restoreCommentPhotos = new Map();
      restoreBtn.disabled = true;
      restoreInfo.replaceChildren();
      const f = file.files?.[0];
      if (!f) return;
      try {
        const got = await readBackupAll(new Uint8Array(await f.arrayBuffer()));
        restoreDays = got.days;
        restoreComments = got.comments;
        restoreCommentPhotos = got.commentPhotos;
        const exists = restoreDays.filter((d) => this.state.days.has(d.date)).length;
        const commentNote = restoreComments.size ? `ママからのコメント${restoreComments.size}日分。` : '';
        restoreInfo.replaceChildren(h('p', {}, restoreDays.length
          ? `${restoreDays.length}日分（${restoreDays[0].date} 〜 ${restoreDays[restoreDays.length - 1].date}、写真${restoreDays.reduce((n, d) => n + d.photos.length, 0)}枚）。うち${exists}日は、ドライブにもう記録があります。${commentNote}`
          : `日記は入っていません。${commentNote}`));
        restoreBtn.disabled = false;
      } catch (e) {
        restoreInfo.replaceChildren(h('p', { class: 'error' }, e instanceof Error ? e.message : String(e)));
      }
    });
    restoreBtn.addEventListener('click', async () => {
      const overwrite = policy.value === 'overwrite';
      const targets = restoreDays.filter((d) => overwrite || !this.state.days.has(d.date));
      const over = targets.filter((d) => this.state.days.has(d.date)).length;
      // コメントはドライブの最新と合わせる（すでにある日は、上書きを選んだ時だけ ZIP の内容にする）
      let mergedComments: { map: CommentMap; changed: number; dates: Ymd[] } = { map: this.comments, changed: 0, dates: [] };
      if (restoreComments.size) {
        try {
          this.comments = await this.relay!.getComments();
          this.commentsLoadedAt = Date.now();
          mergedComments = mergeComments(this.comments, restoreComments, overwrite);
        } catch (e) {
          restoreInfo.append(h('p', { class: 'error' }, `ドライブのコメントを読めませんでした: ${e instanceof Error ? e.message : String(e)}`));
          return;
        }
      }
      if (!targets.length && !mergedComments.changed) { restoreInfo.append(h('p', {}, '戻す日がありません（すべてドライブにあります）。')); return; }
      const what = [targets.length ? `${targets.length}日分${over ? `（うち${over}日は上書き）` : ''}` : '', mergedComments.changed ? `ママからのコメント${mergedComments.changed}日分` : ''].filter(Boolean).join('と');
      if (!confirm(`${what}をドライブに戻します。よろしいですか？`)) return;
      restoreBtn.disabled = true;
      const errors: string[] = [];
      let done = 0;
      let commentsDone = 0;
      let commentError = '';
      if (mergedComments.changed) {
        status.textContent = 'ママからのコメントを戻しています…';
        try {
          // コメントの写真を先に送る（置き場は決め直す）。ドライブにあった日の前の写真は、コメントを保存したあとで消す
          const map: CommentMap = new Map(mergedComments.map);
          const removes: [Ymd, number[]][] = [];
          for (const d of mergedComments.dates) {
            const c = map.get(d)!;
            const items: { blob: Blob; width: number; height: number }[] = [];
            for (const read of restoreCommentPhotos.get(d) ?? []) {
              const bytes = await read();
              const size = readJpegSize(bytes);
              if (size) items.push({ blob: new Blob([bytes as BlobPart], { type: 'image/jpeg' }), ...size });
            }
            const stored = await this.relay!.storeCommentPhotos(d, items, this.comments.get(d)?.photos ?? []);
            const { photos: _p, ...rest } = c;
            if (rest.text || stored.photos.length) map.set(d, { ...rest, ...(stored.photos.length ? { photos: stored.photos } : {}) });
            else map.delete(d);
            removes.push([d, stored.remove]);
          }
          await this.relay!.saveComments(map);
          for (const [d, slots] of removes) await this.relay!.deleteCommentPhotos(d, slots);
          this.comments = map;
          commentsDone = mergedComments.changed;
        } catch (e) {
          commentError = `ママからのコメントを戻せませんでした: ${e instanceof Error ? e.message : String(e)}（もう一度「ドライブに戻す」を押すと、やり直せます）`;
        }
      }
      for (const d of targets) {
        status.textContent = `ドライブに戻しています… ${done}/${targets.length}`;
        try {
          const photos: SavePhoto[] = [];
          for (const read of d.photos) {
            const bytes = await read();
            const size = readJpegSize(bytes);
            if (!size) throw new Error('写真を読めません');
            photos.push({ blob: new Blob([bytes as BlobPart], { type: 'image/jpeg' }), ...size });
          }
          const had = this.state.days.get(d.date);
          const previous = { createdAt: d.createdAt ?? '', photoMeta: null } as unknown as DiaryEntryJson;
          const res = await this.relay!.saveDay({
            date: d.date,
            text: normalizeText(d.text),
            previous,
            photos,
            makeThumb,
            // ドライブにあった日は、前の写真の置き場（2枚目から）も見直す
            clearSlots: !!had && (had.photoCount ?? 0) > 1,
            font: d.font ?? null,
          });
          this.state.days.set(d.date, res.info);
          this.dayCache.delete(d.date);
          const old = this.thumbs.get(d.date);
          if (old) URL.revokeObjectURL(old);
          this.thumbs.delete(d.date);
        } catch (e) {
          errors.push(`${d.date}: ${e instanceof Error ? e.message : String(e)}`);
        }
        done++;
      }
      status.textContent = '';
      restoreInfo.append(
        h('p', {}, `${done - errors.length}日分を戻しました。${commentsDone ? `ママからのコメント${commentsDone}日分も戻しました。` : ''}`),
        commentError ? h('p', { class: 'error' }, commentError) : '',
        errors.length ? h('div', { class: 'error' }, h('p', {}, `${errors.length}日分は戻せませんでした（もう一度「ドライブに戻す」を押すと、やり直せます）:`), h('ul', {}, ...errors.map((x) => h('li', {}, x)))) : '',
      );
      restoreBtn.disabled = false;
    });

    this.mount(
      this.header('バックアップと復元', { back: '#/calendar' }),
      h(
        'main',
        { class: 'page backup' },
        h('h2', {}, 'ZIPに書き出す'),
        h('p', { class: 'small' }, `ドライブにある全部の記録（${this.state.days.size}日分）の文章と写真を、1つの ZIP ファイルにします。中身は日ごとの JSON（文章）と JPEG（写真）です。`),
        exportBtn,
        out,
        h('h2', {}, 'ZIPから戻す'),
        h('p', { class: 'small' }, 'このアプリで書き出した ZIP を選ぶと、中の記録を Google ドライブに保存し直します。'),
        h('div', { class: 'field' }, h('label', { for: 'restore-file' }, 'バックアップの ZIP'), file),
        h('div', { class: 'field' }, h('label', { for: 'restore-policy' }, 'すでにある日'), policy),
        restoreInfo,
        restoreBtn,
        status,
      ),
    );
  }

  // ---------- PDF 書き出し ----------

  private renderExport() {
    const dates = [...this.state.days.keys()].sort();
    const { first, last } = monthBounds(this.state.month.y, this.state.month.m);
    const from = h('input', { type: 'date', id: 'from', value: dates.find((d) => d >= first) ? first : dates[0] ?? first }) as HTMLInputElement;
    const to = h('input', { type: 'date', id: 'to', value: dates.find((d) => d >= first) ? last : dates[dates.length - 1] ?? last }) as HTMLInputElement;
    const title = h('input', { type: 'text', id: 'title', value: '写真日記', maxlength: 40 }) as HTMLInputElement;
    const binding = h(
      'select',
      { id: 'binding' },
      h('option', { value: 'perfect' }, '無線綴じ（本文20〜500ページ）'),
      h('option', { value: 'saddle' }, '中綴じ（4〜48ページ）'),
    ) as HTMLSelectElement;
    const covers = h('input', { type: 'checkbox', id: 'covers', checked: true }) as HTMLInputElement;
    const choice = loadCoverChoice();
    const coverBox = h('div', { class: 'cover-picker' });
    let fontId = loadFontChoice();
    const fontSelect = fontPicker({ id: 'title-font', title: '表紙の文字のフォント', choices: fontChoices(TITLE_FONTS), value: fontId });
    const fontNote = h('p', { class: 'small muted', role: 'status' });
    let previewFamily = '';
    let bodyFontId = loadBodyFontChoice();
    const bodyFontSelect = fontPicker({ id: 'body-font', title: '本文と日付のフォント', choices: fontChoices(BODY_FONTS), value: bodyFontId });
    const bodyFontNote = h('p', { class: 'small muted', role: 'status' });
    const sampleText = '朝から雪。駅までの道で、子どもたちが小さな雪だるまを作っていた。';
    const bodySample = h('div', { class: 'font-sample text-preview', 'data-font': bodyFontId }, sampleText);
    const applyBodyFont = async () => {
      bodyFontNote.textContent = '';
      bodySample.dataset.font = bodyFontId;
      try {
        // PDF と同じ描き方（対応表と輪郭、ない字は Noto Sans JP）で見本を描く
        await this.drawDayText(bodySample, sampleText, bodyFontId);
      } catch (e) {
        bodySample.replaceChildren(sampleText);
        bodyFontNote.textContent = e instanceof Error ? e.message : String(e);
      }
    };
    bodyFontSelect.addEventListener('change', () => {
      bodyFontId = bodyFontSelect.value;
      try { localStorage.setItem(BODY_FONT_STORE, bodyFontId); } catch { /* 無視 */ }
      void applyBodyFont();
      invalidate();
    });
    const applyFont = async () => {
      const def = TITLE_FONTS.find((f) => f.id === fontId)!;
      fontNote.textContent = '';
      previewFamily = '';
      if (def.system) {
        try {
          previewFamily = await this.systemCssFamily(def);
        } catch (e) {
          fontNote.textContent = e instanceof Error ? e.message : String(e);
        }
      } else if (def.file) {
        try {
          const bytes = await this.loadTitleFont(def);
          previewFamily = await this.registerFontFace(def, bytes!);
          // 先に補うフォント（かもめ明朝 → しっぽり明朝）も並べる
          const fb = def.fallbackId ? findFont(def.fallbackId) : undefined;
          if (fb?.file) previewFamily = `${previewFamily}', '${await this.registerFontFace(fb, (await this.loadTitleFont(fb))!)}`;
        } catch (e) {
          fontNote.textContent = e instanceof Error ? e.message : String(e);
        }
      }
      renderPicker();
      update();
    };
    fontSelect.addEventListener('change', () => {
      fontId = fontSelect.value;
      try { localStorage.setItem(FONT_STORE, fontId); } catch { /* 無視 */ }
      void applyFont();
    });
    void applyBodyFont();
    const folio = h('input', { type: 'checkbox', id: 'folio', checked: true }) as HTMLInputElement;
    const brighten = h('input', { type: 'checkbox', id: 'brighten', checked: true }) as HTMLInputElement;
    const summary = h('p', { class: 'summary', role: 'status' });
    const progress = h('p', { class: 'small', role: 'status' });
    const result = h('div', { class: 'result' });
    /** ヒラギノ明朝を使う時は、押した直後に読み始める（権限の確認は、押した直後でないと出ない） */
    const startSystemFonts = () => {
      const ids = new Set([bodyFontId, ...(covers.checked ? [fontId] : []), ...[...this.state.days.keys()].map((d) => this.dayFontOf(d))]);
      for (const def of [...BODY_FONTS, ...TITLE_FONTS]) if (def.system && ids.has(def.id)) void this.loadSystemFont(def);
    };
    const go = h('button', { class: 'btn primary', onclick: () => { startSystemFonts(); void run(false); } }, 'PDFを作る') as HTMLButtonElement;
    const checkBtn = h('button', { class: 'btn', type: 'button', onclick: () => { startSystemFonts(); void runCheck(); } }, 'チェックとプレビュー') as HTMLButtonElement;
    const monthly = h('input', { type: 'checkbox', id: 'monthly' }) as HTMLInputElement;
    const volBox = h('div', { class: 'volumes' });
    const checkBox = h('div', { class: 'checks', 'aria-live': 'polite' });
    const previewBox = h('div', { class: 'body-preview' });
    /** チェックした時の設定（変わったらチェックし直す） */
    let checked: { key: string; check: BookCheck; entries: PrintEntry[] } | null = null;
    const settingsKey = () => JSON.stringify([from.value, to.value, binding.value, covers.checked, folio.checked, bodyFontId, fontId, choice.front, choice.back, title.value]);
    const invalidate = () => {
      if (checked && checked.key !== settingsKey()) {
        checked = null;
        checkBox.replaceChildren();
        previewBox.replaceChildren();
      }
    };

    const selected = () => dates.filter((d) => d >= from.value && d <= to.value);
    const update = () => {
      const b = binding.value as Binding;
      if (b === 'perfect') covers.checked = true;
      covers.disabled = b === 'perfect';
      coverBox.hidden = !covers.checked;
      const n = selected().length;
      try {
        const plan = planPages(n, b, covers.checked);
        summary.textContent = `${n}日分 → 全${plan.totalPages}ページ（${covers.checked ? '表紙・裏表紙＋' : ''}本文${plan.bodyPages}ページ${plan.blankPages ? `、うち白紙${plan.blankPages}ページ` : ''}）`;
        summary.classList.remove('error');
        go.disabled = false;
        volBox.replaceChildren();
      } catch (e) {
        summary.textContent = e instanceof PageCountError ? e.message : String(e);
        summary.classList.add('error');
        go.disabled = true;
        const max = b === 'saddle' ? 48 : 500;
        volBox.replaceChildren();
        if (n > max) {
          const vols = splitVolumes(selected(), b, covers.checked);
          volBox.append(
            h('p', {}, `${vols.length}冊に分けて作ることをおすすめします（月の途中で切らないように分けています）:`),
            h('ol', {}, ...vols.map((v, i) =>
              h('li', {},
                `${formatJaShort(v.from)} 〜 ${formatJaShort(v.to)}（${v.days}日）`,
                h('button', {
                  class: 'btn small', type: 'button',
                  onclick: () => { from.value = v.from; to.value = v.to; update(); renderPicker(); },
                }, `${i + 1}冊目の期間にする`),
              ),
            )),
          );
        }
      }
      invalidate();
    };
    [from, to, binding, covers, folio].forEach((el) => el.addEventListener('change', update));
    title.addEventListener('input', invalidate);
    title.addEventListener('input', () => renderPicker());

    // 表紙・裏表紙の選択（480px の版を並べる。PDF を作る時だけ高解像度版を読む）
    const renderPicker = () => {
      const periodText = `${from.value.replaceAll('-', '.')} 〜 ${to.value.replaceAll('-', '.')}`;
      const strip = (kind: 'front' | 'back') =>
        h(
          'div',
          { class: 'thumbs', role: 'radiogroup', 'aria-label': kind === 'front' ? '表紙の素材' : '裏表紙の素材' },
          ...COVER_KEYS.map((k) =>
            h(
              'button',
              {
                type: 'button',
                class: 'thumb',
                role: 'radio',
                'aria-checked': String(choice[kind] === k),
                'aria-label': `素材${k}: ${COVER_ARTS[k].note}`,
                onclick: () => {
                  choice[kind] = k;
                  saveCoverChoice(choice);
                  renderPicker();
                  invalidate();
                },
              },
              h('img', { src: thumbUrl(COVER_ARTS[k]), alt: '', loading: 'lazy' }),
              h('span', {}, k),
            ),
          ),
        );
      coverBox.style.setProperty('--title-font', previewFamily ? `'${previewFamily}', system-ui, sans-serif` : 'inherit');
      coverBox.replaceChildren(
        h('div', { class: 'cover-preview', 'aria-label': 'プレビュー' },
          coverPreview(COVER_ARTS[choice.front], title.value.trim() || '写真日記', periodText, '表紙'),
          coverPreview(COVER_ARTS[choice.back], null, periodText, '裏表紙'),
        ),
        h('p', { class: 'field-label' }, `表紙: 素材${choice.front}`),
        strip('front'),
        h('p', { class: 'field-label' }, `裏表紙: 素材${choice.back}`),
        strip('back'),
        h('p', { class: 'small muted' }, 'プレビューはおおよその見た目です。'),
      );
    };
    from.addEventListener('change', renderPicker);
    to.addEventListener('change', renderPicker);
    renderPicker();
    update();
    void applyFont();

    const fetchBytes = async (url: string) => {
      const cached = this.fontCache.get(url);
      if (cached) return cached;
      const r = await fetch(url);
      if (!r.ok) throw new Error(`${url} を読み込めませんでした`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (!url.includes('/covers/')) this.fontCache.set(url, bytes);
      return bytes;
    };

    /** 絵文字の絵を、書き出しで使った分だけページから読む（読めなかった絵は返さない。PDF では「〓」） */
    const loadEmoji = async (keys: string[]) => {
      const out = new Map<string, Uint8Array>();
      let next = 0;
      const worker = async () => {
        while (next < keys.length) {
          const key = keys[next++];
          try {
            const r = await fetch(emojiUrl(key));
            if (r.ok) out.set(key, new Uint8Array(await r.arrayBuffer()));
          } catch { /* 読めなかった絵は「〓」にして知らせる */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, keys.length) }, worker));
      return out;
    };

    /** 日記とフォントを読み、PDF を作る材料をそろえる（チェックと書き出しで同じもの） */
    const loadInputs = async (): Promise<{ entries: PrintEntry[]; opts: Omit<BuildOptions, 'entries'> }> => {
      const days = selected();
      const entries: PrintEntry[] = [];
      let done = 0;
      progress.textContent = `日記を読み込んでいます… 0/${days.length}`;
      // 1日ずつ中継から読む（同時に3つまで。読んだ日は覚えておく）
      await mapLimit(days, 3, async (d) => {
        const day = await this.getDay(d);
        if (day) {
          const photos = day.photos.filter((p) => p.width && p.height).map((p) => ({ jpeg: p.bytes, width: p.width, height: p.height }));
          entries.push({
            date: d,
            text: day.entry.text,
            photos,
            font: day.entry.font,
          });
        }
        progress.textContent = `日記を読み込んでいます… ${++done}/${days.length}`;
      });
      entries.sort((a, b) => a.date.localeCompare(b.date));
      progress.textContent = 'フォントを読み込んでいます…';
      const set = { ...choice };
      const fontDef = TITLE_FONTS.find((f) => f.id === fontId)!;
      const bodyDef = BODY_FONTS.find((f) => f.id === bodyFontId)!;
      const legacyOf = async (def: TitleFontDef) => {
        if (!def.legacy) return null;
        const extra = def.legacy.extra;
        const extraBytes = extra ? await this.loadTitleFont({ id: extra.id, label: extra.label, file: extra.file, note: '' }) : null;
        return { map: def.legacy.map, extra: extra && extraBytes ? { bytes: extraBytes, map: extra.map } : undefined };
      };
      /** 先に補うフォントのファイル（かもめ明朝 → しっぽり明朝）。なければ null（Noto Sans JP で補う）。OS のフォントは補わない */
      const fallbackOf = async (list: TitleFontDef[], def: TitleFontDef) => {
        const fb = def.fallbackId && !def.system ? findFont(def.fallbackId) : undefined;
        return fb?.file ? this.loadTitleFont(fb) : null;
      };
      // OS のフォント（ヒラギノ明朝）は、Mac の Chrome で読めた時だけ埋め込む。読めなければ、書き出す前にたずねる
      const embedCff: Uint8Array[] = [];
      let substitute: boolean | null = null;
      const bytesOf = async (list: TitleFontDef[], def: TitleFontDef): Promise<Uint8Array | null> => {
        if (!def.system) return this.loadTitleFont(def);
        const bytes = await this.loadSystemFont(def);
        if (bytes) {
          if (!embedCff.includes(bytes)) embedCff.push(bytes);
          return bytes;
        }
        const fb = findFont(def.fallbackId!)!;
        substitute ??= confirm(`${def.label}はMacのChromeでだけ書き出せます。${fb.label}で代わりに書き出しますか？`);
        if (!substitute) throw new Error(`書き出しをやめました（${def.label}を読めませんでした）。`);
        return this.loadTitleFont(fb);
      };
      // 日ごとのフォント（記録の画面で選んだもの）
      const dayFonts: NonNullable<BuildOptions['dayFonts']> = {};
      for (const id of new Set(entries.map((e) => e.font).filter((f): f is string => !!f))) {
        const def = BODY_FONTS.find((f) => f.id === id);
        if (!def) continue;
        dayFonts[id] = { bytes: await bytesOf(BODY_FONTS, def), legacy: await legacyOf(def), fallback: await fallbackOf(BODY_FONTS, def) };
      }
      // たずねるのは1回だけにしたいので、OS のフォントは先に順に読む
      const bodyFontBytes = await bytesOf(BODY_FONTS, bodyDef);
      const titleFontBytes = covers.checked ? await bytesOf(TITLE_FONTS, fontDef) : null;
      const [bodyLegacy, bodyFontFallback, titleFontFallback, fontBytes, subsetWasm, frontJpeg, backJpeg] = await Promise.all([
        legacyOf(bodyDef),
        fallbackOf(BODY_FONTS, bodyDef),
        covers.checked ? fallbackOf(TITLE_FONTS, fontDef) : Promise.resolve(null),
        fetchBytes('./fonts/NotoSansJP-Regular.ttf'),
        fetchBytes(subsetWasmUrl),
        covers.checked ? fetchBytes(`./covers/${COVER_ARTS[set.front].file}`) : Promise.resolve(null),
        covers.checked ? fetchBytes(`./covers/${COVER_ARTS[set.back].file}`) : Promise.resolve(null),
      ]);
      const art = (key: string, jpeg: Uint8Array | null) => (jpeg ? coverArt(key, jpeg) : undefined);
      progress.textContent = '';
      return {
        entries,
        opts: {
          binding: binding.value as Binding,
          covers: covers.checked,
          title: title.value.trim() || '写真日記',
          from: from.value,
          to: to.value,
          folio: folio.checked,
          fontBytes,
          titleFontBytes,
          titleFontFallback,
          bodyFontBytes,
          bodyFontId,
          bodyFontFallback,
          bodyLegacy,
          dayFonts,
          embedCff,
          subsetWasm,
          loadEmoji,
          coverArt: covers.checked ? { front: art(set.front, frontJpeg), back: art(set.back, backJpeg) } : undefined,
          transformPhoto: brighten.checked ? (b) => brightenJpeg(b, DEFAULT_BRIGHTEN) : undefined,
        },
      };
    };

    /** 書き出し前のチェック（解像度・あふれ・印刷できない字・印刷面積率）と、本文ページのプレビュー */
    const runCheck = async (): Promise<{ check: BookCheck; entries: PrintEntry[]; opts: Omit<BuildOptions, 'entries'> } | null> => {
      checkBtn.disabled = go.disabled = true;
      try {
        const { entries, opts } = await loadInputs();
        progress.textContent = 'チェックしています…';
        const { checkBook } = await import('./pdf');
        const check = await checkBook({ ...opts, entries });
        checked = { key: settingsKey(), check, entries };
        progress.textContent = '';
        renderChecks(check);
        await renderPreview(check, entries);
        return { check, entries, opts };
      } catch (e) {
        progress.textContent = e instanceof Error ? e.message : String(e);
        return null;
      } finally {
        checkBtn.disabled = false;
        update();
      }
    };

    const tooBig = (c: BookCheck) => c.estimatedBytes > 1024 ** 3;
    const issueCount = (c: BookCheck) => c.lowDpi.length + c.overflow.length + c.unprintable.length + (c.areaRatio >= 0.5 ? 1 : 0) + (tooBig(c) ? 1 : 0);
    const renderChecks = (c: BookCheck) => {
      const item = (ok: boolean, label: string, detail: string, list: Node[] = []) =>
        h('li', { class: ok ? 'ok' : 'ng' }, h('span', { class: 'mark', 'aria-hidden': 'true' }, ok ? '✓' : '!'), h('div', {}, h('strong', {}, label), ' ', detail, list.length ? h('ul', {}, ...list) : null));
      const dayLink = (d: string, text: string) => h('li', {}, h('a', { href: `#/day/${d}` }, formatJa(d)), ` ${text}`);
      checkBox.replaceChildren(
        h('h3', {}, '書き出し前のチェック'),
        h('ul', { class: 'check-list' },
          item(!c.lowDpi.length, '写真の解像度', c.lowDpi.length ? `300dpi に届かない写真が${c.lowDpi.length}枚あります（印刷するとぼやけるかもしれません）。` : 'すべて300dpi 以上です。',
            c.lowDpi.map((x) => dayLink(x.date, `約${x.dpi}dpi`))),
          item(!c.overflow.length, '文章のあふれ', c.overflow.length ? `${c.overflow.length}日分の文章が、文字を${MIN_TEXT_SIZE}ptまで小さくしても枠に入りきりません。入りきらない行は印刷されません（文字はそれより小さくしません）。` : 'すべて枠に入ります。',
            c.overflow.map((x) => dayLink(x.date, `${x.lines}行（${x.lines - x.maxLines}行あふれ）`))),
          item(!c.unprintable.length, '印刷できない字', c.unprintable.length ? '絵にできない絵文字や外字など、PDF では「〓」になるか省かれる字があります（ふつうの絵文字は、PDF にカラーの絵で入ります）。' : 'ありません。',
            c.unprintable.map((x) => dayLink(x.date, x.chars.join(' ')))),
          item(c.areaRatio < 0.5, '印刷面積率（見積もり）', `全ページ平均で約${Math.round(c.areaRatio * 100)}%（50%未満が条件）。写真・文字・ページ番号の外枠の面積から見積もっています。`),
          item(!tooBig(c), 'PDF の大きさ（見積もり）', tooBig(c)
            ? `約${(c.estimatedBytes / 1024 ** 3).toFixed(1)}GB になり、入稿できる上限（1GB）を超えます。期間を短くして、何冊かに分けてください（写真は縮めません）。`
            : `約${Math.max(1, Math.round(c.estimatedBytes / 1024 ** 2))}MB（上限 1GB）。`),
          item(true, 'ページ数', `本文${c.plan.bodyPages}ページ（日記${c.plan.diaryPages}ページ${c.plan.blankPages ? `＋白紙${c.plan.blankPages}ページ` : ''}）${c.plan.covers ? '＋表紙・裏表紙' : ''}。記録のない日はとばしています。`),
        ),
      );
    };

    let previewUrls: string[] = [];
    const renderPreview = async (c: BookCheck, entries: PrintEntry[]) => {
      previewUrls.forEach((u) => URL.revokeObjectURL(u));
      previewUrls = [];
      if (!c.days.length) { previewBox.replaceChildren(); return; }
      const byDate = new Map(entries.map((e) => [e.date, e]));
      const { linesSvg } = await import('./svgText');
      const x = (mmv: number) => `${(mmv / TRIM_W_MM) * 100}%`;
      const y = (mmv: number) => `${(mmv / TRIM_H_MM) * 100}%`;
      const PT = 25.4 / 72;
      const page = async (i: number | null) => {
        if (i === null || i < 0 || i >= c.days.length) return h('div', { class: 'pv-page blank' });
        const d = c.days[i];
        const e = byDate.get(d.date)!;
        const left = contentLeft(d.bodyPage);
        const bookFace = await this.bodyFaceFor(bodyFontId);
        const textFace = await this.bodyFaceFor(e.font && BODY_FONTS.some((f) => f.id === e.font) ? e.font : bodyFontId);
        const dateText = bookFace.sanitize(formatJa(d.date));
        const dateW = bookFace.width(dateText, DIARY.dateSize) + 2;
        const shots = printPhotos(e).map((p) => {
          const url = URL.createObjectURL(new Blob([p.jpeg as BlobPart], { type: 'image/jpeg' }));
          previewUrls.push(url);
          return { url, width: p.width, height: p.height };
        });
        const img = photoLayoutView(shots, () => '');
        const shown = d.lines.slice(0, d.maxLines);
        return h('div', { class: 'pv-page', 'aria-label': `本文${d.bodyPage}ページ` },
          svgBox('pv-date', `left:${x(left)};top:${y(DIARY.dateBaseline - DIARY.dateSize * PT * 1.16)};width:${x(dateW * PT)}`,
            linesSvg([dateText], bookFace, { width: dateW, height: DIARY.dateSize * 1.45, size: DIARY.dateSize, label: formatJa(d.date) })),
          h('div', { class: 'pv-photo', style: `left:${x(left)};top:${y(DIARY.photo.y)};width:${x(DIARY.photo.w)};height:${y(DIARY.photo.h)}` }, img),
          svgBox('pv-text', `left:${x(left)};top:${y(DIARY.text.y)};width:${x(CONTENT_W)};height:${y(DIARY.text.h)}`,
            linesSvg(shown, textFace, { width: mm(CONTENT_W), height: mm(DIARY.text.h), size: d.size, lineGap: d.lineGap, label: d.text })),
          folio.checked ? h('div', { class: 'pv-folio', style: `left:${x(left)};width:${x(CONTENT_W)};top:${y(DIARY.folioBaseline - DIARY.folioSize * PT * 0.88)}` }, String(d.bodyPage)) : null,
          h('div', { class: 'pv-margin', style: `left:${x(left)};top:${y(MARGIN.top)};width:${x(CONTENT_W)};height:${y(TRIM_H_MM - MARGIN.top - MARGIN.bottom)}` }),
        );
      };
      const sel = h('select', { id: 'preview-day', 'aria-label': 'プレビューする日' }, ...c.days.map((d, i) => h('option', { value: String(i) }, `${d.bodyPage}ページ: ${formatJa(d.date)}`))) as HTMLSelectElement;
      const spread = h('div', { class: 'pv-spread' });
      const over = h('p', { class: 'small warn', role: 'status' });
      const show = async () => {
        const i = Number(sel.value);
        // 左綴じ: 奇数ページが右、偶数ページが左。見開きで並べる
        const odd = c.days[i].bodyPage % 2 === 1;
        const [l, r] = odd ? [i - 1, i] : [i, i + 1];
        spread.replaceChildren(await page(l), await page(r));
        const ov = [l, r].filter((k) => k >= 0 && k < c.days.length && c.days[k].lines.length > c.days[k].maxLines);
        over.textContent = ov.length ? ov.map((k) => `${formatJa(c.days[k].date)}: ${c.days[k].lines.length - c.days[k].maxLines}行が枠に入りません（「${c.days[k].lines.slice(c.days[k].maxLines).join('')}」は印刷されません）`).join(' ／ ') : '';
      };
      sel.addEventListener('change', () => void show());
      previewBox.replaceChildren(
        h('h3', {}, '本文ページのプレビュー'),
        h('div', { class: 'field' }, sel),
        spread,
        over,
        h('p', { class: 'small muted' }, '点線は余白の内側（ノド18・小口12・天12・地14mm）です。字の形はおおよそで、行の折り返しは PDF と同じです。'),
      );
      await show();
    };

    /** 絵を読めず「〓」にした絵文字の知らせ（なければ null） */
    const missingEmojiNote = (missing: { date: string; chars: string[] }[]) =>
      missing.length
        ? h('p', { class: 'warn' }, `絵文字の絵を読み込めず、「〓」にした字があります: ${missing.map((m) => `${formatJa(m.date)} ${m.chars.join(' ')}`).join('、')}。通信を確かめて、もう一度作ってください。`)
        : null;

    const run = async (force: boolean) => {
      go.disabled = true;
      result.replaceChildren();
      try {
        let ready = checked && checked.key === settingsKey() ? null : await runCheck();
        if (!checked) return;
        if (!force && issueCount(checked.check)) {
          result.replaceChildren(
            h('p', { class: 'warn' }, `チェックで気になる点が${issueCount(checked.check)}件あります（上の一覧）。直す時は、日付を押して記録の画面で直してください。`),
            h('button', { class: 'btn primary', type: 'button', onclick: () => { startSystemFonts(); void run(true); } }, 'このまま作る'),
          );
          return;
        }
        if (!ready) ready = { ...(await loadInputs()), check: checked.check };
        const { entries, opts } = ready;
        const { buildDiaryPdf, mergePdfs } = await import('./pdf');
        const kind = binding.value === 'saddle' ? 'nakatoji' : 'musen';
        const guide = h('p', { class: 'small muted' }, `製本直送.com では「${BINDING_LABEL[binding.value as Binding]}」「${covers.checked ? '表紙自動コース' : '表紙不要コース'}」「塗り足しあり」を選んで入稿してください。`);
        const pdfLink = (bytes: Uint8Array, name: string, label: string) => {
          const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
          return h('span', { class: 'pdf-links' }, h('a', { class: 'btn primary', href: url, download: name }, label), h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, '開いて確かめる'));
        };
        if (!monthly.checked) {
          const { bytes, plan, report } = await buildDiaryPdf({ ...opts, entries, onProgress: (n, total) => (progress.textContent = `ページを作っています… ${n}/${total}`) });
          progress.textContent = '';
          result.replaceChildren(
            h('p', {}, `できました: 全${plan.totalPages}ページ、${(bytes.length / 1024 / 1024).toFixed(1)}MB`),
            ...[missingEmojiNote(report.missingEmoji)].filter((n): n is HTMLParagraphElement => !!n),
            pdfLink(bytes, `photo-diary_${from.value}_${to.value}_${kind}.pdf`, 'PDFを保存する'),
            guide,
          );
          return;
        }
        // 月ごとに作る（つなげると1冊の本になる。表紙は最初の月、白紙と裏表紙は最後の月に入る）
        const months = new Map<string, PrintEntry[]>();
        for (const e of entries) {
          const k = e.date.slice(0, 7);
          if (!months.has(k)) months.set(k, []);
          months.get(k)!.push(e);
        }
        const keys = [...months.keys()];
        const parts: Uint8Array[] = [];
        const list = h('ul', { class: 'month-parts' });
        result.replaceChildren(h('p', {}, `${keys.length}か月分に分けて作ります。`), list);
        let bodyStart = 1;
        for (const [index, k] of keys.entries()) {
          const m = months.get(k)!;
          progress.textContent = `${k.replace('-', '年')}月分を作っています…（${index + 1}/${keys.length}）`;
          const { bytes, report } = await buildDiaryPdf({ ...opts, entries: m, part: { index, count: keys.length, bodyStart, totalDiary: entries.length } });
          bodyStart += m.length;
          parts.push(bytes);
          const note = missingEmojiNote(report.missingEmoji);
          if (note) list.before(note);
          list.append(h('li', {}, `${k.replace('-', '年')}月（${m.length}日、${(bytes.length / 1024 / 1024).toFixed(1)}MB） `, pdfLink(bytes, `photo-diary_${k}_${kind}.pdf`, '保存')));
        }
        progress.textContent = '';
        const mergeBtn = h('button', { class: 'btn primary', type: 'button' }, '1つのPDFにまとめる') as HTMLButtonElement;
        const mergeOut = h('div', {});
        mergeBtn.addEventListener('click', async () => {
          mergeBtn.disabled = true;
          progress.textContent = '1つにまとめています…';
          try {
            const merged = await mergePdfs(parts, opts.title);
            progress.textContent = '';
            mergeOut.replaceChildren(
              h('p', {}, `まとめました: 全${checked!.check.plan.totalPages}ページ、${(merged.length / 1024 / 1024).toFixed(1)}MB`),
              pdfLink(merged, `photo-diary_${from.value}_${to.value}_${kind}.pdf`, 'まとめたPDFを保存する'),
            );
          } catch (e) {
            progress.textContent = e instanceof Error ? e.message : String(e);
            mergeBtn.disabled = false;
          }
        });
        result.append(h('p', { class: 'small muted' }, '月ごとの PDF は、順につなげると1冊の本になります（表紙は最初の月、白紙と裏表紙は最後の月）。入稿には、まとめた PDF を使ってください。'), mergeBtn, mergeOut, guide);
      } catch (e) {
        progress.textContent = e instanceof Error ? e.message : String(e);
      } finally {
        update();
      }
    };

    const row = (label: string, el: HTMLElement, note?: string) =>
      h('div', { class: 'field' }, h('label', { for: el.id }, label), el, note ? h('p', { class: 'small muted' }, note) : null);
    const check = (el: HTMLInputElement, label: string, note?: string) =>
      h('div', { class: 'field check' }, el, h('label', { for: el.id }, label), note ? h('p', { class: 'small muted' }, note) : null);

    this.mount(
      this.header('PDFを書き出す', { back: '#/calendar' }),
      h(
        'main',
        { class: 'page export' },
        h('p', { class: 'small muted' }, 'A5（148×210mm）、塗り足し3mm込み（入稿は「塗り足しあり」）、1日1ページ。記録のない日はとばします。製本直送.com に入稿できる形で書き出します。'),
        h('div', { class: 'two' }, row('はじめの日', from), row('おわりの日', to)),
        row('タイトル（表紙）', title),
        row('表紙の文字のフォント', fontSelect),
        fontNote,
        row('本文と日付のフォント', bodyFontSelect),
        bodyFontNote,
        bodySample,
        row('製本のしかた', binding),
        check(covers, '表紙と裏表紙を付ける（表紙自動コース）', '1ページ目が表紙、最後のページが裏表紙になります。中綴じで外すと表紙不要コース向けになります。'),
        coverBox,
        check(folio, 'ページ番号を入れる'),
        check(brighten, '写真を少し明るくする', '印刷はモニターより暗めに仕上がる傾向があります（RGB で入稿するため）。'),
        check(monthly, '月ごとに分けて作る', '1か月ずつ PDF を作り、あとで1つの PDF にまとめます。日数が多い時に、書き出しの途中で止まりにくくなります。'),
        summary,
        volBox,
        h('div', { class: 'export-actions' }, checkBtn, go),
        progress,
        checkBox,
        previewBox,
        result,
      ),
    );
  }
}

/**
 * 画面で字を補う Noto Sans JP（PDF に埋め込むのと同じファイル）。@font-face にしておくと、
 * ブラウザは補う字が出てきた時に初めて読む（約5.7MB、一度読めばブラウザのキャッシュに残る）。
 */
let notoRegistered = false;
function notoFamily(): string {
  if (!notoRegistered && typeof document !== 'undefined') {
    const url = new URL('./fonts/NotoSansJP-Regular.ttf', document.baseURI).href;
    const style = document.createElement('style');
    style.textContent = `@font-face { font-family: 'pd-noto'; src: url('${url}') format('truetype'); font-display: swap; }`;
    document.head.append(style);
    notoRegistered = true;
  }
  return "'pd-noto'";
}

async function mapLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}


/** SVG のマークアップを入れた div */
function svgBox(cls: string, style: string, svg: string): HTMLElement {
  const el = h('div', { class: cls, style });
  el.innerHTML = svg;
  return el;
}

/** 表紙・裏表紙のおおよそのプレビュー（素材の上の枠に文字を重ねる）。 */
function coverPreview(spec: CoverArtSpec, title: string | null, period: string, label: string) {
  const f = spec.frame;
  const box = h(
    'div',
    {
      class: `cp-frame ${spec.writing} al-${spec.align} ink-${spec.color}`,
      // 枠は塗り足し込み（154x216mm）の画像に対する割合。仕上がり（148x210mm）の座標に直す
      style: `left:${((f.x0 * 154 - 3) / 148) * 100}%;top:${((f.y0 * 216 - 3) / 210) * 100}%;width:${((f.x1 - f.x0) * 154 / 148) * 100}%;height:${((f.y1 - f.y0) * 216 / 210) * 100}%`,
    },
    title ? h('span', { class: 'cp-title' }, title) : null,
    h('span', { class: 'cp-period' }, period),
  );
  return h('figure', { class: 'cp' }, h('div', { class: 'cp-page' }, h('img', { src: thumbUrl(spec), alt: '' }), box), h('figcaption', {}, label));
}

/** フォントを選ぶ一覧の行（名前・特徴の1文・名前をそのフォントで描くための定義） */
function fontChoices(list: TitleFontDef[]): FontChoice[] {
  return list.map((f) => ({ value: f.id, label: f.label, note: f.note, def: f }));
}

/**
 * CSS の文字で描く時（ヒラギノ明朝）も、絵にできる絵文字は印刷と同じ絵（public/emoji/）にする。
 * 絵は使った絵文字の分だけ、ブラウザが読む。
 */
function withEmojiImages(text: string): (Node | string)[] {
  const out: (Node | string)[] = [];
  let run = '';
  for (const g of graphemes(text)) {
    const key = emojiKey(g);
    if (!key) { run += g; continue; }
    if (run) out.push(run);
    run = '';
    out.push(h('img', { class: 'emoji', src: emojiUrl(key), alt: g, draggable: 'false' }));
  }
  if (run) out.push(run);
  return out;
}
