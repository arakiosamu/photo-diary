/**
 * 表紙・裏表紙のデザイン（素材画像と、文字を入れる枠の位置）。
 * 素材は assets/sozai_*.jpg（A〜L、2123x2977px前後 = 塗り足し込みA5でおよそ350dpi）。
 * アプリと見本PDFは、画素数はそのままで再圧縮した public/covers/ を使う（npm run covers で作り直す）。
 * assets/web/*_480.jpg は画面用の小さい版。
 *
 * 使う素材を変えるには COVER_SET を書き換える（COVER_SETS のどれか）。
 * 素材の構図が変わった時は、COVER_ARTS の frame（画像の幅・高さに対する割合、左上原点）を直す。
 */
export interface Frame {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type Writing = 'horizontal' | 'vertical';
export type TextColor = 'navy' | 'gray' | 'white';

export interface CoverArtSpec {
  /** assets/ の中のファイル名（高解像度版。public/covers/ に再圧縮版、assets/web/ に 480px 版） */
  file: string;
  /** 画面用の小さい版（assets/web/） */
  thumb: string;
  /** タイトル・期間を入れる枠（白い枠や白地） */
  frame: Frame;
  /** 表紙にした時のタイトルの組み方 */
  writing: Writing;
  /** 枠の中での寄せ方（横書きの時） */
  align: 'center' | 'left';
  /** 文字色（白地・淡い地は navy/gray、黒地は white） */
  color: TextColor;
  note: string;
}

const W = 2123;
const H = 2977;
const f = (x0: number, y0: number, x1: number, y1: number, h = H): Frame => ({ x0: x0 / W, y0: y0 / h, x1: x1 / W, y1: y1 / h });
const spec = (key: string, frame: Frame, writing: Writing, align: 'center' | 'left', color: TextColor, note: string): CoverArtSpec => ({
  file: `sozai_${key}.jpg`,
  thumb: `sozai_${key}_480.jpg`,
  frame,
  writing,
  align,
  color,
  note,
});

/** 素材ごとの文字の置き場所。どの素材も表紙にも裏表紙にも使える（裏表紙には期間だけ入れる）。 */
export const COVER_ARTS: Record<string, CoverArtSpec> = {
  A: spec('A', f(0, 1889, W, 2978, 2978), 'horizontal', 'center', 'navy', '白地に青〜紫の縦帯3本。下の白地に文字'),
  B: spec('B', f(538, 897, 1585, 1944, 2978), 'horizontal', 'center', 'navy', '青のインク全面＋金箔。中央の白い正方形に文字'),
  C: spec('C', f(0, 1562, 835, 2395, 2978), 'horizontal', 'left', 'gray', '淡い水色のマーブル＋金の線。左下の灰色の枠に文字'),
  D: spec('D', f(0, 2432, W, 2978, 2978), 'horizontal', 'center', 'navy', '白地に紺の円2つと青紫のインクの円。下の白地に文字'),
  E: spec('E', f(318, 0, 648, 1787), 'vertical', 'center', 'navy', '青〜水色のインク全面＋金の線。左上の縦長の白枠に縦書き'),
  F: spec('F', f(0, 1958, W, 2310), 'horizontal', 'center', 'white', '黒地に青の四角3つ。下の2つの間の黒地に白い文字'),
  G: spec('G', f(0, 0, W, 384), 'horizontal', 'center', 'navy', '白地に水色〜青の大きな四角。上の白地に文字'),
  H: spec('H', f(0, 388, 531, 2286), 'vertical', 'center', 'navy', '水色〜ピンクのインク全面。左の白枠に縦書き'),
  I: spec('I', f(0, 0, 406, H), 'vertical', 'center', 'navy', '濃い青のインク全面。左端の白い帯に縦書き'),
  J: spec('J', f(0, 2300, W, H), 'horizontal', 'center', 'navy', '白地に青紫の縦帯2本。下の白地に文字'),
  K: spec('K', f(0, 2517, W, H), 'horizontal', 'center', 'navy', '白地に青〜水色の大きな四角としおり。下の白地に文字'),
  L: spec('L', f(0, 1900, W, H), 'horizontal', 'center', 'navy', '上半分に青のインク、下半分の白地に文字'),
};

export const COVER_KEYS = Object.keys(COVER_ARTS);

export interface CoverSet {
  id: string;
  label: string;
  front: string;
  back: string;
}

/** 表紙と裏表紙の組み合わせの案（見本PDF用）。 */
export const COVER_SETS: CoverSet[] = [
  { id: '1', label: '案1: 表紙E（縦書き）／裏表紙D', front: 'E', back: 'D' },
  { id: '2', label: '案2: 表紙B（白い正方形）／裏表紙C（灰色の枠）', front: 'B', back: 'C' },
  { id: '3', label: '案3: 表紙L（横書き）／裏表紙J', front: 'L', back: 'J' },
];

/** 既定の組み合わせ（案1）。差し替えはここを書き換える。画面で選んだものは端末に覚える。 */
export const COVER_SET = COVER_SETS[0];

export interface CoverArt {
  jpeg: Uint8Array;
  frame: Frame;
  writing: Writing;
  align: 'center' | 'left';
  color: TextColor;
}

/** 高解像度の JPEG と素材の設定から CoverArt を作る。 */
export function coverArt(key: string, jpeg: Uint8Array): CoverArt {
  const s = COVER_ARTS[key];
  return { jpeg, frame: s.frame, writing: s.writing, align: s.align, color: s.color };
}
