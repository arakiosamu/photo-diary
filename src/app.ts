import { h } from './dom';
import { addDays, formatJa, isYmd, monthBounds, parseYmd, today, type Ymd } from './dates';
import {
  FOLDER_NAME, RELAY_VERSION, RelayClient, RelayError, checkRelayUrl, clearRelaySettings, loadRelaySettings, saveRelaySettings,
  type DayInfo, type DayPhoto,
} from './relay';
import { MAX_GRAPHEMES, graphemeCount, normalizeText } from './text';
import { processPhoto, brightenJpeg, type ProcessedPhoto } from './image';
import { effectiveDpi, TARGET_DPI } from './layout';
import { BINDING_LABEL, planPages, PageCountError, type Binding } from './pagination';
import { COVER_ARTS, COVER_KEYS, COVER_SET, coverArt, type CoverArtSpec } from './coverDesign';
import { DEFAULT_BRIGHTEN } from './color';
import type { DiaryEntryJson, PrintEntry } from './types';
import { LEGACY_MAPS, legacySegments } from './legacyKana';
import { BODY_FONTS, DEFAULT_BODY_FONT, DEFAULT_TITLE_FONT, TITLE_FONTS, titleFontUrl, type FontSources, type TitleFontDef } from './titleFonts';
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
  private dayCache = new Map<Ymd, { entry: DiaryEntryJson; photo: DayPhoto | null }>();
  private leaveGuard: (() => boolean) | null = null;

  private fontCache = new Map<string, Uint8Array>();
  private fontFaces = new Set<string>();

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

  async start() {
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
      if (version < RELAY_VERSION) {
        throw new RelayError(`中継（Apps Script）が古い版（version ${version}）です。リポジトリの gas/Code.gs で中継を新しい版にして、「デプロイを管理」から新しいバージョンでデプロイし直してください。`, 'old_relay');
      }
      this.state.days = await this.relay!.listDays();
      this.state.loaded = true;
    } catch (e) {
      return this.renderError(e, true);
    }
    await this.route();
  }

  private async route() {
    const hash = location.hash.replace(/^#\/?/, '');
    const [view, arg] = hash.split('/');
    if (view === 'settings') return this.renderSettings(false);
    if (!this.relay) return this.renderSettings(true);
    if (!this.state.loaded) return this.connect();
    if (view === 'day' && arg && isYmd(arg)) return this.renderDay(arg);
    if (view === 'export') return this.renderExport();
    return this.renderCalendar();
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
            this.renderSettings(true);
          },
        }, 'この端末から設定を消す')
      : null;
    this.mount(
      first ? h('span') : this.header('中継の設定', { back: '#/' }),
      h(
        'main',
        { class: first ? 'hero' : 'page' },
        first ? h('img', { class: 'hero-art', src: heroUrl, alt: '' }) : null,
        first ? h('h1', {}, '写真日記') : null,
        first ? h('p', {}, '毎日、写真1枚と200字までの文章を記録します。') : null,
        h('p', { class: 'small' }, `記録は Google ドライブの「${FOLDER_NAME}」フォルダに保存されます。ドライブへは、自分でデプロイした Google Apps Script の中継を通して保存します（README の手順）。URL と合言葉はこの端末にだけ保存します。`),
        form,
        forget,
      ),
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
    for (let d = first; d <= last; d = addDays(d, 1)) {
      const has = this.state.days.has(d);
      const wd = parseYmd(d).getDay();
      grid.append(
        h(
          'a',
          {
            class: `cal-day ${has ? 'has' : ''} ${d === t ? 'today' : ''} ${wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''} ${d > t ? 'future' : ''}`,
            href: `#/day/${d}`,
            'aria-label': `${formatJa(d)}${has ? '（記録あり）' : ''}`,
          },
          h('span', {}, String(parseYmd(d).getDate())),
        ),
      );
    }
    const monthEntries = [...this.state.days.values()].filter((d) => d.date >= first && d.date <= last).sort((a, b) => b.date.localeCompare(a.date));
    const list = h(
      'ul',
      { class: 'entry-list' },
      ...monthEntries.map((d) =>
        h('li', {}, h('a', { href: `#/day/${d.date}` }, h('span', { class: 'entry-date' }, formatJa(d.date)), h('span', { class: 'entry-text' }, d.excerpt.replace(/\n/g, ' ') || '（文章なし）'))),
      ),
    );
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
        h('p', { class: 'muted small' }, `この月の記録: ${monthEntries.length}日／全部で ${this.state.days.size}日`),
        monthEntries.length ? list : h('p', { class: 'muted empty' }, 'この月の記録はまだありません。'),
        h('a', { class: 'fab', href: `#/day/${t}` }, '今日を書く'),
      ),
    );
  }

  // ---------- 1日の記録 ----------

  /** その日の日記と写真（一度読んだら覚えておく）。ない日は null。 */
  private async getDay(date: Ymd): Promise<{ entry: DiaryEntryJson; photo: DayPhoto | null } | null> {
    const cached = this.dayCache.get(date);
    if (cached) return cached;
    const d = await this.relay!.getDay(date);
    if (d) this.dayCache.set(date, d);
    return d;
  }

  private async renderDay(date: Ymd) {
    const files = this.state.days.get(date);
    let entry: DiaryEntryJson | null = null;
    let photo: DayPhoto | null = null;
    if (files) {
      this.renderBusy('読み込んでいます…');
      try {
        const d = await this.getDay(date);
        entry = d?.entry ?? null;
        photo = d?.photo ?? null;
      } catch (e) {
        return this.renderError(e);
      }
    }

    let newPhoto: (ProcessedPhoto & { name: string }) | null = null;
    let removePhoto = false;
    let dirty = false;
    let objectUrl: string | null = null;

    const preview = h('div', { class: 'photo-box' });
    const dpiNote = h('p', { class: 'small warn', role: 'status' });
    const showPhoto = (blob: Blob | null, w?: number, hgt?: number) => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = blob ? URL.createObjectURL(blob) : null;
      preview.replaceChildren(objectUrl ? h('img', { src: objectUrl, alt: `${formatJa(date)}の写真` }) : h('span', { class: 'muted' }, '写真はまだありません'));
      dpiNote.textContent = '';
      if (w && hgt) {
        const dpi = effectiveDpi(w, hgt);
        if (dpi < TARGET_DPI) dpiNote.textContent = `この写真は小さいため、印刷すると少しぼやけるかもしれません（約${Math.round(dpi)}dpi）。`;
      }
    };
    showPhoto(photo?.blob ?? null, photo?.width, photo?.height);

    const status = h('p', { class: 'small', role: 'status' });
    const onFile = async (input: HTMLInputElement) => {
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      status.textContent = '写真を整えています…';
      try {
        const p = await processPhoto(file);
        newPhoto = { ...p, name: file.name };
        removePhoto = false;
        dirty = true;
        showPhoto(p.blob, p.width, p.height);
        status.textContent = '';
        updateSave();
      } catch (e) {
        status.textContent = e instanceof Error ? e.message : '写真を読み込めませんでした';
      }
    };
    const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'visually-hidden', id: 'pick-camera' }) as HTMLInputElement;
    const gallery = h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', id: 'pick-gallery' }) as HTMLInputElement;
    camera.addEventListener('change', () => onFile(camera));
    gallery.addEventListener('change', () => onFile(gallery));

    const textarea = h('textarea', { id: 'diary-text', rows: 7, placeholder: '今日のこと（200字まで）', 'aria-describedby': 'counter' }) as HTMLTextAreaElement;
    textarea.value = entry?.text ?? '';
    const counter = h('p', { id: 'counter', class: 'counter', 'aria-live': 'polite' });
    const saveBtn = h('button', { class: 'btn primary', onclick: () => save() }, '保存する') as HTMLButtonElement;
    const updateSave = () => {
      const n = graphemeCount(normalizeText(textarea.value));
      const left = MAX_GRAPHEMES - n;
      counter.textContent = left >= 0 ? `残り ${left} 字` : `${-left} 字オーバー`;
      counter.classList.toggle('over', left < 0);
      saveBtn.disabled = left < 0 || (!dirty && !!files);
    };
    textarea.addEventListener('input', () => {
      dirty = true;
      updateSave();
    });
    updateSave();

    const save = async () => {
      const text = normalizeText(textarea.value);
      if (graphemeCount(text) > MAX_GRAPHEMES) return;
      saveBtn.disabled = true;
      status.textContent = 'Google ドライブに保存しています…';
      try {
        const res = await this.relay!.saveDay({
          date,
          text,
          previous: entry,
          newPhoto: newPhoto
            ? { blob: newPhoto.blob, width: newPhoto.width, height: newPhoto.height, originalName: newPhoto.name, originalOrientation: newPhoto.orientation }
            : null,
          removePhoto,
        });
        if (newPhoto) photo = { blob: newPhoto.blob, bytes: new Uint8Array(await newPhoto.blob.arrayBuffer()), width: newPhoto.width, height: newPhoto.height };
        else if (removePhoto) photo = null;
        this.state.days.set(date, { ...res.info, hasPhoto: !!photo });
        this.dayCache.set(date, { entry: res.entry, photo });
        entry = res.entry;
        removePhoto = false;
        newPhoto = null;
        dirty = false;
        status.textContent = `保存しました（${new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}）`;
        updateSave();
      } catch (e) {
        status.textContent = e instanceof Error ? e.message : String(e);
        saveBtn.disabled = false;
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
                await this.relay!.deleteDay(date);
                this.state.days.delete(date);
                this.dayCache.delete(date);
                dirty = false;
                location.hash = '#/';
              } catch (e) {
                status.textContent = e instanceof Error ? e.message : String(e);
              }
            },
          },
          'この日の記録を削除',
        )
      : null;

    this.leaveGuard = () => !dirty || confirm('保存していない変更があります。移動しますか？');

    this.mount(
      this.header(formatJa(date), {
        back: '#/',
        actions: [
          h('a', { class: 'bar-btn', href: `#/day/${addDays(date, -1)}`, 'aria-label': '前の日' }, '‹'),
          h('a', { class: 'bar-btn', href: `#/day/${addDays(date, 1)}`, 'aria-label': '次の日' }, '›'),
        ],
      }),
      h(
        'main',
        { class: 'page editor' },
        preview,
        dpiNote,
        h(
          'div',
          { class: 'pick-row' },
          h('label', { class: 'btn', for: 'pick-camera' }, 'カメラで撮る'),
          h('label', { class: 'btn', for: 'pick-gallery' }, 'ギャラリーから選ぶ'),
          camera,
          gallery,
        ),
        h('label', { class: 'field-label', for: 'diary-text' }, '文章'),
        textarea,
        counter,
        h('div', { class: 'save-row' }, saveBtn),
        status,
        del,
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
    const fontSelect = h('select', { id: 'title-font' }, ...TITLE_FONTS.map((f) => h('option', { value: f.id, selected: f.id === fontId }, f.label))) as HTMLSelectElement;
    const fontNote = h('p', { class: 'small muted', role: 'status' });
    let previewFamily = '';
    let bodyFontId = loadBodyFontChoice();
    const bodyFontSelect = h('select', { id: 'body-font' }, ...BODY_FONTS.map((f) => h('option', { value: f.id, selected: f.id === bodyFontId }, f.label))) as HTMLSelectElement;
    const bodyFontNote = h('p', { class: 'small muted', role: 'status' });
    const sampleText = '朝から雪。駅までの道で、子どもたちが小さな雪だるまを作っていた。';
    const bodySample = h('p', { class: 'font-sample' }, sampleText);
    const applyBodyFont = async () => {
      const def = BODY_FONTS.find((f) => f.id === bodyFontId)!;
      bodyFontNote.textContent = def.note;
      bodySample.style.fontFamily = '';
      bodySample.replaceChildren(sampleText);
      if (def.file) {
        try {
          const fam = await this.registerFontFace(def, (await this.loadTitleFont(def))!);
          if (def.legacy) {
            // 古い Mac のかなフォント: かなをそのフォントの文字コードに置き換え、字ごとにフォントを分けて見せる
            const fams = [fam];
            const maps = [LEGACY_MAPS[def.legacy.map]];
            const extra = def.legacy.extra;
            if (extra) {
              const xdef: TitleFontDef = { id: extra.id, label: extra.label, file: extra.file, note: '' };
              fams.push(await this.registerFontFace(xdef, (await this.loadTitleFont(xdef))!));
              maps.push(LEGACY_MAPS[extra.map]);
            }
            bodySample.replaceChildren(
              ...legacySegments(sampleText, maps).map((seg) =>
                seg.part < 0 ? document.createTextNode(seg.text) : h('span', { style: `font-family: '${fams[seg.part]}'` }, seg.text),
              ),
            );
          } else {
            bodySample.style.fontFamily = `'${fam}', system-ui, sans-serif`;
          }
        } catch (e) {
          bodyFontNote.textContent = e instanceof Error ? e.message : String(e);
        }
      }
    };
    bodyFontSelect.addEventListener('change', () => {
      bodyFontId = bodyFontSelect.value;
      try { localStorage.setItem(BODY_FONT_STORE, bodyFontId); } catch { /* 無視 */ }
      void applyBodyFont();
    });
    const applyFont = async () => {
      const def = TITLE_FONTS.find((f) => f.id === fontId)!;
      fontNote.textContent = def.note;
      previewFamily = '';
      if (def.file) {
        try {
          const bytes = await this.loadTitleFont(def);
          previewFamily = await this.registerFontFace(def, bytes!);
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
    void applyBodyFont();
    });
    const folio = h('input', { type: 'checkbox', id: 'folio', checked: true }) as HTMLInputElement;
    const brighten = h('input', { type: 'checkbox', id: 'brighten', checked: true }) as HTMLInputElement;
    const summary = h('p', { class: 'summary', role: 'status' });
    const progress = h('p', { class: 'small', role: 'status' });
    const result = h('div', { class: 'result' });
    const go = h('button', { class: 'btn primary', onclick: () => run() }, 'PDFを作る') as HTMLButtonElement;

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
      } catch (e) {
        summary.textContent = e instanceof PageCountError ? e.message : String(e);
        summary.classList.add('error');
        go.disabled = true;
      }
    };
    [from, to, binding, covers].forEach((el) => el.addEventListener('change', update));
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

    const run = async () => {
      go.disabled = true;
      result.replaceChildren();
      try {
        const days = selected();
        const entries: PrintEntry[] = [];
        let done = 0;
        progress.textContent = `日記を読み込んでいます… 0/${days.length}`;
        // 1日ずつ中継から読む（同時に3つまで。読んだ日は覚えておく）
        await mapLimit(days, 3, async (d) => {
          const day = await this.getDay(d);
          if (day) {
            const p = day.photo;
            entries.push({ date: d, text: day.entry.text, photo: p && p.width && p.height ? { jpeg: p.bytes, width: p.width, height: p.height } : undefined });
          }
          progress.textContent = `日記を読み込んでいます… ${++done}/${days.length}`;
        });
        progress.textContent = 'フォントを読み込んでいます…';
        const set = { ...choice };
        const fetchBytes = async (url: string) => {
          const r = await fetch(url);
          if (!r.ok) throw new Error(`${url} を読み込めませんでした`);
          return new Uint8Array(await r.arrayBuffer());
        };
        const fontDef = TITLE_FONTS.find((f) => f.id === fontId)!;
        const bodyDef = BODY_FONTS.find((f) => f.id === bodyFontId)!;
        const bodyExtra = bodyDef.legacy?.extra;
        const [bodyFontBytes, bodyExtraBytes, titleFontBytes, fontBytes, subsetWasm, frontJpeg, backJpeg] = await Promise.all([
          this.loadTitleFont(bodyDef),
          bodyExtra ? this.loadTitleFont({ id: bodyExtra.id, label: bodyExtra.label, file: bodyExtra.file, note: '' }) : Promise.resolve(null),
          covers.checked ? this.loadTitleFont(fontDef) : Promise.resolve(null),
          fetchBytes('./fonts/NotoSansJP-Regular.ttf'),
          fetchBytes(subsetWasmUrl),
          covers.checked ? fetchBytes(`./covers/${COVER_ARTS[set.front].file}`) : Promise.resolve(null),
          covers.checked ? fetchBytes(`./covers/${COVER_ARTS[set.back].file}`) : Promise.resolve(null),
        ]);
        const art = (key: string, jpeg: Uint8Array | null) => (jpeg ? coverArt(key, jpeg) : undefined);
        const { buildDiaryPdf } = await import('./pdf');
        const { bytes, plan } = await buildDiaryPdf({
          entries,
          binding: binding.value as Binding,
          covers: covers.checked,
          title: title.value.trim() || '写真日記',
          from: from.value,
          to: to.value,
          folio: folio.checked,
          fontBytes,
          titleFontBytes,
          bodyFontBytes,
          bodyLegacy: bodyDef.legacy
            ? { map: bodyDef.legacy.map, extra: bodyExtra && bodyExtraBytes ? { bytes: bodyExtraBytes, map: bodyExtra.map } : undefined }
            : null,
          subsetWasm,
          coverArt: covers.checked ? { front: art(set.front, frontJpeg), back: art(set.back, backJpeg) } : undefined,
          transformPhoto: brighten.checked ? (b) => brightenJpeg(b, DEFAULT_BRIGHTEN) : undefined,
          onProgress: (n, total) => (progress.textContent = `ページを作っています… ${n}/${total}`),
        });
        const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const name = `photo-diary_${from.value}_${to.value}_${binding.value === 'saddle' ? 'nakatoji' : 'musen'}.pdf`;
        progress.textContent = '';
        result.replaceChildren(
          h('p', {}, `できました: 全${plan.totalPages}ページ、${(bytes.length / 1024 / 1024).toFixed(1)}MB`),
          h('a', { class: 'btn primary', href: url, download: name }, 'PDFを保存する'),
          h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, '開いて確かめる'),
          h('p', { class: 'small muted' }, `製本直送.com では「${BINDING_LABEL[binding.value as Binding]}」「${covers.checked ? '表紙自動コース' : '表紙不要コース'}」「塗り足しあり」を選んで入稿してください。`),
        );
      } catch (e) {
        progress.textContent = e instanceof Error ? e.message : String(e);
      } finally {
        go.disabled = false;
      }
    };

    const row = (label: string, el: HTMLElement, note?: string) =>
      h('div', { class: 'field' }, h('label', { for: el.id }, label), el, note ? h('p', { class: 'small muted' }, note) : null);
    const check = (el: HTMLInputElement, label: string, note?: string) =>
      h('div', { class: 'field check' }, el, h('label', { for: el.id }, label), note ? h('p', { class: 'small muted' }, note) : null);

    this.mount(
      this.header('PDFを書き出す', { back: '#/' }),
      h(
        'main',
        { class: 'page export' },
        h('p', { class: 'small muted' }, 'A5（148×210mm）、塗り足し3mm込み、1日1ページ。製本直送.com に入稿できる形で書き出します。'),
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
        summary,
        go,
        progress,
        result,
      ),
    );
  }
}

async function mapLimit<T>(items: T[], limit: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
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
