import type { OutlineFont, OutlineGlyph } from './textface';

/**
 * 古い Mac の1バイトのかなフォント（AMAYADORI・CinemaTime・SAKURA）の対応表。
 *
 * これらのフォントは、ひらがなを英数字の文字コードの位置に入れてある（JIS かなキーボードの配列。
 * 「a」の位置に「ち」、「3」の位置に「あ」など）。フォントファイルは変えずに、描くときに
 * 「かな（Unicode）→ そのフォントの文字コード」に置き換えて字形を取り出す。
 * 表にない字（漢字・カタカナ・英数字など）は「ない字」として Noto Sans JP で補う。
 *
 * 文字コードはフォントの (3,1) cmap での値（ASCII の範囲はそのまま。0x80 以上は Mac Roman を
 * Unicode に直した値で、例えば Mac の 0xEA は U+00CD）。対応表の図は docs/legacy-fonts/ にある。
 * 使用許諾が fsType 1（埋め込み禁止）なので、PDF には埋め込まず、アウトラインで描く。
 */
export type LegacyMapId = 'amayadori' | 'cinetime' | 'sakuraKana' | 'sakuraAlp';

/** 4つのフォントに共通の、JIS かなキーボードの配列。左がかな、右がそのフォントでの文字コード（ASCII）。 */
const KEYBOARD: [string, string][] = [
  // 清音（46字）
  ['あいうえお', '3e456'],
  ['かきくけこ', 'tgh:b'],
  ['さしすせそ', 'xdrpc'],
  ['たちつてと', 'qazws'],
  ['なにぬねの', 'ui1,k'],
  ['はひふへほ', 'fv2^-'],
  ['まみむめも', 'jn]/m'],
  ['やゆよ', '789'],
  ['らりるれろ', 'ol.;_'],
  ['わをん', '0Oy'],
  // 濁音・半濁音（どれも1字の字形がある）
  ['がぎぐげご', 'TGH*B'],
  ['ざじずぜぞ', 'XDRPC'],
  ['だぢづでど', 'QAIWS'],
  ['ばびぶべぼ', 'FV"~='],
  ['ぱぴぷぺぽ', 'JKLMN'],
  // 小さいかな
  ['ぁぃぅぇぉ', '#E$%&'],
  ['ゃゅょっ', "'()Z"],
  // 記号
  ['、。ー', '<>`'],
];

function table(pairs: [string, string][]): Map<number, number> {
  const m = new Map<number, number>();
  for (const [kana, codes] of pairs) {
    const k = [...kana];
    const c = [...codes];
    if (k.length !== c.length) throw new Error(`対応表の長さが合いません: ${kana} / ${codes}`);
    k.forEach((ch, i) => m.set(ch.codePointAt(0)!, c[i].codePointAt(0)!));
  }
  return m;
}

function build(extra: [string, string][], remove: string = ''): Map<number, number> {
  const m = table([...KEYBOARD, ...extra]);
  for (const ch of remove) m.delete(ch.codePointAt(0)!);
  // 半角の空白はどのフォントにもある（幅 500）
  m.set(0x20, 0x20);
  return m;
}

/** 英字の範囲（SAKURA の英字フォント用）。全角の英数字も同じ字形で描く。 */
function alphabet(): Map<number, number> {
  const m = new Map<number, number>();
  for (let c = 0x20; c <= 0x7e; c++) {
    if (c === 0x27 || c === 0x60) continue; // ' と ` はない（’ はある。‘ は輪郭が空）
    m.set(c, c);
    if (c > 0x20) m.set(c + 0xfee0, c); // 全角 ！〜～
  }
  m.set(0x27, 0x2019); // ' → ’
  m.set(0x2019, 0x2019);
  m.delete(0xff5e); // 全角のチルダ（～）は「〜」の代わりに使われることが多いので補う側で描く
  return m;
}

export const LEGACY_MAPS: Record<LegacyMapId, Map<number, number>> = {
  // AMAYADORI48: 「ゐ」「ゑ」、文字としての濁点・半濁点（幅のある字）、！？ もある
  amayadori: build([
    ['ゐゑ', 'Y+'],
    ['゛゜゙゚', '@[@['],
    ['!?！？', '!?!?'],
  ]),
  // CinemaTime: 「ゐ」「ゑ」の位置は空。代わりに「」がある
  cinetime: build([
    ['゛゜゙゚', '@[@['],
    ['!?！？', '!?!?'],
    ['「」', '{}'],
  ]),
  // SAKURAひらがな: ! の位置は桜の飾り、? の位置は中黒。0x40・0x5B は幅のない濁点・半濁点で、
  // 前の字に重ねる形（結合文字 U+3099・U+309A に当てる）。0x2B は小さい「け」、0x59 は「づ」。
  // 0x7B・0x7D は左下・右上のかぎ（⌞ ⌝）で「」には見えないので使わない（Noto Sans JP で補う）
  sakuraKana: build([
    ['・', '?'],
    ['゙゚', '@['],
    ['ゔ', 'Í'],
  ]),
  // SAKURA（英字）: ASCII の位置にそのまま英数字と記号
  sakuraAlp: alphabet(),
};

export interface LegacyPart {
  font: OutlineFont;
  map: Map<number, number>;
}

/**
 * 対応表を通して字形を取り出すフォントにする。parts は先にあるものほど優先（SAKURA はひらがな → 英字）。
 * 字形の番号は part ごとにずらす（PDF の Form XObject の使い回しで取り違えないように）。
 */
export function remapFont(parts: LegacyPart[]): OutlineFont {
  if (!parts.length) throw new Error('フォントがありません');
  const upm = parts[0].font.unitsPerEm;
  const find = (cp: number) => {
    for (let i = 0; i < parts.length; i++) {
      const code = parts[i].map.get(cp);
      if (code !== undefined && parts[i].font.hasGlyphForCodePoint(code)) return { i, code };
    }
    return null;
  };
  const cache = new Map<number, OutlineGlyph>();
  return {
    unitsPerEm: upm,
    weightClass: parts[0].font.weightClass,
    hasGlyphForCodePoint: (cp) => find(cp) !== null,
    glyphForCodePoint(cp) {
      const hit = cache.get(cp);
      if (hit) return hit;
      const f = find(cp);
      if (!f) throw new Error(`U+${cp.toString(16)} はこのフォントの対応表にありません`);
      const p = parts[f.i];
      const g = p.font.glyphForCodePoint(f.code);
      const k = upm / p.font.unitsPerEm;
      const out: OutlineGlyph =
        k === 1
          ? { ...g, id: g.id + f.i * 0x10000 }
          : {
              id: g.id + f.i * 0x10000,
              advanceWidth: g.advanceWidth * k,
              bbox: { minX: g.bbox.minX * k, minY: g.bbox.minY * k, maxX: g.bbox.maxX * k, maxY: g.bbox.maxY * k },
              path: { commands: g.path.commands.map((c) => ({ command: c.command, args: c.args.map((v) => v * k) })) },
            };
      cache.set(cp, out);
      return out;
    },
  };
}

/**
 * 画面のプレビュー用: 文章を「どのフォントで、どの文字コードで描くか」の区切りにする。
 * part は parts の番号（-1 は補う側＝ふつうのフォント）。text は置き換え後の文字。
 */
export function legacySegments(text: string, maps: Map<number, number>[]): { part: number; text: string }[] {
  const out: { part: number; text: string }[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    let part = -1;
    let s = ch;
    for (let i = 0; i < maps.length; i++) {
      const code = maps[i].get(cp);
      if (code !== undefined) { part = i; s = String.fromCodePoint(code); break; }
    }
    const last = out[out.length - 1];
    if (last && last.part === part) last.text += s;
    else out.push({ part, text: s });
  }
  return out;
}
