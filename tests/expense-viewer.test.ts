import { describe, expect, jest, test } from '@jest/globals';
import type { Expense, TripMember } from '../src/types/database';
import { analyzeTripExpenses } from '../src/services/expenseAggregator';

jest.mock('../src/lib/storage', () => ({ AppStorage: { getItem: async () => null } }));
jest.mock('../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
jest.mock('../src/features/auth/useAuthStore', () => ({}));
jest.mock('../src/features/contacts/useContactsStore', () => ({}));
jest.mock('../src/services/imageUpload', () => ({}));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({}));

const trip = { id: 'trip', name: 'Sample', currency: 'INR' };
const first: TripMember = {id:'a',trip_id:trip.id,role:'admin',display_name:'A',profile_id:'admin'};
const second: TripMember = {id:'b',trip_id:trip.id,role:'member',display_name:'B',user_id:'viewer',phone_number:'9000000001'};
const expense: Expense = {
  id:'e',trip_id:trip.id,paid_by:first.id,description:'Meal',category:'Food',created_at:'2026-12-18',
  amount:10001,splits:[
    {id:'1',member_id:'a',expense_id:'e',amount:5000},
    {id:'2',member_id:'b',expense_id:'e',amount:5001},
  ],
};
const item = (members:TripMember[], uid?:string, phone?:string, bill=expense) =>
  analyzeTripExpenses(trip,members,[bill],uid,phone)[0];

describe('QA-03 expense viewer attribution', () => {
  test('an unmatched viewer cannot inherit the first payer or their share', () => {
    const row = item([first], 'viewer');
    expect(row).toMatchObject({amount:10001,isMyExpense:false,mySharePaise:null});
    expect(row.involvedMemberKeys).not.toContain('__current_user__');
    expect(row.involvedMemberNames).not.toContain('you');
  });
  test('no session or empty membership list leaves metrics unknown', () => {
    expect(item([first])).toMatchObject({mySharePaise:null,isMyExpense:false});
    expect(item([], 'viewer')).toMatchObject({mySharePaise:null,isMyExpense:false});
  });
  test('loading the member later restores their exact share regardless of order', () => {
    for (const list of [[first,second],[second,first]]) {
      const row = item(list,'viewer');
      expect(row).toMatchObject({isMyExpense:false,mySharePaise:5001});
      expect(row.involvedMemberKeys).toContain('__current_user__');
    }
  });
  test('normalized phone and profile matches work', () => {
    expect(item([first,second],undefined,'+91 90000 00001').mySharePaise).toBe(5001);
    expect(item([second,first],'admin')).toMatchObject({isMyExpense:true,mySharePaise:5000});
  });
  test('confirmed nonparticipation is zero, not unknown', () => {
    expect(item([first,second],'viewer',undefined,{...expense,splits:[
      {id:'1',member_id:'a',expense_id:'e',amount:10001},
    ]}).mySharePaise).toBe(0);
  });
});

import { AppStorage } from '../src/lib/storage';
import { useTripStore } from '../src/features/trips/useTripStore';
import { readExpenseSnapshot } from '../src/services/expenseAggregator';

describe('QA-13 shared reports', () => {
  async function read(raw: string | null) {
    const previous = useTripStore.getState();
    const spy = jest.spyOn(AppStorage, 'getItem').mockResolvedValue(raw);
    try {
      useTripStore.setState({ members: [first, second], expenses: [expense] });
      const snapshot = await readExpenseSnapshot([trip, trip]);
      expect(spy).toHaveBeenCalledTimes(1);
      return snapshot;
    } finally {
      spy.mockRestore();
      useTripStore.setState(previous);
    }
  }
  test('a confirmed empty cache cannot resurrect an old in-memory expense', async () => {
    const snapshot = await read(JSON.stringify({members:[first,second],expenses:[]}));
    expect(snapshot.complete).toBe(true);
    expect(snapshot.data.trip.expenses).toEqual([]);
  });
  test('a newer saved bill replaces the stale in-memory amount', async () => {
    const snapshot = await read(JSON.stringify({members:[first,second],expenses:[{...expense,amount:10002}]}));
    expect(snapshot.data.trip.expenses.map(e=>e.amount)).toEqual([10002]);
  });
  test.each([null, '{', '{}'])('incomplete storage %p keeps a marked fallback', async raw => {
    const snapshot = await read(raw);
    expect(snapshot.complete).toBe(false);
    expect(snapshot.data.trip.expenses.map(e=>e.amount)).toEqual([10001]);
  });
});
