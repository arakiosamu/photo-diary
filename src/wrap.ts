import { graphemes } from './text';

/** 行頭に来てはいけない文字（禁則）。 */
const NO_LINE_START = new Set(
  Array.from('、。，．,.・：；:;？！?!ー〜～)]}）〕］｝〉》」』】〙〗’”ゝゞヽヾぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ々'),
);
/** 行末に来てはいけない文字。 */
const NO_LINE_END = new Set(Array.from('([{（〔［｛〈《「『【〘〖‘“'));

/**
 * 文章を指定幅で折り返す。日本語は1文字ごとに折り返せる。
 * 英数字の連続（単語）はなるべく分けない。禁則は1文字の追い出し・追い込みで処理する。
 * hang=false なら追い込み（句読点のぶら下げ）をせず、行は必ず maxWidth の内側に収める（PDF の本文。余白にかけない）。
 */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number, opts: { hang?: boolean } = {}): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    lines.push(...wrapParagraph(para, maxWidth, measure, opts.hang ?? true));
  }
  return lines;
}

function tokenize(para: string): string[] {
  const tokens: string[] = [];
  let word = '';
  for (const g of graphemes(para)) {
    if (/^[A-Za-z0-9'\-]$/.test(g)) {
      word += g;
      continue;
    }
    if (word) { tokens.push(word); word = ''; }
    tokens.push(g);
  }
  if (word) tokens.push(word);
  return tokens;
}

function wrapParagraph(para: string, maxWidth: number, measure: (s: string) => number, hang: boolean): string[] {
  if (para === '') return [''];
  const tokens = tokenize(para);
  const lines: string[][] = [];
  let cur: string[] = [];
  let width = 0;
  for (const tok of tokens) {
    const w = measure(tok);
    if (cur.length > 0 && width + w > maxWidth) {
      if (tok === ' ' || tok === '　') {
        // 行末の空白は捨てる
        lines.push(cur); cur = []; width = 0;
        continue;
      }
      if (hang && NO_LINE_START.has(tok) && width + w <= maxWidth * 1.08) {
        // 追い込み（ぶら下げ）: 少しはみ出しても同じ行に入れる
        cur.push(tok); width += w;
        continue;
      }
      let carry: string[] = [];
      if (NO_LINE_START.has(tok) && cur.length > 1) {
        // 追い出し: 前の文字を次の行へ
        carry = [cur.pop()!];
      }
      while (cur.length > 1 && NO_LINE_END.has(cur[cur.length - 1])) {
        carry.unshift(cur.pop()!);
      }
      lines.push(cur);
      cur = carry;
      width = carry.reduce((s, t) => s + measure(t), 0);
    }
    if (cur.length === 0 && w > maxWidth) {
      // 1単語が1行に入りきらない時は文字単位で切る
      for (const ch of Array.from(tok)) {
        const cw = measure(ch);
        if (cur.length > 0 && width + cw > maxWidth) { lines.push(cur); cur = []; width = 0; }
        cur.push(ch); width += cw;
      }
      continue;
    }
    cur.push(tok);
    width += w;
  }
  if (cur.length) lines.push(cur);
  // 行末の半角空白は落とす（全角空白は意図した字下げなどのことがあるので残す）
  return lines.map((l) => l.join('').replace(/ +$/, ''));
}
