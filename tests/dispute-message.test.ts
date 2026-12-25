import { describe, expect, test } from '@jest/globals';
import type { TripMessage } from '../src/types/database';
import {
  dedupeDisputeMessages,
  findLatestDisputeMessageIndex,
  getMessageDisputeKind,
  getMessageExpenseId,
} from '../src/services/disputeMessage';

const makeMsg = (overrides: Partial<TripMessage> & Record<string, any>): TripMessage => ({
  id: 'm1',
  trip_id: 't1',
  sender_id: 'u1',
  sender_name: 'You',
  message: '',
  created_at: '2026-12-25T01:39:00Z',
  ...overrides,
});

describe('dispute message deduplication and in-place updates', () => {
  test('distinguishes dispute, dispute_resolved, and expense messages accurately', () => {
    const exp = makeMsg({ id: 'e1', type: 'expense', expense_id: 'exp-1' });
    const dispute = makeMsg({
      id: 'd1',
      content: JSON.stringify({ type: 'dispute', expense_id: 'exp-1', expense_data: { id: 'exp-1' } }),
    });
    const resolved = makeMsg({
      id: 'r1',
      content: JSON.stringify({ type: 'dispute_resolved', expense_id: 'exp-1', resolved_by: 'Khushi' }),
    });

    expect(getMessageDisputeKind(exp)).toBeNull();
    expect(getMessageDisputeKind(dispute)).toBe('dispute');
    expect(getMessageDisputeKind(resolved)).toBe('dispute_resolved');
    expect(getMessageExpenseId(dispute)).toBe('exp-1');
    expect(getMessageExpenseId(resolved)).toBe('exp-1');
  });

  test('findLatestDisputeMessageIndex ignores expense and dispute_resolved messages', () => {
    const msgs: TripMessage[] = [
      makeMsg({ id: 'e1', type: 'expense', expense_id: 'exp-1' }),
      makeMsg({ id: 'd1', type: 'dispute', expense_id: 'exp-1', created_at: '2026-12-25T01:00:00Z' }),
      makeMsg({ id: 'r1', type: 'dispute_resolved', expense_id: 'exp-1', created_at: '2026-12-25T01:05:00Z' }),
      makeMsg({ id: 'd2', type: 'dispute', expense_id: 'exp-2', created_at: '2026-12-25T01:06:00Z' }),
    ];

    expect(findLatestDisputeMessageIndex(msgs, 't1', 'exp-1')).toBe(1);
    expect(findLatestDisputeMessageIndex(msgs, 't1', 'exp-2')).toBe(3);
    expect(findLatestDisputeMessageIndex(msgs, 't2', 'exp-1')).toBe(-1);
  });

  test('collapses legacy dispute + dispute_resolved pair into one card and preserves resolver name', () => {
    const msgs: TripMessage[] = [
      makeMsg({ id: 'e1', type: 'expense', expense_id: 'exp-1', created_at: '2026-12-24T15:37:00Z' }),
      makeMsg({
        id: 'd1',
        type: 'dispute',
        expense_id: 'exp-1',
        sender_name: 'You',
        created_at: '2026-12-25T01:39:00Z',
        expense_data: { id: 'exp-1', dispute_reason: 'Duplicate expense' } as any,
      }),
      makeMsg({
        id: 'r1',
        type: 'dispute_resolved',
        expense_id: 'exp-1',
        sender_name: 'Khushi',
        created_at: '2026-12-25T01:39:30Z',
        content: JSON.stringify({ type: 'dispute_resolved', expense_id: 'exp-1', resolved_by: 'Khushi' }),
      }),
    ];

    const { messages, resolvedByExpenseId } = dedupeDisputeMessages(msgs);
    expect(messages.map(m => m.id)).toEqual(['e1', 'd1']);
    expect(resolvedByExpenseId.get('exp-1')).toBe('Khushi');
  });

  test('keeps standalone dispute_resolved card if no dispute card exists', () => {
    const msgs: TripMessage[] = [
      makeMsg({ id: 'r1', type: 'dispute_resolved', expense_id: 'exp-9', sender_name: 'Khushi' }),
    ];
    const { messages } = dedupeDisputeMessages(msgs);
    expect(messages.map(m => m.id)).toEqual(['r1']);
  });
});
