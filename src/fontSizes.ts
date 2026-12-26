// npm run font-sizes で作るファイル（手で直さない）。
// フォントの id ごとの、見た目の大きさを Noto Sans JP にそろえる倍率（本文の基準の大きさに掛ける）。
// 字の輪郭の高さ・字の送り・英数字の高さで比べる（scripts/measure-font-sizes.ts）。範囲は 9〜12.5pt 相当（基準 11pt）
export const FONT_SIZE_ADJUST: Record<string, number> = {
  "default": 1,
  "flop": 1,
  "aiko": 1,
  "cookieB": 1.1,
  "amayadori": 1.13,
  "cinetime": 1.13,
  "sakura": 1.13,
  "zenmaru": 1.02,
  "hachimaru": 0.97,
  "yusei": 1.05,
  "shippori": 1.02,
  "bizudp": 0.99,
  "kamome": 1.11,
  "hiragino": 1.01,
};

/** フォントの倍率（ないフォントは 1） */
export function sizeAdjust(id: string | null | undefined): number {
  return (id && FONT_SIZE_ADJUST[id]) || 1;
}
