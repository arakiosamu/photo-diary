// 見本PDF用のダミーデータ（写真は jpeg-js で作るグラデーションと図形）。
import jpeg from 'jpeg-js';
import type { PrintEntry } from '../src/types';

/**
 * noise を付けると、実際の写真に近いファイルサイズになる（グラデーションだけだと JPEG がとても小さい）。
 * 2400x1800 で noise 40 のとき、1枚およそ 1MB。
 */
export function makePhoto(w: number, h: number, seed: number, noise = 0): Uint8Array {
  const data = Buffer.alloc(w * h * 4);
  let rnd = seed * 9973 + 1;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * noise;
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
      if (noise) { const d = rand(); data[i] += d; data[i + 1] += d; data[i + 2] += d; }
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

/** 30日分の見本などで、7日目以降に使う文章（季節の短い日記・長い日・改行の多い日を混ぜる） */
const MORE_TEXTS = [
  '朝の空が高い。洗濯物がよく乾いた。',
  '駅前のパン屋で、焼きたてのクロワッサンを買った。まだ温かいうちに公園のベンチで食べた。',
  '雨。傘を忘れて、コンビニで買った。家に同じ傘が3本ある。',
  '夕方、川沿いを散歩。鴨が5羽。夕焼けがきれいで、写真を何枚も撮った。',
  '今日の買い物\nにんじん\nたまねぎ\nじゃがいも\nカレーのルー\n夜はカレー。',
  '友だちから手紙が届いた。返事を書こうとして、便せんを探すのに30分かかった。',
  '図書館で借りた本を返しに行って、また3冊借りてきた。読み終わる日は来るのだろうか。',
  '早起きして、近所の神社まで歩いた。境内に人はいなくて、鳥の声だけが聞こえた。帰り道、朝日が屋根を照らしていた。こういう朝があると、一日が長く感じる。',
];

/** 見本の日記。count 日分（既定は7日分）。日付は 2026-12-10 から続く。 */
export function sampleEntries(count = TEXTS.length, opts: { noise?: number; start?: string } = {}): PrintEntry[] {
  // 横長・縦長・正方形・パノラマ・写真なし を混ぜる
  const sizes: Array<[number, number] | null> = [[2400, 1800], [1800, 2400], [2400, 2400], [2400, 1000], null, [2400, 1600], [1350, 2400]];
  const start = new Date(`${opts.start ?? '2026-12-10'}T00:00:00Z`);
  // 同じ大きさの写真は使い回す（作るのに時間がかかるため）。PDF には日ごとに別の画像として入る
  const photos = new Map<string, Uint8Array>();
  return Array.from({ length: count }, (_, i) => {
    const text = i < TEXTS.length ? TEXTS[i] : MORE_TEXTS[(i - TEXTS.length) % MORE_TEXTS.length];
    const size = sizes[i % sizes.length];
    const date = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
    if (!size) return { date, text };
    const [w, h] = size;
    const seed = (i % 14) + 1;
    const key = `${w}x${h}-${seed}`;
    if (!photos.has(key)) photos.set(key, makePhoto(w, h, seed, opts.noise ?? 0));
    return { date, text, photo: { jpeg: photos.get(key)!, width: w, height: h } };
  });
}
