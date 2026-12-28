import { graphemes } from './text';
import { emojiKey, encodeEmoji } from './emoji';
import { wrapText } from './wrap';
import { CONTENT_W, DIARY, maxTextLines, mm } from './layout';

/**
 * 保存の時の確かめ（フォントを読まずにできる範囲）。
 * 書き出し前のチェック（src/pdf.ts の checkBook）は、本当のフォントで測るのでこちらより正確。
 */

const EMOJI = /\p{Emoji_Presentation}|\p{Regional_Indicator}|[\u{1F000}-\u{1FAFF}]|️|‍|[\u{E0020}-\u{E007F}]|⃣/u;
const CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/u;
const PRIVATE = /[-\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;

/**
 * 印刷できない（PDF では「〓」になるか、省かれる）文字。絵にできない絵文字・制御文字・外字。見た目の1文字ごとに、重ねずに返す。
 * 絵にできる絵文字（src/emoji.ts。Noto Color Emoji の絵がある）は、PDF に絵で入るので含めない。
 */
export function findUnprintable(text: string): string[] {
  const found = new Set<string>();
  for (const g of graphemes(text)) {
    if (g === '\n' || emojiKey(g)) continue;
    if (EMOJI.test(g) || CONTROL.test(g) || PRIVATE.test(g)) found.add(g);
  }
  return [...found];
}

/** 字の幅の目安（em）。全角は1、そのほかは0.6（Noto Sans JP の英数字より少し広め＝あふれを見落とさない側）。 */
function approxEm(s: string): number {
  let w = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    const wide =
      (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) || cp >= 0x20000;
    w += wide ? 1 : 0.6;
  }
  return w;
}

/** PDF での行数の目安（11pt・行送り17pt・幅118mm、ぶら下げなし）。 */
export function estimateLines(text: string): { lines: number; maxLines: number; overflow: boolean } {
  const size = DIARY.textSize;
  // 絵にする絵文字は全角の1字（私用領域の1字に置き換えて数える。0x20000 より上なので全角）
  const lines = wrapText(encodeEmoji(text), mm(CONTENT_W), (s) => approxEm(s) * size, { hang: false });
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const max = maxTextLines();
  return { lines: lines.length, maxLines: max, overflow: lines.length > max };
}
