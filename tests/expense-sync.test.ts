import { expenseCardSplit } from '../src/services/split';
import { describe, expect, jest, test } from '@jest/globals';
import type { Expense, TripMember } from '../src/types/database';
import { normalizeExpensesForTrip, computeBalances, deletedExpenseIdsSet, reconcileCloudShares, unmatchedExpense } from '../src/features/trips/useTripStore';

jest.mock('../src/lib/storage', () => ({ AppStorage: { getItem: async () => null } }));
jest.mock('../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
jest.mock('../src/features/auth/useAuthStore', () => ({}));
jest.mock('../src/features/contacts/useContactsStore', () => ({}));
jest.mock('../src/services/imageUpload', () => ({}));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({}));

const bill: Expense = {
  id: 'bill', trip_id: 'trip', paid_by: 'member', amount: 10001, category: 'Food',
  description: 'Local expense', created_at: '2026-12-18',
};

describe('QA-18 expense reconciliation', () => {
  test('keeps a legacy bill for review without granting upload permission', () => {
    expect(unmatchedExpense(bill, true)).toEqual({ ...bill, syncState: 'unverified' });
  });

  test.each(['pending', 'allocations'] as const)('keeps the original %s write', syncState => {
    const pending = { ...bill, createToken: 'token', syncState };
    expect(unmatchedExpense(pending, true)).toEqual(pending);
  });

  test('only a complete read can remove previously confirmed records', () => {
    const confirmed: Expense = { ...bill, syncState: 'confirmed' };
    expect(unmatchedExpense(confirmed, false)).toEqual(confirmed);
    expect(unmatchedExpense(confirmed, true)).toBeUndefined();
  });

  test('tombstones always win over retries', () => {
    deletedExpenseIdsSet.add(bill.id);
    try {
      expect(unmatchedExpense({ ...bill, syncState: 'pending' }, false)).toBeUndefined();
    } finally {
      deletedExpenseIdsSet.delete(bill.id);
    }
  });
});

describe('QA-19 legacy allocation rows', () => {
  const members: TripMember[] = [
    {id:'member',trip_id:'trip',display_name:'A',role:'admin'},
    {id:'guest',trip_id:'trip',display_name:'B',role:'member'},
  ];
  const legacy: Expense = {...bill, amount:10000, split_type:'equal', splits:[{id:'unlinked',expense_id:'bill',amount:10000}]};
  test('an unlinked row uses the same equal split for card and ledger', () => {
    const [normalized] = normalizeExpensesForTrip([legacy],members);
    const summary = expenseCardSplit(normalized,'member');
    expect(summary).toEqual({split_count:2,impact_paise:5000});
    expect(computeBalances('trip',members,[legacy]).map(x=>x.net_balance)).toEqual([5000,-5000]);
  });
  test('embedded shares take precedence over anonymous rows', () => {
    const merchant_name = JSON.stringify({splits:[{member_id:'guest',amount:10000}]});
    const [normalized] = normalizeExpensesForTrip([{...legacy,merchant_name}],members);
    expect(expenseCardSplit(normalized,'member')).toEqual({split_count:1,impact_paise:10000});
  });
  test('preserves notes and paid_to metadata from merchant_name JSON', () => {
    const merchant_name = JSON.stringify({
      notes: 'Paid to Chai Point',
      paid_to: 'Chai Point',
      splits: [{ member_id: 'member', amount: 5000 }, { member_id: 'guest', amount: 5000 }],
    });
    const [normalized] = normalizeExpensesForTrip([{ ...legacy, description: 'Evening Tea', merchant_name }], members);
    expect(normalized.description).toBe('Evening Tea');
    expect(normalized.notes).toBe('Paid to Chai Point');
    expect(normalized.paid_to).toBe('Chai Point');
  });
});

describe('QA-04 cache reconciliation', () => {
  const share = (member_id: string, amount: number) => ({ id: member_id, member_id, amount, expense_id: bill.id });
  const local = {...bill, splits: [share('member', 9001), share('guest', 1000)]};
  const rows = [share('member', 5001), share('guest', 5000)];
  test('same-size stale and larger cached lists cannot override a verified edit', () => {
    expect(reconcileCloudShares(local, rows, local.splits).splits).toEqual(rows);
    const reduced = [share('member', bill.amount)];
    expect(reconcileCloudShares(local, reduced, []).splits).toEqual(reduced);
  });
  test('embedded participants beat stale cached shares when split rows are absent', () => {
    expect(reconcileCloudShares(local, [], rows)).toMatchObject({syncState:'missingSplits',splits:rows});
  });
  test('cache-only shares remain available for review but cannot create debt', () => {
    const result = reconcileCloudShares(local, [], []);
    expect(result.unverifiedSplits).toEqual(local.splits);
    expect(result.splits).toEqual([]);
    expect(reconcileCloudShares({...local,...result}, [], []).unverifiedSplits).toEqual(local.splits);
  });
  test('only the original pending creation token permits an allocation retry', () => {
    const pending = {...local, syncState:'allocations' as const, createToken:'a'};
    expect(reconcileCloudShares(pending, [], [], 'a').syncState).toBe('allocations');
    expect(reconcileCloudShares(pending, [], [], 'b').syncState).toBe('missingSplits');
  });
  test('an offline edit survives a missing parent without becoming a new upload', () => {
    const edit = {...local,syncState:'edited' as const};
    expect(unmatchedExpense(edit, true)).toEqual(edit);
  });
});
