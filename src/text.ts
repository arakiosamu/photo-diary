/** 文章の上限（書記素＝見た目の1文字で数える）。 */
export const MAX_GRAPHEMES = 200;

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
