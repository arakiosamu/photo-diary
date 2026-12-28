/**
 * 本文の字間をそろえる（ふつうの本の和文のように、1字ずつほぼ同じ間隔に見せる）。
 * かな・漢字・和文の約物（全角の字）は、どれも「字の大きさ × t」の幅の箱に入れる（ベタ組み風）。
 *   - かな・漢字などは箱の中央に置く（字幅がまちまちのフォントでも送りがそろう）
 *   - 閉じる約物（、。」）など）は箱の左に、開く約物（「（など）は箱の右に寄せる（半角幅の句読点も全角幅で扱う）
 * 英数字などの半角の字は、フォントの送りのまま。t はフォントごとの値（src/fontSizes.ts、npm run font-sizes で測る）。
 * 行頭・行末の約物は今までどおり詰めない（全角のまま）。
 */
const OPEN = new Set(Array.from('「『（〔［｛〈《【〘〖'));
const CLOSE = new Set(Array.from('、。，．」』）〕］｝〉》】〙〗'));

/** 全角の箱に入れる字か（かな・漢字・和文の約物・全角英数） */
export function isFullWidth(cp: number): boolean {
  if (cp === 0x3099 || cp === 0x309a) return false; // 結合する濁点・半濁点
  return (
    (cp >= 0x3000 && cp <= 0x30ff) ||
    (cp >= 0x31f0 && cp <= 0x31ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3ffff) ||
    // 絵にする絵文字（src/emoji.ts で私用領域の1字に置き換えたもの）も全角の1字
    (cp >= 0xf0000 && cp <= 0xffffd)
  );
}

/** 1字の送り（adv）と、その字を元の描き方で置く位置のずれ（off）。inner は元の送り */
export function placeChar(ch: string, inner: number, size: number, t: number): { adv: number; off: number } {
  if (inner === 0 || !isFullWidth(ch.codePointAt(0)!)) return { adv: inner, off: 0 };
  const box = size * t;
  if (CLOSE.has(ch)) return { adv: box, off: 0 };
  if (OPEN.has(ch)) return { adv: box, off: box - inner };
  return { adv: box, off: (box - inner) / 2 };
}

/**
 * 1行（1回に描く字の並び）の、字ごとの送りと位置のずれ。width(ch) は元の送り。
 * 箱より送りの広い字が行の端に来た時は、行の外にはみ出さないよう、行頭の字は箱の左端に、行末の字は箱の右端にそろえる
 * （本文の行は枠の幅の内側に収める。src/pdf.ts の余白の確かめと同じ）。
 */
export function planLine(text: string, width: (ch: string) => number, size: number, t: number): { ch: string; inner: number; adv: number; off: number }[] {
  const out = Array.from(text, (ch) => {
    const inner = width(ch);
    return { ch, inner, ...placeChar(ch, inner, size, t) };
  });
  const first = out[0];
  if (first && first.off < 0) first.off = 0;
  const last = out[out.length - 1];
  if (out.length > 1 && last.off + last.inner > last.adv && last.adv > 0) last.off = Math.min(last.off, last.adv - last.inner);
  return out;
}
