type SpendRow = { category?: string | null; amount: number };

// A settlement row moves money between members to clear a debt. It belongs in
// balances and history, but the purchase it repays was already counted.
export function isSpending(row: Pick<SpendRow, 'category'>): boolean {
  return row.category !== 'settlement';
}

export function spendingTotal(rows: readonly SpendRow[]): number {
  return rows.reduce((sum, row) => sum + (isSpending(row) ? Number(row.amount) || 0 : 0), 0);
}
