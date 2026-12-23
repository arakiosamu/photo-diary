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

export interface CoverArtSpec {
  /** assets/ の中のファイル名 */
  file: string;
  /** 文字を入れる枠 */
  frame: Frame;
  /** 表紙として使う時のタイトルの組み方 */
  writing: Writing;
  /** 枠の中での寄せ方（横書きの時） */
  align: 'center' | 'left';
  note: string;
}

const W = 2123;
const H = 2977;
const f = (x0: number, y0: number, x1: number, y1: number, h = H): Frame => ({ x0: x0 / W, y0: y0 / h, x1: x1 / W, y1: y1 / h });

export const COVER_ARTS: Record<string, CoverArtSpec> = {
  A: { file: 'sozai_A.jpg', frame: f(0, 1889, W, 2978, 2978), writing: 'horizontal', align: 'center', note: '白地に青〜紫の縦帯3本。下の白地に文字' },
  B: { file: 'sozai_B.jpg', frame: f(538, 897, 1585, 1944, 2978), writing: 'horizontal', align: 'center', note: '青のインク全面＋金箔。中央の白い正方形に文字' },
  C: { file: 'sozai_C.jpg', frame: f(0, 1562, 835, 2395, 2978), writing: 'horizontal', align: 'left', note: '淡い水色のマーブル＋金の線。左下の灰色の枠に文字' },
  D: { file: 'sozai_D.jpg', frame: f(0, 2432, W, 2978, 2978), writing: 'horizontal', align: 'center', note: '白地に紺の円2つと青紫のインクの円。下の白地に文字' },
  E: { file: 'sozai_E.jpg', frame: f(318, 0, 648, 1787), writing: 'vertical', align: 'center', note: '青〜水色のインク全面。左上の縦長の白枠に縦書き' },
  F: { file: 'sozai_F.jpg', frame: f(0, 0, 0, 0), writing: 'horizontal', align: 'center', note: '黒地に青の四角3つ（文字なしの裏表紙向き）' },
  G: { file: 'sozai_G.jpg', frame: f(0, 1700, 470, 2977), writing: 'vertical', align: 'left', note: '白地に水色〜青の大きな四角。左の白地に文字' },
  H: { file: 'sozai_H.jpg', frame: f(0, 388, 531, 2286), writing: 'vertical', align: 'center', note: '水色〜ピンクのインク全面。左の白枠に縦書き' },
  I: { file: 'sozai_I.jpg', frame: f(0, 1700, 406, 2977), writing: 'vertical', align: 'left', note: '濃い青のインク全面。左端の白い帯に文字' },
  J: { file: 'sozai_J.jpg', frame: f(0, 2300, W, H), writing: 'horizontal', align: 'center', note: '白地に青紫の縦帯2本。下の白地に文字' },
  K: { file: 'sozai_K.jpg', frame: f(0, 2517, W, H), writing: 'horizontal', align: 'center', note: '白地に青〜水色の大きな四角としおり。下の白地に文字' },
  L: { file: 'sozai_L.jpg', frame: f(0, 1900, W, H), writing: 'horizontal', align: 'center', note: '上半分に青のインク、下半分の白地に文字' },
};

export interface CoverSet {
  id: string;
  label: string;
  front: string;
  back: string;
}

/** 表紙と裏表紙の組み合わせの案。 */
export const COVER_SETS: CoverSet[] = [
  { id: '1', label: '案1: 表紙E（縦書き）／裏表紙D', front: 'E', back: 'D' },
  { id: '2', label: '案2: 表紙B（白い正方形）／裏表紙C（灰色の枠）', front: 'B', back: 'C' },
  { id: '3', label: '案3: 表紙L（横書き）／裏表紙J', front: 'L', back: 'J' },
];

/** アプリで使う組み合わせ。差し替えはここを書き換える。 */
export const COVER_SET = COVER_SETS[0];

export interface CoverArt {
  jpeg: Uint8Array;
  frame: Frame;
  writing: Writing;
  align: 'center' | 'left';
}
