// 見本PDF用のダミーデータ（写真は jpeg-js で作るグラデーションと図形）。
import jpeg from 'jpeg-js';
import type { PrintEntry } from '../src/types';

function makePhoto(w: number, h: number, seed: number): Uint8Array {
  const data = Buffer.alloc(w * h * 4);
  const hue = (seed * 67) % 360;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const t = x / w, u = y / h;
      const cx = (x - w / 2) / w, cy = (y - h * 0.45) / h;
      const sun = cx * cx + cy * cy < 0.02 ? 1 : 0;
      const [r, g, b] = hsl((hue + u * 60) % 360, 0.55, 0.35 + 0.35 * (1 - u));
      data[i] = sun ? 250 : r * 255 * (0.8 + 0.2 * t);
      data[i + 1] = sun ? 240 : g * 255;
      data[i + 2] = sun ? 200 : b * 255;
      data[i + 3] = 255;
      if (u > 0.75 + 0.05 * Math.sin(t * 12 + seed)) {
        data[i] = 40; data[i + 1] = 90 + 40 * t; data[i + 2] = 50;
      }
    }
  }
  return new Uint8Array(jpeg.encode({ data, width: w, height: h }, 88).data);
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

const TEXTS = [
  '朝から雪。駅までの道で、子どもたちが小さな雪だるまを作っていた。帰りに見たら、だれかがみかんの鼻をつけてくれていた。',
  '久しぶりに図書館へ。窓ぎわの席で「ゆっくり読む」と決めて、一冊を最後まで読んだ。外が暗くなるのが早い。',
  'Mt. Takao に登った。紅葉はもう終わりかけ。山頂で食べたおにぎりが、なぜかいつもよりおいしい。',
  '今日は200字いっぱいまで書いてみる日。'.padEnd(200, 'あいうえおかきくけこさしすせそ、たちつてと。'),
  '短い日。',
  '改行のテスト。\n一行目。\n二行目。\n\n空行のあと。',
  '絵文字🍊は印刷用のフォントにないので、別の記号に置き換わる。',
];

export function sampleEntries(): PrintEntry[] {
  // 横長・縦長・正方形・パノラマ・写真なし を混ぜる
  const sizes: Array<[number, number] | null> = [[2400, 1800], [1800, 2400], [2400, 2400], [2400, 1000], null, [2400, 1600], [1350, 2400]];
  return TEXTS.map((text, i) => {
    const size = sizes[i % sizes.length];
    const date = `2026-12-${String(10 + i).padStart(2, '0')}`;
    if (!size) return { date, text };
    const [w, h] = size;
    return { date, text, photo: { jpeg: makePhoto(w, h, i + 1), width: w, height: h } };
  });
}
