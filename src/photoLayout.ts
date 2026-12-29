/**
 * 1日に写真を1〜4枚並べる時の並べ方。写真枠（118×118mm）の大きさは1枚の時と同じで、その中を分ける。
 *
 * 決まり（1枚の時と同じ）: 写真は切らない（縦横比を保ったまま枠に収める＝contain）。
 * 2枚以上は、写真どうしのすき間（PHOTO_GAP_MM、白）をあけて並べた「まとまり」を作り、それを枠に収めて真ん中に置く。
 * まとまりの中では、横に並ぶ写真は高さを、縦に並ぶ写真は幅をそろえるので、写真の間にすき間以外の余白はできない。
 *
 * 並べ方の候補（写真の順番は変えない。1枚目がいちばん大きくなりやすい位置）:
 *   2枚: 左右・上下
 *   3枚: 大1（左）+小2（右に上下）、大1（上）+小2（下に左右）、3枚横、3枚縦
 *   4枚: 2×2（行ごとに高さをそろえる）、2×2（列ごとに幅をそろえる）、大1（上）+小3、大1（左）+小3、4枚横、4枚縦
 * 候補ごとに「写真が枠の何割を占めるか × (いちばん小さい写真の面積 ÷ いちばん大きい写真の面積)^BALANCE_POW」を計り、
 * いちばん大きいもの（同じくらいなら決まった順で前のもの）を選ぶ。大きさのそろい方を少し重んじるのは、
 * 1枚だけ大きく残りが切手くらいになる並べ方（横長4枚の「大1+小3」など）より、2×2 の方が見やすいため。
 * また、いちばん小さい写真の短い辺が MIN_SHORT_MM に届かない候補は、ほかに届く候補があれば選ばない。
 */
export const PHOTO_GAP_MM = 2;
/** これより小さい写真ができる並べ方は、なるべく選ばない（短い辺、mm） */
export const MIN_SHORT_MM = 28;
export const MAX_PHOTOS = 4;

export interface Size { width: number; height: number }
/** 枠の左上からの位置と大きさ（単位は枠と同じ） */
export interface Rect { x: number; y: number; width: number; height: number }

export type LayoutNode = number | { dir: 'row' | 'col'; items: LayoutNode[] };

const row = (...items: LayoutNode[]): LayoutNode => ({ dir: 'row', items });
const col = (...items: LayoutNode[]): LayoutNode => ({ dir: 'col', items });

export interface LayoutTemplate { id: string; label: string; tree: LayoutNode }

export const TEMPLATES: Record<number, LayoutTemplate[]> = {
  1: [{ id: '1', label: '1枚', tree: 0 }],
  2: [
    { id: '2-row', label: '左右', tree: row(0, 1) },
    { id: '2-col', label: '上下', tree: col(0, 1) },
  ],
  3: [
    { id: '3-big-left', label: '大1（左）+小2', tree: row(0, col(1, 2)) },
    { id: '3-big-top', label: '大1（上）+小2', tree: col(0, row(1, 2)) },
    { id: '3-row', label: '3枚横', tree: row(0, 1, 2) },
    { id: '3-col', label: '3枚縦', tree: col(0, 1, 2) },
  ],
  4: [
    { id: '4-grid-rows', label: '2×2（行ごと）', tree: col(row(0, 1), row(2, 3)) },
    { id: '4-grid-cols', label: '2×2（列ごと）', tree: row(col(0, 2), col(1, 3)) },
    { id: '4-big-top', label: '大1（上）+小3', tree: col(0, row(1, 2, 3)) },
    { id: '4-big-left', label: '大1（左）+小3', tree: row(0, col(1, 2, 3)) },
    { id: '4-row', label: '4枚横', tree: row(0, 1, 2, 3) },
    { id: '4-col', label: '4枚縦', tree: col(0, 1, 2, 3) },
  ],
};

/** 幅 = a × 高さ + b の形で、まとまりの縦横の関係を表す（すき間の分が b） */
interface Lin { a: number; b: number }

function lin(node: LayoutNode, aspects: number[], gap: number): Lin {
  if (typeof node === 'number') return { a: aspects[node], b: 0 };
  const parts = node.items.map((n) => lin(n, aspects, gap));
  const g = gap * (parts.length - 1);
  if (node.dir === 'row') {
    // 高さをそろえて横に並べる
    return { a: parts.reduce((s, p) => s + p.a, 0), b: parts.reduce((s, p) => s + p.b, 0) + g };
  }
  // 幅をそろえて縦に並べる: 高さ = Σ (w - b_i) / a_i + g
  const s = parts.reduce((t, p) => t + 1 / p.a, 0);
  const t = parts.reduce((u, p) => u + p.b / p.a, 0);
  return { a: 1 / s, b: (t - g) / s };
}

function place(node: LayoutNode, aspects: number[], gap: number, x: number, y: number, w: number, h: number, out: Rect[]) {
  if (typeof node === 'number') {
    out[node] = { x, y, width: w, height: h };
    return;
  }
  const parts = node.items.map((n) => lin(n, aspects, gap));
  if (node.dir === 'row') {
    let cx = x;
    node.items.forEach((n, i) => {
      const cw = parts[i].a * h + parts[i].b;
      place(n, aspects, gap, cx, y, cw, h, out);
      cx += cw + gap;
    });
  } else {
    let cy = y;
    node.items.forEach((n, i) => {
      const ch = (w - parts[i].b) / parts[i].a;
      place(n, aspects, gap, x, cy, w, ch, out);
      cy += ch + gap;
    });
  }
}

/** 決まった並べ方で、写真を枠（boxW × boxH）に収めた位置。まとまりは枠の真ん中に置く */
export function layoutWith(tree: LayoutNode, sizes: Size[], boxW: number, boxH: number, gap = PHOTO_GAP_MM): Rect[] {
  const aspects = sizes.map((s) => (s.width > 0 && s.height > 0 ? s.width / s.height : 1));
  const { a, b } = lin(tree, aspects, gap);
  // 高さ h のとき幅は a*h+b。枠の高さと幅の両方に収まる、いちばん大きい h
  let h = Math.min(boxH, (boxW - b) / a);
  let w = a * h + b;
  if (!(h > 0) || !(w > 0)) { h = Math.max(0, h); w = Math.max(0, w); }
  const out: Rect[] = new Array(sizes.length);
  place(tree, aspects, gap, (boxW - w) / 2, (boxH - h) / 2, w, h, out);
  return out;
}

export interface PhotoLayout {
  template: LayoutTemplate;
  rects: Rect[];
  /** 写真が枠に占める割合（0〜1） */
  coverage: number;
  /** いちばん小さい写真の短い辺 */
  minShort: number;
  /** 選ぶ時の点（coverage × 大きさのそろい方） */
  score: number;
}

/** 大きさのそろい方を、どれだけ重んじるか */
export const BALANCE_POW = 0.25;

function evaluate(t: LayoutTemplate, sizes: Size[], boxW: number, boxH: number, gap: number): PhotoLayout {
  const rects = layoutWith(t.tree, sizes, boxW, boxH, gap);
  const areas = rects.map((r) => r.width * r.height);
  const coverage = areas.reduce((s, a) => s + a, 0) / (boxW * boxH);
  const max = Math.max(...areas);
  const balance = max > 0 ? Math.min(...areas) / max : 0;
  return { template: t, rects, coverage, minShort: Math.min(...rects.map((r) => Math.min(r.width, r.height))), score: coverage * balance ** BALANCE_POW };
}

/** すべての候補（決まった順）。見本を作る時と、テストに使う */
export function layoutCandidates(sizes: Size[], boxW: number, boxH: number, gap = PHOTO_GAP_MM): PhotoLayout[] {
  const list = TEMPLATES[Math.min(Math.max(sizes.length, 1), MAX_PHOTOS)];
  return list.map((t) => evaluate(t, sizes.slice(0, MAX_PHOTOS), boxW, boxH, gap));
}

/** 同じくらい（この差より小さい）なら、決まった順で前の候補にする */
const TIE = 0.02;

/**
 * 写真（1〜4枚。順番どおり）を、枠（boxW × boxH。単位は自由。mm なら gap も mm）に並べる。
 * 返す位置は sizes と同じ順。写真がなければ空。
 */
export function layoutPhotos(sizes: Size[], boxW: number, boxH: number, gap = PHOTO_GAP_MM, minShort = MIN_SHORT_MM): PhotoLayout | null {
  if (!sizes.length) return null;
  const all = layoutCandidates(sizes, boxW, boxH, gap);
  const ok = all.filter((c) => c.minShort >= minShort);
  const pool = ok.length ? ok : all;
  let best = pool[0];
  for (const c of pool.slice(1)) if (c.score > best.score + TIE) best = c;
  return best;
}
