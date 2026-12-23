/** 日付は端末のローカル日付を 'YYYY-MM-DD' の文字列で扱う。 */
export type Ymd = string;

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

export function isYmd(s: string): s is Ymd {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = parseYmd(s);
  return toYmd(d) === s;
}

export function parseYmd(s: Ymd): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function toYmd(d: Date): Ymd {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function today(): Ymd {
  return toYmd(new Date());
}

export function addDays(s: Ymd, n: number): Ymd {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return toYmd(d);
}

/** 2026年12月23日（水） */
export function formatJa(s: Ymd): string {
  const d = parseYmd(s);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`;
}

/** 2026年12月23日 */
export function formatJaShort(s: Ymd): string {
  const d = parseYmd(s);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function weekdayIndex(s: Ymd): number {
  return parseYmd(s).getDay();
}

export function inRange(s: Ymd, from: Ymd, to: Ymd): boolean {
  return s >= from && s <= to;
}

/** 月の初日と末日 */
export function monthBounds(year: number, month0: number): { first: Ymd; last: Ymd } {
  return {
    first: toYmd(new Date(year, month0, 1)),
    last: toYmd(new Date(year, month0 + 1, 0)),
  };
}
