import { EMOJI_ALIASES, EMOJI_FILES } from './emojiList';
import { graphemes } from './text';

/**
 * 絵文字を、印刷の絵（Noto Color Emoji の1文字ずつの PNG、public/emoji/）で描くための下ごしらえ。
 *
 * 絵にできる絵文字（見た目の1文字。ZWJ の組・肌の色・国旗・キーキャップ・FE0F つきも）は、文章の中で
 * 「私用領域の1字」（U+F0000 + 一覧の番号）に置き換えてから、折り返し・字間・描画に渡す。1字なので、
 * 折り返し（src/wrap.ts）では全角の1字として扱われ、字間（src/spacing.ts）では全角の箱に入る。
 * 描く時（src/textface.ts の emojiFace、src/svgText.ts の emojiOutlineFace）に、この1字を絵にする。
 * この置き換えは画面と書き出しの中だけで、保存する文章は変えない。
 */

/** 置き換えに使う私用領域の始まり（補助私用領域A） */
export const EMOJI_BASE = 0xf0000;

let files: string[] | null = null;
let index: Map<string, number> | null = null;
const table = () => {
  if (!files) {
    files = EMOJI_FILES.split(' ');
    index = new Map(files.map((k, i) => [k, i]));
    for (const pair of EMOJI_ALIASES.split(' ').filter(Boolean)) {
      const [from, to] = pair.split(':');
      const i = index.get(to);
      if (i !== undefined && !index.has(from)) index.set(from, i);
    }
  }
  return { files: files!, index: index! };
};

/** 絵文字として描く並びか（FE0F・ZWJ・キーキャップ・肌の色・国旗・タグがあるか、ふだんから絵文字の見た目の字か） */
const EMOJI_LIKE = /️|‍|⃣|[\u{1F3FB}-\u{1F3FF}]|\p{Regional_Indicator}|[\u{E0020}-\u{E007F}]/u;
const PRESENTATION = /^\p{Emoji_Presentation}/u;

const hex = (cp: number) => cp.toString(16).padStart(4, '0');

/** 絵文字として描く並びか（絵があるかどうかは問わない） */
export function isEmojiLike(g: string): boolean {
  return !g.includes('\uFE0E') && (EMOJI_LIKE.test(g) || PRESENTATION.test(g));
}

/** 見た目の1文字の絵の名前（public/emoji/<名前>.png）。絵にしない字は null */
export function emojiKey(g: string): string | null {
  if (g.length < 1 || g.includes('︎')) return null; // FE0E は「文字として」の指定
  if (!EMOJI_LIKE.test(g) && !PRESENTATION.test(g)) return null;
  const cps = Array.from(g, (c) => c.codePointAt(0)!).filter((cp) => cp !== 0xfe0f);
  const { files, index } = table();
  const i = index.get(cps.map(hex).join('_'));
  return i === undefined ? null : files[i];
}

/** 置き換えた1字か */
export function isEmojiPlaceholder(cp: number): boolean {
  return cp >= EMOJI_BASE && cp < EMOJI_BASE + table().files.length;
}

/** 置き換えた1字の絵の名前 */
export function placeholderKey(cp: number): string {
  return table().files[cp - EMOJI_BASE];
}

/**
 * 絵にできる絵文字を、置き換えの1字にする。usable を渡すと、そこで false の絵（読めなかった絵）は「〓」にする。
 * 絵のない絵文字の並び（Noto にない ZWJ の組など）も、見た目の1文字ごとに「〓」1つにする。
 * もとから文章にある私用領域の字（置き換えと重なる範囲）は「〓」にする（取り違えないため）。
 */
export function encodeEmoji(text: string, usable?: (key: string) => boolean): string {
  const { index } = table();
  let out = '';
  for (const g of graphemes(text)) {
    const key = emojiKey(g);
    if (key) {
      out += usable && !usable(key) ? '〓' : String.fromCodePoint(EMOJI_BASE + index.get(key)!);
      continue;
    }
    if (isEmojiLike(g)) { out += '〓'; continue; }
    for (const ch of g) out += isEmojiPlaceholder(ch.codePointAt(0)!) ? '〓' : ch;
  }
  return out;
}

/** 置き換えた文章に出てくる絵の名前 */
export function emojiKeysIn(encoded: string, into = new Set<string>()): Set<string> {
  for (const ch of encoded) {
    const cp = ch.codePointAt(0)!;
    if (isEmojiPlaceholder(cp)) into.add(placeholderKey(cp));
  }
  return into;
}

/** 絵の置き場所（ページからの相対。GitHub Pages のサブパスでもそのまま動く） */
export function emojiUrl(key: string, base = './emoji/'): string {
  return `${base}${key}.png`;
}

/**
 * 絵を置く四角（字の大きさ size・全角の箱の幅 box のとき。pt）。bottom はベースラインから下端までの高さ。
 * 一辺は箱の幅にし、上下は和文の字面（Noto Sans JP の全角の枠: ベースラインの上 0.88・下 0.12）の中央にそろえる。
 */
export function emojiBox(size: number, box: number): { bottom: number; side: number } {
  const center = size * 0.38;
  return { bottom: center - box / 2, side: box };
}
