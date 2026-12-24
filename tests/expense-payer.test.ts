import { expenseCardSplit } from '../src/services/split';
import { describe, expect, jest, test } from '@jest/globals';
import type { Expense, TripMember } from '../src/types/database';
import { normalizeExpensesForTrip, computeBalances } from '../src/features/trips/useTripStore';

jest.mock('../src/lib/storage', () => ({ AppStorage: { getItem: async () => null } }));
jest.mock('../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
jest.mock('../src/features/auth/useAuthStore', () => ({}));
jest.mock('../src/features/contacts/useContactsStore', () => ({}));
jest.mock('../src/services/imageUpload', () => ({}));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({}));

const members: TripMember[] = [
  {id:'a', trip_id:'t',role:'admin',display_name:'Alex',profile_id:'u1'},
  {id:'b', trip_id:'t',role:'member',display_name:'Alex',user_id:'u2'},
];
const bill: Expense = {
  id:'e',trip_id:'t',paid_by:'missing',amount:10001,description:'Meal',
  category:'Food',created_at:'2026-12-18',split_type:'equal',payerName:'Alex',
  splits:[
    {id:'1',expense_id:'e',member_id:'a',amount:5001},
    {id:'2',expense_id:'e',member_id:'b',amount:5000},
  ],
};
const normalize = (e:Expense, list=members) => normalizeExpensesForTrip([e],list)[0];
const zero = (e:Expense) => {
  const rows = computeBalances('t',members,[e]);
  expect(rows).toHaveLength(2);
  for(const row of rows) expect(row).toMatchObject({total_paid:0,total_share:0,net_balance:0});
};

describe('QA-12 unresolved allocation',()=>{
  test('preserves unknown payer without charging participants or crediting admin',()=>{
    const row=normalize(bill);
    expect(row).toMatchObject({paid_by:'missing',allocationIssue:'payer',payerName:'Unknown payer'});
    expect(normalize(row,[...members].reverse())).toEqual(row);
    expect(expenseCardSplit(row,'b').impact_paise).toBe(0);
    zero(row);
  });
  test('does not infer participants from missing shares',()=>{
    const row=normalize({...bill,paid_by:'a',splits:[]});
    expect(row).toMatchObject({allocationIssue:'participants',splits:[]});
    zero(row);
  });
  test('unmatched participant is retained and recovered when members reload',()=>{
    const row=normalize({...bill,paid_by:'a'},members.slice(0,1));
    expect(row.splits).toEqual(bill.splits);
    expect(row.allocationIssue).toBe('participants');
    expect(normalize(row).allocationIssue).toBeUndefined();
  });
  test('explicit payer metadata beats a valid uploader ID and stale display name',()=>{
    const row=normalize({...bill,paid_by:'u1',merchant_name:JSON.stringify({payer_id:'absent',payer_name:'Alex'})});
    expect(row.paid_by).toBe('absent');
    zero(row);
    const corrected=normalize({...row,merchant_name:JSON.stringify({payer_id:'u2'})});
    expect(corrected.paid_by).toBe('b');
    expect(computeBalances('t',members,[corrected]).map(x=>x.net_balance)).toEqual([-5001,5001]);
  });
  test('reloading a missing payer does not lose original IDs or duplicate confirmed debt',()=>{
    const row=normalize({...bill,paid_by:'u2'},[]);
    expect(row.paid_by).toBe('u2');
    expect(normalize(row).paid_by).toBe('b');
    const rows=computeBalances('t',members,[bill,row]);
    expect(rows.map(x=>x.net_balance)).toEqual([-5001,5001]);
  });
});
