import { h } from './dom';
import type { TitleFontDef } from './titleFonts';

/**
 * フォントを選ぶボタンと一覧（iPad やスマホで押しやすい、下から出る一覧）。
 * 一覧の各行は、フォントの名前（できるだけそのフォントの字で）と、特徴を1文で（薄い灰色）。
 * ボタンの value が選んだ id。選び直すと、ボタンに change を送る（select と同じ使い方）。
 */
export interface FontChoice {
  value: string;
  label: string;
  note: string;
  /** 名前をそのフォントで描くためのフォント（なければふつうの文字） */
  def?: TitleFontDef;
}

let labels: Promise<typeof import('./fontLabels')> | null = null;

/** フォントの名前（そのフォントの字で描いた輪郭か、OS のフォントは CSS の文字） */
function fontName(c: FontChoice): HTMLElement {
  const el = h('span', { class: 'fp-name' }, c.label);
  const def = c.def;
  if (def?.system) {
    el.style.fontFamily = `'${def.system.family}', serif`;
  } else if (def?.file) {
    labels ??= import('./fontLabels');
    void labels.then(({ FONT_LABELS, FONT_LABEL_HEIGHT }) => {
      const art = FONT_LABELS[def.id];
      if (!art) return;
      el.replaceChildren(h('span', { class: 'visually-hidden' }, c.label));
      el.insertAdjacentHTML(
        'beforeend',
        `<svg class="fp-art" viewBox="0 0 ${art.w} ${FONT_LABEL_HEIGHT}" style="aspect-ratio:${art.w}/${FONT_LABEL_HEIGHT}" aria-hidden="true"><path fill="currentColor" d="${art.d}"/></svg>`,
      );
    }).catch(() => { /* ふつうの文字のまま */ });
  }
  return el;
}

export function fontPicker(opts: { id: string; title: string; choices: FontChoice[]; value: string }): HTMLButtonElement {
  const btn = h('button', { type: 'button', id: opts.id, class: 'font-pick', 'aria-haspopup': 'listbox' }) as HTMLButtonElement;
  const show = () => {
    const c = opts.choices.find((x) => x.value === btn.value) ?? opts.choices[0];
    btn.dataset.value = c.value;
    btn.replaceChildren(h('span', { class: 'fp-text' }, fontName(c), h('span', { class: 'fp-note' }, c.note)), h('span', { class: 'fp-chev', 'aria-hidden': 'true' }, '▾'));
  };
  btn.value = opts.value;
  show();
  // 外から value を変えた時も表示を合わせる
  const desc = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'value')!;
  Object.defineProperty(btn, 'value', {
    get: () => desc.get!.call(btn),
    set: (v: string) => { desc.set!.call(btn, v); show(); },
  });

  btn.addEventListener('click', () => {
    const list = h('div', { class: 'fp-list', role: 'listbox', 'aria-label': opts.title });
    const dialog = h('dialog', { class: 'font-sheet', 'aria-label': opts.title },
      h('div', { class: 'fp-head' }, h('strong', {}, opts.title), h('button', { type: 'button', class: 'btn link fp-close', onclick: () => close() }, '閉じる')),
      list,
    ) as HTMLDialogElement;
    const close = () => {
      if (dialog.open) dialog.close();
      dialog.remove();
      btn.focus();
    };
    for (const c of opts.choices) {
      const selected = c.value === btn.value;
      const row = h('button', { type: 'button', role: 'option', class: 'fp-row', 'aria-selected': String(selected), 'data-value': c.value },
        h('span', { class: 'fp-text' }, fontName(c), h('span', { class: 'fp-note' }, c.note)),
        h('span', { class: 'fp-check', 'aria-hidden': 'true' }, selected ? '✓' : ''),
      );
      row.addEventListener('click', () => {
        const changed = btn.value !== c.value;
        btn.value = c.value;
        close();
        if (changed) btn.dispatchEvent(new Event('change', { bubbles: true }));
      });
      list.append(row);
    }
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    // 一覧の外（暗いところ）を押したら閉じる
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    // 選んでいる行に合わせる（「閉じる」ではなく）
    const current = list.querySelector<HTMLElement>('[aria-selected="true"]');
    current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: 'nearest' });
  });
  return btn;
}
