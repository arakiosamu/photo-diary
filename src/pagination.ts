export type Binding = 'saddle' | 'perfect';

export const BINDING_LABEL: Record<Binding, string> = {
  saddle: '中綴じ',
  perfect: '無線綴じ',
};

export interface PagePlan {
  binding: Binding;
  covers: boolean;
  diaryPages: number;
  blankPages: number;
  /** 表紙・裏表紙を除いた本文のページ数 */
  bodyPages: number;
  totalPages: number;
}

export class PageCountError extends Error {}

/**
 * ページ数の条件（製本直送.com）:
 * - 中綴じ: 4〜48ページ、4の倍数
 * - 無線綴じ: 本文20〜500ページ（表紙・裏表紙は含まない）、2の倍数
 * covers=true は「表紙自動コース」: PDF の1ページ目が表紙、最終ページが裏表紙。
 * 本文（日記ページ＋白紙）が条件を満たすよう、裏表紙の前に白紙を足す。
 * 中綴じで covers=false は「表紙不要コース」で、全ページが本文。
 */
export function planPages(diaryPages: number, binding: Binding, covers: boolean): PagePlan {
  if (binding === 'perfect' && !covers) {
    throw new PageCountError('無線綴じには表紙が必要です（表紙自動コース）。');
  }
  const rule = binding === 'saddle' ? { min: 4, max: 48, step: 4 } : { min: 20, max: 500, step: 2 };
  if (diaryPages < 1) throw new PageCountError('期間内に日記がありません。');
  let body = Math.max(rule.min, Math.ceil(diaryPages / rule.step) * rule.step);
  if (body > rule.max) {
    throw new PageCountError(
      `${BINDING_LABEL[binding]}の本文は${rule.max}ページまでです（日記が${diaryPages}日分あります）。期間を短くしてください。`,
    );
  }
  return {
    binding,
    covers,
    diaryPages,
    blankPages: body - diaryPages,
    bodyPages: body,
    totalPages: body + (covers ? 2 : 0),
  };
}

/** ページ数の条件を満たしているか（テスト用）。 */
export function satisfiesRule(plan: PagePlan): boolean {
  const b = plan.bodyPages;
  if (plan.binding === 'saddle') return b >= 4 && b <= 48 && b % 4 === 0;
  return plan.covers && b >= 20 && b <= 500 && b % 2 === 0;
}
