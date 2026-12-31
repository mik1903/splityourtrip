import type { Trip } from '../types/database';

type BudgetFields = Pick<Trip, 'budget_per_person_paise' | 'budget_pending'>;

/** Whole paise, or null when there is no usable budget. */
export function cleanBudget(paise?: number | null): number | null {
  const value = Math.round(paise ?? 0);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Servers without the budget migration omit the column from the row. */
export const hasBudgetColumn = (row: object) => 'budget_per_person_paise' in row;

/**
 * The server value wins, including an explicit clear. The device value is kept only
 * while the server has not confirmed it or cannot store it yet.
 */
export function resolveBudget(remote: object, local?: Trip | null): BudgetFields {
  const own = local?.budget_per_person_paise ?? null;
  if (local?.budget_pending) return { budget_per_person_paise: own, budget_pending: true };
  if (!hasBudgetColumn(remote)) return { budget_per_person_paise: own, budget_pending: own !== null };
  return { budget_per_person_paise: (remote as Trip).budget_per_person_paise ?? null, budget_pending: false };
}
