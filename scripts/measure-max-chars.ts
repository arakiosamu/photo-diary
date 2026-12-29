// 文章の上限（src/text.ts の MAX_GRAPHEMES）を測る: npx tsx scripts/measure-max-chars.ts
// いちばん小さい字（8.5pt）で、改行なしの文章が、どの本文フォントでも枠に入る字数を測り、10字単位に切り下げる。
// 文章は、ふつうの日記の文（かな・漢字・句読点・かぎかっこ・数字・英字の混ざったもの）と、かなだけ・漢字だけ・句読点の多い文。
// 字の幅は画面・PDF と同じ描き方（フォントごとの大きさと字間の補正、補う字も同じ）で測る。
// ヒラギノ明朝は、この Mac にファイルがある時だけ測る。
import { BODY_FONTS } from '../src/titleFonts';
import { wrapLikePdf, type OutlineFace } from '../src/svgText';
import { graphemes } from '../src/text';
import { MIN_TEXT_SIZE } from '../src/layout';
import { bodyFaceOf, bodyFontBytes } from './body-faces';
import { MAX_CHAR_SAMPLES } from './sample-data';

/** 改行なしで、8.5pt の枠に入るいちばん多い字数 */
function maxFit(face: OutlineFace, sample: string): number {
  const g = graphemes(sample.repeat(20));
  let lo = 0;
  let hi = g.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (wrapLikePdf(g.slice(0, mid).join(''), face).overflow) hi = mid - 1;
    else lo = mid;
  }
  return lo;
}

const names = Object.keys(MAX_CHAR_SAMPLES);
const rows: string[] = [];
let min = Infinity;
for (const def of BODY_FONTS) {
  if (bodyFontBytes(def) === undefined) { rows.push(`| ${def.label} | （この Mac にファイルがないので測らない） |`); continue; }
  const face = await bodyFaceOf(def.id);
  const cells = names.map((n) => maxFit(face, MAX_CHAR_SAMPLES[n]));
  min = Math.min(min, ...cells);
  rows.push(`| ${def.label} | ${cells.join(' | ')} |`);
}
console.log(`${MIN_TEXT_SIZE}pt で改行なしの文章が枠に入る字数\n| フォント | ${names.join(' | ')} |\n|---|${names.map(() => '---').join('|')}|\n${rows.join('\n')}\n`);
console.log(`いちばん少ない字数: ${min} → 上限 ${Math.floor(min / 10) * 10} 字`);
