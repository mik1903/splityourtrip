/**
 * Pure splitting algorithms for Split Your Trip.
 * All amounts are strictly integer paise (1 INR = 100 paise).
 * No React or Supabase imports.
 */

export interface MemberShare {
  memberId: string;
  shareAmount: number; // in paise
}

/**
 * Splits total paise equally among member IDs.
 * Leftover paise are distributed 1 paise at a time to early participants
 * so that the sum of shares is guaranteed to match totalPaise exactly.
 */
export function splitEqual(totalPaise: number, memberIds: string[]): MemberShare[] {
  if (memberIds.length === 0) return [];
  if (totalPaise <= 0) {
    return memberIds.map(memberId => ({ memberId, shareAmount: 0 }));
  }

  const count = memberIds.length;
  const base = Math.floor(totalPaise / count);
  let remainder = totalPaise - base * count;

  return memberIds.map(memberId => {
    const extra = remainder > 0 ? 1 : 0;
    if (remainder > 0) remainder--;
    return {
      memberId,
      shareAmount: base + extra,
    };
  });
}

// Parse input directly into paise. Never round fractional paise into a valid split.
export function inputPaise(value: string): number {
  const text = value.trim();
  if (!text) return 0;
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return NaN;
  const [whole, fraction = ''] = text.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : NaN;
}

export function equalInputs(total: number, ids: string[]): Record<string, string> {
  const inputs: Record<string, string> = {};
  for (const { memberId, shareAmount } of splitEqual(total, ids)) {
    inputs[memberId] = Math.floor(shareAmount / 100) + '.' + String(shareAmount % 100).padStart(2, '0');
  }
  return inputs;
}

// Fill only blank shares with what is left of the bill. A typed zero counts as
// entered. Returns null when there is nothing left or no blank share to fill.
export function distributeRemaining(
  inputs: Record<string, string>,
  total: number,
  ids: string[]
): Record<string, string> | null {
  const blankIds = ids.filter(id => !inputs[id]?.trim());
  const entered = ids.reduce((sum, id) => sum + inputPaise(inputs[id] ?? ''), 0);
  const remaining = total - entered;
  if (!blankIds.length || !Number.isSafeInteger(remaining) || remaining <= 0) return null;
  return { ...inputs, ...equalInputs(remaining, blankIds) };
}

// For inconsistent legacy rows, keep the original participants. Apportion
// by integer weights and award leftover paise in descending remainder order.
// Use a stable member ID tie-break so Supabase row order cannot change a debt.
export function reconcileShares(rows: MemberShare[], total: number, equal: boolean): number[] | null {
  if (!rows.length || !Number.isSafeInteger(total) || total <= 0 ||
      rows.some(r => !Number.isSafeInteger(r.shareAmount) || r.shareAmount < 0)) return null;
  const sum = rows.reduce((n, r) => n + r.shareAmount, 0);
  if (sum === total) return rows.map(r => r.shareAmount);
  if (!Number.isSafeInteger(sum) || (!equal && sum === 0)) return null;
  const divisor = equal ? rows.length : sum;
  const products = rows.map(r => total * (equal ? 1 : r.shareAmount));
  if (!products.every(Number.isSafeInteger)) return null;
  const amounts = products.map(n => Math.floor(n / divisor));
  const order = rows.map((r, index) => ({index, id: r.memberId, remainder: products[index] % divisor}))
    .sort((a,b) => b.remainder - a.remainder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const left = total - amounts.reduce((n, amount) => n + amount, 0);
  if (left < 0 || left >= rows.length) return null;
  for (let i = 0; i < left; i++) amounts[order[i].index]++;
  return amounts;
}

export function splitExact(
  exactShares: Array<{ memberId: string; shareAmount: number }>,
  expectedTotalPaise: number
): { valid: boolean; total: number; diff: number } {
  const sum = exactShares.reduce((acc, curr) => acc + curr.shareAmount, 0);
  return {
    valid: exactShares.length > 0 && Number.isSafeInteger(expectedTotalPaise) &&
      expectedTotalPaise > 0 && sum === expectedTotalPaise &&
      exactShares.every(s => !!s.memberId && Number.isSafeInteger(s.shareAmount) && s.shareAmount >= 0) &&
      new Set(exactShares.map(s => s.memberId)).size === exactShares.length,
    total: sum,
    diff: expectedTotalPaise - sum,
  };
}

/**
 * Splits total paise based on proportional shares (e.g. 2 shares for couple, 1 share for single).
 */
export function splitByShares(
  shareCounts: Array<{ memberId: string; shares: number }>,
  totalPaise: number
): MemberShare[] {
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 0) {
    throw new RangeError('Total amount must be a non-negative integer number of paise.');
  }
  if (shareCounts.length === 0) {
    if (totalPaise !== 0) throw new RangeError('A share split needs at least one participant.');
    return [];
  }
  if (shareCounts.some(item => !Number.isFinite(item.shares) || item.shares <= 0)) {
    throw new RangeError('Each participant must have a positive share count.');
  }
  const totalShares = shareCounts.reduce((acc, s) => acc + s.shares, 0);
  if (!Number.isFinite(totalShares) || totalShares <= 0) {
    throw new RangeError('Total share count must be finite and positive.');
  }

  const allocations = shareCounts.map((item, index) => {
    const exactAmount = totalPaise * (item.shares / totalShares);
    const shareAmount = Math.floor(exactAmount);
    return { memberId: item.memberId, shareAmount, fraction: exactAmount - shareAmount, index };
  });
  const allocated = allocations.reduce((sum, item) => sum + item.shareAmount, 0);
  const remainder = totalPaise - allocated;
  const remainderOrder = [...allocations].sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; i < remainder; i++) remainderOrder[i].shareAmount += 1;
  return allocations.map(({ memberId, shareAmount }) => ({ memberId, shareAmount }));
}

/**
 * Splits total paise based on percentage points (each percentage 0-100).
 */
export function splitByPercentage(
  percentages: Array<{ memberId: string; percentage: number }>,
  totalPaise: number
): MemberShare[] {
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 0) {
    throw new RangeError('Total amount must be a non-negative integer number of paise.');
  }
  if (percentages.length === 0) {
    if (totalPaise !== 0) throw new RangeError('A percentage split needs at least one participant.');
    return [];
  }
  if (percentages.some(p => !Number.isFinite(p.percentage) || p.percentage < 0 || p.percentage > 100)) {
    throw new RangeError('Each percentage must be between 0 and 100.');
  }
  const percentageTotal = percentages.reduce((sum, item) => sum + item.percentage, 0);
  if (Math.abs(percentageTotal - 100) > 1e-8) {
    throw new RangeError('Percentages must total exactly 100.');
  }

  const allocations = percentages.map((item, index) => {
    const exactAmount = totalPaise * (item.percentage / percentageTotal);
    const flooredAmount = Math.floor(exactAmount);
    return { memberId: item.memberId, shareAmount: flooredAmount, fraction: exactAmount - flooredAmount, index };
  });
  let remainder = totalPaise - allocations.reduce((sum, item) => sum + item.shareAmount, 0);
  const remainderOrder = [...allocations].sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (let i = 0; i < remainder; i++) remainderOrder[i].shareAmount += 1;
  return allocations.map(({ memberId, shareAmount }) => ({ memberId, shareAmount }));
}

// The store normalizes payer and split IDs to trip member IDs. Read both
// the label and the viewer's net from that same allocation, never chat history.
export function expenseCardSplit(
  expense: import('../types/database').Expense,
  viewerMemberId?: string
) {
  const shares = expense.splits ?? [];
  const participants = new Set(shares.map(s => s.member_id).filter(Boolean));
  const complete = participants.size === shares.length && shares.length > 0 &&
    shares.every(s => Number.isSafeInteger(s.amount) && s.amount >= 0) &&
    shares.reduce((total, s) => total + s.amount, 0) === expense.amount;
  if (expense.allocationIssue || !complete) return { split_count: 0, impact_paise: 0 };

  const paused = expense.is_paused || expense.is_disputed ||
    expense.status === 'paused' || expense.status === 'disputed';
  const paid = expense.paid_by === viewerMemberId ? expense.amount : 0;
  const ownShare = shares.find(s => s.member_id === viewerMemberId)?.amount ?? 0;
  return {
    split_count: participants.size,
    impact_paise: viewerMemberId && !paused ? paid - ownShare : 0,
  };
}

export function splitLabel(count?: number) {
  if (!count) return 'Split unavailable';
  return count === 1 ? '1 member' : `Split among ${count} members`;
}
