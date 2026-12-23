// フォントのかなが Unicode のひらがな・カタカナの位置にあるか確かめる。
// 昔の1バイトフォント（英字の位置にかなの形）だと、かなの位置に形がなく、英字の位置にだけ形がある。
// 使い方: npx tsx scripts/check-font-cmap.ts public/fonts/extra/AikoWeb.otf ...
import { readFileSync } from 'node:fs';
import * as hb from 'harfbuzzjs';

for (const path of process.argv.slice(2)) {
  const font = new hb.Font(new hb.Face(new hb.Blob(new Uint8Array(readFileSync(path))), 0));
  const count = (a: number, b: number) => {
    let n = 0;
    for (let cp = a; cp <= b; cp++) {
      const g = font.nominalGlyph(cp);
      if (g && font.glyphToJson(g).length) n++;
    }
    return n;
  };
  const hira = count(0x3041, 0x3096);
  const kata = count(0x30a1, 0x30fa);
  const ascii = count(0x21, 0x7e);
  const halfKana = count(0xff61, 0xff9f);
  const ok = hira >= 70 && kata >= 70;
  console.log(`${path}: ひらがな ${hira}/86、カタカナ ${kata}/90、ASCII ${ascii}/94、半角カナ ${halfKana} → ${ok ? 'かなは Unicode の位置にある' : '要確認（1バイトフォントの可能性）'}`);
}
