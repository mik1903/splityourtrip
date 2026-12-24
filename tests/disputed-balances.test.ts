import { describe, expect, jest, test } from '@jest/globals';
import type { Expense, TripMember } from '../src/types/database';
import { computeBalances, normalizeExpensesForTrip } from '../src/features/trips/useTripStore';

jest.mock('../src/lib/storage', () => ({ AppStorage: { getItem: async () => null } }));
jest.mock('../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
jest.mock('../src/features/auth/useAuthStore', () => ({}));
jest.mock('../src/features/contacts/useContactsStore', () => ({}));
jest.mock('../src/services/imageUpload', () => ({}));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({}));

const members: TripMember[] = [
  { id: 'a', trip_id: 'trip', display_name: 'A', role: 'admin' },
  { id: 'b', trip_id: 'trip', display_name: 'B', role: 'member' },
];
const bill: Expense = {
  id: 'bill', trip_id: 'trip', amount: 10000, paid_by: 'a', description: 'Test',
  category: 'Food', created_at: '2026-12-18',
  splits: members.map(m => ({ id: m.id, member_id: m.id, expense_id: 'bill', amount: 5000 })),
};

describe('QA-16 disputed balances', () => {
  test('one member with a single paused expense owes nothing', () => {
    const solo = { ...bill, is_paused: true, splits: [{ ...bill.splits![0], amount: bill.amount }] };
    expect(computeBalances('trip', [members[0]], [solo])[0]).toMatchObject({
      total_paid: 0, total_share: 0, net_balance: 0,
    });
  });

  test('every frozen bill contributes zero on both sides', () => {
    const frozen: Expense[] = [
      { ...bill, is_disputed: true }, { ...bill, id: 'second', status: 'paused' },
      { ...bill, id: 'third', status: 'disputed' },
    ];
    for (const row of computeBalances('trip', members, frozen)) {
      expect(row).toMatchObject({ total_paid: 0, total_share: 0, net_balance: 0 });
    }
  });

  test('only active shares count and resolution restores the debt once', () => {
    const other = { ...bill, id: 'other', paid_by: 'b', splits: bill.splits!.map(s => ({ ...s, expense_id: 'other' })) };
    const nets = (expenses: Expense[]) => computeBalances('trip', members, expenses).map(b => b.net_balance);
    expect(nets([bill, { ...other, is_disputed: true }])).toEqual([5000, -5000]);
    expect(nets([bill, other])).toEqual([0, 0]);
  });
});

describe('QA-17 cloud dispute recovery', () => {
  const metadata = {
    is_paused: true, is_disputed: true, status: 'paused', dispute_reason: 'Wrong share',
    disputed_by: 'b', disputed_by_name: 'B', disputed_at: '2026-12-18T00:00:00Z',
    disputed_amount_paise: 7500, disputed_date: '2026-12-18',
  };
  const raw = { ...bill, merchant_name: JSON.stringify(metadata) };

  test('recovers all JSON-only fields and excludes raw cloud shares', () => {
    expect(normalizeExpensesForTrip([raw], members)[0]).toMatchObject(metadata);
    expect(normalizeExpensesForTrip([raw], [])[0]).toMatchObject(metadata);
    expect(computeBalances('trip', members, [raw]).map(b => b.total_share)).toEqual([0, 0]);
  });

  test('explicit resolution clears stale JSON dispute details', () => {
    const resolved = { ...raw, is_paused: false, is_disputed: false, status: 'active' };
    expect(normalizeExpensesForTrip([resolved], members)[0]).toMatchObject({
      is_paused: false, is_disputed: false, dispute_reason: null, disputed_by: null,
      disputed_by_name: null, disputed_at: null, disputed_amount_paise: null, disputed_date: null,
    });
  });

  test.each(['Merchant', '{bad json', '{"is_paused":"false"}'])(
    'ignores invalid dispute data in %s', merchant_name => {
      expect(normalizeExpensesForTrip([{ ...bill, merchant_name }], members)[0].is_paused).toBe(false);
    },
  );
});
