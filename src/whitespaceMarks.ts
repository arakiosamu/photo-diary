/**
 * 文章の入力欄で、改行とスペースを薄いグレーの記号で見せる（表示だけ。入力した文章には入れない）。
 *
 * textarea は字ごとに色を付けられないので、textarea の後ろに同じ文字組みの写しを置く。
 * - 写しの字は透明。記号は ::after で、字の上に重ねて描く（position: absolute なので、字の幅も折り返しも変えない）。
 *   スペースそのもの（半角・全角）は写しの中にも残すので、行の折り返しは textarea と同じになる。
 * - 文字の大きさ・行の高さ・余白・枠の太さは、textarea の計算後のスタイルを写す。
 * - textarea をスクロールしたら写しも同じだけずらす。大きさが変わったら（入力欄を伸ばした時など）合わせ直す。
 * 日本語入力の変換中も、input イベントで textarea の値（変換中の字を含む）を写す。
 */

const COPY_PROPS = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-feature-settings', 'font-kerning', 'font-variant',
  'line-height', 'letter-spacing', 'word-spacing', 'text-indent', 'text-transform', 'tab-size', 'text-align',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'box-sizing', 'direction', 'writing-mode', 'text-rendering', '-webkit-text-size-adjust',
] as const;

const esc = (ch: string) => (ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch);

/** 写しの中身（HTML）。改行は ↵、全角スペースは □、半角スペースは · の印を付ける。 */
export function marksHtml(value: string): string {
  let out = '';
  for (const ch of value) {
    if (ch === '\n') out += '<span class="ws-nl"></span>\n';
    else if (ch === ' ') out += '<span class="ws-sp"> </span>';
    else if (ch === '　') out += '<span class="ws-zsp">　</span>';
    else out += esc(ch);
  }
  // 最後が改行の時も、その次の行の高さを持たせる
  return out + '​';
}

/** textarea を包み、後ろに記号の写しを置く。包んだ要素を返す（textarea の代わりに画面に置く）。 */
export function withWhitespaceMarks(textarea: HTMLTextAreaElement): HTMLElement {
  const mirror = document.createElement('div');
  mirror.className = 'ws-mirror';
  mirror.setAttribute('aria-hidden', 'true');
  const wrap = document.createElement('div');
  wrap.className = 'ws-wrap';
  wrap.append(mirror, textarea);

  const syncStyle = () => {
    const cs = getComputedStyle(textarea);
    for (const p of COPY_PROPS) mirror.style.setProperty(p, cs.getPropertyValue(p));
    // textarea のスクロールバーの分だけ、写しの右の余白を広げる（スマホでは 0）
    const bl = parseFloat(cs.borderLeftWidth) || 0;
    const br = parseFloat(cs.borderRightWidth) || 0;
    const scrollbar = Math.max(0, textarea.offsetWidth - textarea.clientWidth - bl - br);
    mirror.style.paddingRight = `${(parseFloat(cs.paddingRight) || 0) + scrollbar}px`;
    mirror.style.width = `${textarea.offsetWidth}px`;
    mirror.style.height = `${textarea.offsetHeight}px`;
  };
  const syncText = () => {
    mirror.innerHTML = marksHtml(textarea.value);
    mirror.scrollTop = textarea.scrollTop;
    mirror.scrollLeft = textarea.scrollLeft;
  };
  const syncScroll = () => {
    mirror.scrollTop = textarea.scrollTop;
    mirror.scrollLeft = textarea.scrollLeft;
  };
  textarea.addEventListener('input', syncText);
  textarea.addEventListener('compositionupdate', () => requestAnimationFrame(syncText));
  textarea.addEventListener('compositionend', syncText);
  textarea.addEventListener('scroll', syncScroll);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => { syncStyle(); syncScroll(); }).observe(textarea);
  }
  // 値をプログラムで入れた時（下書きを戻した時など）も写す
  const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
  Object.defineProperty(textarea, 'value', {
    configurable: true,
    get() { return desc.get!.call(this); },
    set(v: string) { desc.set!.call(this, v); syncText(); },
  });
  requestAnimationFrame(() => { syncStyle(); syncText(); });
  if (document.fonts?.ready) void document.fonts.ready.then(() => { syncStyle(); syncText(); });
  syncText();
  return wrap;
}
