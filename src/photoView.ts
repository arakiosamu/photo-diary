import { h } from './dom';
import { DIARY, photoRects } from './layout';

/**
 * 写真（1〜4枚）を、PDF と同じ並べ方で画面に並べる。1枚の時は今までどおり img 1つ（枠に収める）。
 * 2枚以上は、写真枠（118×118mm）と同じ正方形の中に、PDF と同じ位置（%）で置く。
 */
export function photoLayoutView(photos: { url: string; width: number; height: number }[], alt: (i: number) => string): HTMLElement | null {
  if (!photos.length) return null;
  if (photos.length === 1) return h('img', { src: photos[0].url, alt: alt(0) });
  const W = DIARY.photo.w;
  const H = DIARY.photo.h;
  const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
  const rects = photoRects(photos);
  return h(
    'div',
    { class: 'photo-grid', 'data-count': String(photos.length) },
    ...photos.map((p, i) => {
      const r = rects[i];
      return h('img', { src: p.url, alt: alt(i), style: `left:${pct(r.x, W)};top:${pct(r.y, H)};width:${pct(r.width, W)};height:${pct(r.height, H)}` });
    }),
  );
}
