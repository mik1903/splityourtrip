import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { Expense, Trip, TripMember } from '../src/types/database';
import { computeBalances, useTripStore } from '../src/features/trips/useTripStore';
import { generateReadableTripSummary } from '../src/services/googleDriveBackupService';
import { formatCurrencyAmount } from '../src/services/currency';
import { calculateSettlement } from '../src/services/settle';
import { isSpending, spendingTotal } from '../src/services/spending';

const mockStorage = new Map<string, string>();
jest.mock('react-native', () => ({ Platform: { OS: 'ios' }, Linking: {}, Share: {}, Alert: {} }));
jest.mock('expo-location', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('expo-document-picker', () => ({}));
jest.mock('../src/lib/storage', () => ({ AppStorage: {
  getItem: async (key: string) => mockStorage.get(key) ?? null,
  setItem: async (key: string, value: string) => { mockStorage.set(key, value); },
  removeItem: async (key: string) => { mockStorage.delete(key); },
} }));
jest.mock('../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
jest.mock('../src/features/auth/useAuthStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'asha' } }) } }));
jest.mock('../src/features/contacts/useContactsStore', () => ({ useContactsStore: { getState: () => ({}) } }));
jest.mock('../src/services/imageUpload', () => ({ persistLocalAttachment: async () => null }));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({}));

const trip = { id: 'trip', name: 'Goa', status: 'active', trip_type: 'trip', currency: 'INR',
  created_by: 'asha', created_at: '2026-12-20', budget_per_person_paise: 40000 } as Trip;
const members: TripMember[] = [
  { id: 'a', trip_id: 'trip', profile_id: 'asha', display_name: 'Asha', role: 'admin' },
  { id: 'r', trip_id: 'trip', profile_id: 'ravi', display_name: 'Ravi', role: 'member' },
];
const store = useTripStore.getState;

async function repay(amountPaise: number) {
  expect(await store().addExpense({
    expenseId: 'repayment', tripId: 'trip', amountPaise, description: '💵 Cash Settlement: Ravi paid Asha',
    category: 'settlement', paidByMemberId: 'r', paymentMode: 'cash', splitType: 'exact',
    participantMemberIds: ['a'], customSplits: [{ memberId: 'a', shareAmount: amountPaise }], userId: 'asha',
  })).toBe(true);
}

beforeEach(async () => {
  mockStorage.clear();
  useTripStore.setState({ trips: [trip], activeTrip: trip, members, expenses: [], balances: [], messages: [],
    sendMessage: async () => null as never });
  expect(await store().addExpense({
    expenseId: 'dinner', tripId: 'trip', amountPaise: 60000, description: 'Dinner', category: 'Food',
    paidByMemberId: 'a', paymentMode: 'cash', splitType: 'equal', participantMemberIds: ['a', 'r'], userId: 'asha',
  })).toBe(true);
});

const row = (id: string) => store().balances.find(b => b.member_id === id)!;
const debts = () => calculateSettlement(Object.fromEntries(store().balances.map(b => [b.member_id, b.net_balance])));

describe('QA-12 repayments and trip spending', () => {
  test('a full repayment clears the debt and leaves ₹600 spent', async () => {
    expect(debts()).toEqual([{ from: 'r', to: 'a', amount: 30000 }]);
    await repay(30000);
    expect(spendingTotal(store().expenses)).toBe(60000);
    expect(store().checkBudgetExceeded('trip')).toMatchObject({ spentPaise: 60000, remainingPaise: 20000 });
    expect(debts()).toEqual([]);
  });

  test('paid and share describe purchases while the repayment is reported separately', async () => {
    await repay(30000);
    expect(row('a')).toMatchObject({
      total_paid: 60000, total_share: 30000, total_repaid: 0, total_received: 30000, net_balance: 0,
    });
    expect(row('r')).toMatchObject({
      total_paid: 0, total_share: 30000, total_repaid: 30000, total_received: 0, net_balance: 0,
    });
  });

  test('a partial repayment reduces only the debt', async () => {
    await repay(10001);
    expect(spendingTotal(store().expenses)).toBe(60000);
    expect(debts()).toEqual([{ from: 'r', to: 'a', amount: 19999 }]);
  });

  test('the repayment stays in history and in the exported report', async () => {
    await repay(30000);
    expect(store().expenses.map(e => e.id).sort()).toEqual(['dinner', 'repayment']);
    const html = generateReadableTripSummary({ trip, members, expenses: store().expenses, messages: [] });
    expect(html).toContain(`<div class="stat-val">${formatCurrencyAmount(60000, 'INR')}</div>`);
    expect(html).toContain('Cash Settlement: Ravi paid Asha');
  });

  test('a frozen repayment affects neither side', async () => {
    await repay(30000);
    const frozen = store().expenses.map(e => e.id === 'repayment' ? { ...e, is_paused: true } : e);
    expect(computeBalances('trip', members, frozen).map(b => [b.total_repaid, b.total_received, b.net_balance]))
      .toEqual([[0, 0, 30000], [0, 0, -30000]]);
  });

  test('only the settlement category is excluded, not a similar description', () => {
    const cab = { category: 'General', amount: 700, description: 'Settlement office cab' } as Expense;
    expect(isSpending(cab)).toBe(true);
    expect(spendingTotal([cab, { category: null, amount: 1 }, { category: 'settlement', amount: 9 }])).toBe(701);
  });
});
