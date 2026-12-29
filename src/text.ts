/**
 * 文章の上限（書記素＝見た目の1文字で数える）。
 * いちばん小さい字（8.5pt）で、改行なしの文章がどの本文フォントでも枠に入る字数を10字単位に切り下げたもの
 * （npx tsx scripts/measure-max-chars.ts。いちばん少ない油性マジックで403字）。
 */
export const MAX_GRAPHEMES = 400;

const segmenter: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('ja', { granularity: 'grapheme' })
    : null;

/** 文字列を書記素の配列に分ける（絵文字や結合文字を1文字として扱う）。 */
export function graphemes(text: string): string[] {
  if (segmenter) return Array.from(segmenter.segment(text), (s) => s.segment);
  return Array.from(text);
}

export function graphemeCount(text: string): number {
  return graphemes(text).length;
}

export function remaining(text: string, max = MAX_GRAPHEMES): number {
  return max - graphemeCount(text);
}

/** 改行コードをそろえる（CRLF/CR → LF）。 */
export function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** フォントにない文字（絵文字など）は「〓」に置き換える（豆腐を出さない）。 */
export function sanitizeForFont(text: string, hasGlyph: (cp: number) => boolean): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (ch === '\n') { out += ch; continue; }
    // 異体字セレクタ・ZWJ・制御文字は捨てる
    if ((cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0x200d || (cp >= 0xe0100 && cp <= 0xe01ef) || cp < 0x20) continue;
    out += hasGlyph(cp) ? ch : '〓';
  }
  return out;
}
