import type { Ymd } from './dates';
import type { DiaryEntryJson, PhotoMeta } from './types';
import { MAX_PHOTOS } from './photoLayout';

/**
 * 1日に2枚目〜4枚目の写真を、中継（gas/Code.gs）を変えずにドライブへ置くための決まり。
 *
 * 中継は「YYYY-MM-DD.json と YYYY-MM-DD.jpg を1組」でしか保存できず、日付は 4桁-2桁-2桁 の形しか受け付けない。
 * そこで、ママからのコメント（0000-00-00）と同じく、暦にない日付を写真の置き場にする:
 *   1枚目の置き場（slot 1） … その日の YYYY-MM-DD.jpg（今までと同じ。古い記録・カレンダーの小さな写真もこれ）
 *   slot k（2〜4）         … 月に 20×(k-1) を足した日付。2026-03-15 なら slot 2 は 2026-23-15、slot 3 は 2026-43-15、slot 4 は 2026-63-15
 * 月は 01〜12 なので、slot 2 は 21〜32、slot 3 は 41〜52、slot 4 は 61〜72 になり、本当の日付・ほかの置き場と重ならない。
 * 置き場の JSON は小さな印（EXTRA_KIND）だけで、文章はない。
 *
 * その日の JSON（YYYY-MM-DD.json）には、今までの photoMeta（1枚目）に加えて、2枚以上の日だけ photos（並び順どおり。
 * それぞれ slot を持つ）を入れる。1枚の日の JSON は今までと同じ形。並べ替えは photos の順番を変えるだけで、
 * 写真を送り直さない（1枚目が変わる時だけ、新しい1枚目を slot 1 に送り直す。古い記録・小さな写真と合わせるため）。
 */
export const EXTRA_KIND = 'photo-diary-extra-photo';
export const SLOTS = [1, 2, 3, 4] as const;

/** slot（2〜4）の置き場の日付 */
export function slotDate(date: Ymd, slot: number): Ymd {
  if (slot === 1) return date;
  if (!Number.isInteger(slot) || slot < 2 || slot > MAX_PHOTOS) throw new Error(`写真の置き場が正しくありません: ${slot}`);
  const m = Number(date.slice(5, 7)) + 20 * (slot - 1);
  return `${date.slice(0, 4)}-${String(m).padStart(2, '0')}-${date.slice(8, 10)}`;
}

/** 置き場の日付なら、もとの日付と slot。ふつうの日付・ほかのものは null */
export function parseSlotDate(d: string): { date: Ymd; slot: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return null;
  const mon = Number(m[2]);
  if (mon <= 20) return null;
  const slot = Math.floor(mon / 20) + 1;
  const base = mon % 20;
  if (slot < 2 || slot > MAX_PHOTOS || base < 1 || base > 12) return null;
  return { date: `${m[1]}-${String(base).padStart(2, '0')}-${m[3]}`, slot };
}

/** その日の写真の情報（並び順）。前の版の JSON（photos がない）は photoMeta の1枚 */
export function photoMetas(entry: Pick<DiaryEntryJson, 'photoMeta' | 'photos'> | null | undefined): PhotoMeta[] {
  if (!entry) return [];
  const list = Array.isArray(entry.photos) && entry.photos.length ? entry.photos : entry.photoMeta ? [entry.photoMeta] : [];
  const seen = new Set<number>();
  const out: PhotoMeta[] = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const slot = Number.isInteger(p.slot) && p.slot! >= 1 && p.slot! <= MAX_PHOTOS ? p.slot! : 1;
    if (seen.has(slot)) continue;
    seen.add(slot);
    out.push({ ...p, slot });
    if (out.length >= MAX_PHOTOS) break;
  }
  return out;
}

export interface SlotPlan {
  /** 新しい並び順の、それぞれの写真の置き場 */
  slots: number[];
  /** 写真を送る（新しい写真か、置き場が変わる写真）: 並び順の番号 */
  upload: number[];
  /** 使わなくなった置き場（slot 1 は、写真が0枚になった時だけ） */
  remove: number[];
}

/**
 * 置き場を決める。items[i] は、並び順 i の写真が今いる置き場（新しい写真は undefined）。
 * old は、今ドライブで使っている置き場。1枚目は必ず slot 1。ほかはなるべく今の置き場のまま、新しい写真は空いた置き場へ。
 */
export function planSlots(items: (number | undefined)[], old: number[]): SlotPlan {
  if (items.length > MAX_PHOTOS) throw new Error(`写真は${MAX_PHOTOS}枚までです`);
  const slots: number[] = new Array(items.length);
  const taken = new Set<number>();
  if (items.length) { slots[0] = 1; taken.add(1); }
  for (let i = 1; i < items.length; i++) {
    const s = items[i];
    if (s !== undefined && s !== 1 && !taken.has(s)) { slots[i] = s; taken.add(s); }
  }
  for (let i = 1; i < items.length; i++) {
    if (slots[i] !== undefined) continue;
    // 新しい写真・前に slot 1 にいた写真: 空いた置き場（使っていて空いた置き場を先に。上書きになるので、消す手間が減る）
    const free = SLOTS.filter((s) => !taken.has(s));
    const s = free.find((f) => old.includes(f)) ?? free[0];
    slots[i] = s;
    taken.add(s);
  }
  const upload = items.map((s, i) => (s === slots[i] ? -1 : i)).filter((i) => i >= 0);
  const remove = [...new Set(old)].filter((s) => !taken.has(s)).sort();
  return { slots, upload, remove };
}
