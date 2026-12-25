import { describe, expect, jest, test } from '@jest/globals';

jest.mock('../src/lib/storage', () => ({ AppStorage: { getItem: async () => null } }));
jest.mock('../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
jest.mock('../src/features/auth/useAuthStore', () => ({}));
jest.mock('../src/features/contacts/useContactsStore', () => ({}));
jest.mock('../src/services/imageUpload', () => ({}));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({}));

import { computeDirectorySummary } from '../src/services/expenseAggregator';
import type { ExpenseSnapshot } from '../src/services/expenseAggregator';

describe('Expense directory balance summary', () => {
  test('combines friendsSummary with group and trip balances without double-counting friend_split', () => {
    const trips = [
      { id: 'g1', name: 'Goa Group', trip_type: 'group' as const },
      { id: 't1', name: 'Manali Trip', trip_type: 'trip' as const },
      { id: 'f1', name: 'Split with Asha', trip_type: 'friend_split' as const },
      { id: 'p1', name: 'Personal expenses', trip_type: 'personal' as const },
    ];

    const snapshot: ExpenseSnapshot = {
      // Viewer paid ₹1,000 split equally with Bob => viewer is owed ₹500 (+50000 paise)
      g1: {
        members: [
          { id: 'm1', trip_id: 'g1', user_id: 'viewer', display_name: 'You', role: 'admin', status: 'accepted', is_guest: false },
          { id: 'm2', trip_id: 'g1', user_id: 'bob', display_name: 'Bob', role: 'member', status: 'accepted', is_guest: false },
        ],
        expenses: [
          {
            id: 'e1',
            trip_id: 'g1',
            paid_by: 'm1',
            amount: 100000,
            category: 'Food',
            description: 'Dinner',
            created_at: '2026-12-25',
            split_type: 'equal',
            splits: [
              { id: 's1', expense_id: 'e1', member_id: 'm1', amount: 50000, share_amount: 50000 },
              { id: 's2', expense_id: 'e1', member_id: 'm2', amount: 50000, share_amount: 50000 },
            ],
          },
        ],
      },
      // Bob paid ₹400 split equally with Viewer => viewer owes ₹200 (-20000 paise)
      t1: {
        members: [
          { id: 'tm1', trip_id: 't1', user_id: 'viewer', display_name: 'You', role: 'member', status: 'accepted', is_guest: false },
          { id: 'tm2', trip_id: 't1', user_id: 'bob', display_name: 'Bob', role: 'admin', status: 'accepted', is_guest: false },
        ],
        expenses: [
          {
            id: 'e2',
            trip_id: 't1',
            paid_by: 'tm2',
            amount: 40000,
            category: 'Tickets',
            description: 'Bus',
            created_at: '2026-12-25',
            split_type: 'equal',
            splits: [
              { id: 's3', expense_id: 'e2', member_id: 'tm1', amount: 20000, share_amount: 20000 },
              { id: 's4', expense_id: 'e2', member_id: 'tm2', amount: 20000, share_amount: 20000 },
            ],
          },
        ],
      },
      // Already represented in friendsSummary; must not be double-counted
      f1: {
        members: [
          { id: 'fm1', trip_id: 'f1', user_id: 'viewer', display_name: 'You', role: 'admin', status: 'accepted', is_guest: false },
          { id: 'fm2', trip_id: 'f1', user_id: 'asha', display_name: 'Asha', role: 'member', status: 'accepted', is_guest: false },
        ],
        expenses: [
          {
            id: 'e3',
            trip_id: 'f1',
            paid_by: 'fm1',
            amount: 60000,
            category: 'General',
            description: 'Coffee',
            created_at: '2026-12-25',
            split_type: 'equal',
            splits: [
              { id: 's5', expense_id: 'e3', member_id: 'fm1', amount: 30000, share_amount: 30000 },
              { id: 's6', expense_id: 'e3', member_id: 'fm2', amount: 30000, share_amount: 30000 },
            ],
          },
        ],
      },
    };

    const summary = computeDirectorySummary(
      trips,
      snapshot,
      { totalOwedToYouPaise: 30000, totalYouOwePaise: 10000 },
      'viewer'
    );

    expect(summary.byTripNetPaise).toEqual({ g1: 50000, t1: -20000 });
    expect(summary.toGetPaise).toBe(80000); // 30000 (friends) + 50000 (group)
    expect(summary.toGivePaise).toBe(30000); // 10000 (friends) + 20000 (trip)
    expect(summary.netPaise).toBe(50000); // +50000 net
  });

  test('ignores trips when viewer identity is unknown and handles zero balances cleanly', () => {
    const trips = [{ id: 'g1', name: 'Goa', trip_type: 'group' as const }];
    const snapshot: ExpenseSnapshot = {
      g1: {
        members: [
          { id: 'm1', trip_id: 'g1', user_id: 'other', display_name: 'Other', role: 'admin', status: 'accepted', is_guest: false },
        ],
        expenses: [
          { id: 'e1', trip_id: 'g1', paid_by: 'm1', amount: 10000, category: 'Food', description: 'Snack', created_at: '2026-12-25', splits: [] },
        ],
      },
    };

    const summary = computeDirectorySummary(trips, snapshot, null, 'viewer');
    expect(summary).toEqual({
      byTripNetPaise: {},
      toGetPaise: 0,
      toGivePaise: 0,
      netPaise: 0,
    });
  });
});
