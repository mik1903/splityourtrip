import { describe, expect, test } from '@jest/globals';
import type { Expense } from '../src/types/database';
import { expenseCardSplit, splitLabel, splitEqual } from '../src/services/split';

const bill: Expense = {
  id: 'bill', trip_id: 'trip', paid_by: 'a', amount: 10001, category: 'Food',
  description: 'Meal', created_at: '2026-12-18',
  splits: splitEqual(10001, ['a','b']).map(s => ({
    id: s.memberId, member_id: s.memberId, expense_id: 'bill', amount: s.shareAmount,
  })),
};

describe('QA-19 expense card', () => {
  test('an odd paise stays with its assigned member', () => {
    expect(expenseCardSplit(bill,'a')).toEqual({split_count:2,impact_paise:5000});
    expect(expenseCardSplit(bill,'b')).toEqual({split_count:2,impact_paise:-5000});
  });
  test('one share can be personal or entirely owed by the other member', () => {
    const solo = (member_id: string) => ({...bill, splits:[{id:'s', expense_id:'bill', member_id, amount:10001}]});
    expect(expenseCardSplit(solo('a'),'a')).toEqual({split_count:1,impact_paise:0});
    expect(expenseCardSplit(solo('b'),'a')).toEqual({split_count:1,impact_paise:10001});
    expect(splitLabel(1)).toBe('1 member');
    expect(splitLabel(2)).toBe('Split among 2 members');
  });
  test('no invented half for an incomplete allocation', () => {
    expect(expenseCardSplit({...bill,splits:bill.splits!.slice(0,1)},'a')).toEqual({split_count:0,impact_paise:0});
    expect(splitLabel(0)).toBe('Split unavailable');
  });
  test('a paused bill and an unknown viewer show no personal debt', () => {
    expect(expenseCardSplit({...bill, is_paused:true},'a').impact_paise).toBe(0);
    expect(expenseCardSplit(bill).impact_paise).toBe(0);
  });
});
