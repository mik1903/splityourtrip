import { describe, expect, test } from '@jest/globals';
import { paidRequestId, paymentAmount, paymentClaimFields, paymentParties, pendingClaimForReceiver, requestPaymentProgress, reserveClaimResponse } from '../src/services/paymentClaim';
import type { Expense, TripMember, TripMessage } from '../src/types/database';

const members: TripMember[] = ['Alex', 'Pat', 'Pat'].map((display_name, i) => ({
  trip_id: 'trip', id: 'm' + i, profile_id: 'p' + i, display_name, status: 'accepted', role: i === 2 ? 'admin' : 'member',
  phone_number: i ? '0000000001' : '0000000002',
}));
const data = { ...paymentClaimFields(members[0], members[1], 10001, 'claim1'), receiverName: 'Pat', receiverPhone: '0000000001' };
const card = (override: Record<string, unknown> = {}): TripMessage => ({
  id: 'message', trip_id: 'trip', sender_id: 'p0', created_at: '2026-12-27',
  content: JSON.stringify({ ...data, ...override }),
});

describe('claim routing and receiver identity', () => {
  test('uses the Requests message type and the intended ledger and participant IDs', () => {
    expect(data).toMatchObject({
      type: 'payment_claim', tripId: 'trip', payerId: 'p0', payerMemberId: 'm0',
      receiverId: 'p1', receiverMemberId: 'm1', amountPaise: 10001, status: 'pending',
    });
    expect(paymentParties(members, 'trip', 'p0', 'm1')).toEqual({ payer: members[0], receiver: members[1] });
  });

  test('a matching name, phone or admin role does not permit decisions', () => {
    expect(pendingClaimForReceiver(card(), 'trip', members, 'p1')?.amountPaise).toBe(10001);
    for (const viewer of ['p0', 'p2', 'outsider']) {
      expect(pendingClaimForReceiver(card(), 'trip', members, viewer)).toBeUndefined();
    }
    expect(pendingClaimForReceiver(card({ type: 'payment_settlement' }), 'trip', members, 'p1')).toBeDefined();
  });

  test.each([
    { tripId: 'personal' }, { payerId: 'p2' }, { payerMemberId: 'm2' }, { receiverMemberId: 'm2' },
    { receiverId: 'p2' }, { receiverId: undefined, receiverMemberId: undefined },
    { status: 'accepted' }, { status: 'rejected' }, { expense_id: 'already-linked' },
    { amountPaise: 0 }, { amountPaise: 100.5 }, { amountPaise: '100' },
  ])('rejects a conflicting or invalid claim %j', override => {
    expect(pendingClaimForReceiver(card(override), 'trip', members, 'p1')).toBeUndefined();
  });

  test('a forwarded copy cannot change a different ledger', () => {
    expect(pendingClaimForReceiver({ ...card(), trip_id: 'personal' }, 'personal', members, 'p1')).toBeUndefined();
    expect(pendingClaimForReceiver({ ...card(), sender_id: 'p2' }, 'trip', members, 'p1')).toBeUndefined();
    expect(pendingClaimForReceiver(card(), 'trip', [...members, members[1]], 'p1')).toBeUndefined();
  });

  test('does not guess the first person in the trip, including stale selections', () => {
    expect(paymentParties(members, 'trip', 'p0', 'missing')).toBeUndefined();
    expect(paymentParties(members, 'trip', 'p0', 'm0')).toBeUndefined();
    expect(paymentParties(members, 'trip', 'p0', undefined, true)).toBeUndefined();
    expect(paymentParties(members.slice(1), 'trip', 'p0', 'm1')).toBeUndefined();
    expect(paymentParties(members.slice(0, 2), 'trip', 'p0', undefined, true)?.receiver).toEqual(members[1]);
  });

  test('double taps and stale confirmations cannot post the same decision twice', () => {
    const current = { members, messages: [card()] };
    const reserve = () => reserveClaimResponse(card(), current, 'trip', 'p1');
    const decision = reserve();
    expect(decision).toBeDefined();
    expect(reserve()).toBeUndefined();
    decision?.release();
    for (const changed of [{ status: 'accepted' }, { amountPaise: 30000 }, { claimId: 'claim2' }]) {
      current.messages = [card(changed)];
      expect(reserve()).toBeUndefined();
    }
  });

  test('preserves paise and rejects malformed or fractional-paise text', () => {
    expect(paymentAmount('100.01')).toBe(10001);
    expect(paymentAmount('0.01')).toBe(1);
    for (const input of ['100.019', '100xyz', '-20', '1e3', '0', 'Infinity']) {
      expect(paymentAmount(input)).toBeUndefined();
    }
  });
});

describe('payments made against a request', () => {
  // p1 asked p0 for 30000 paise.
  const request: TripMessage = {
    id: 'request', trip_id: 'trip', sender_id: 'p1', created_at: '2026-12-27',
    content: JSON.stringify({ type: 'payment_request', amountPaise: 30000, requesterId: 'p1', targetId: 'p0' }),
  };
  const paid = (expenseId: string, override: Record<string, unknown> = {}): TripMessage =>
    ({ ...card({ requestId: 'request', status: 'accepted', expenseId, ...override }), id: 'card-' + expenseId });
  const row = (id: string, amount: number, override: Partial<Expense> = {}): Expense => ({
    id, trip_id: 'trip', category: 'settlement', paid_by: 'm0', amount, description: '', created_at: '',
    splits: [{ id: 's' + id, expense_id: id, member_id: 'm1', amount }], ...override,
  });
  const total = (cards: TripMessage[], rows: Expense[]) => requestPaymentProgress(request, cards, members, rows).paid;

  test('reopening a request offers only the part that is neither paid nor awaiting acceptance', () => {
    const waiting = card({ requestId: request.id, amountPaise: 30000 });
    const progress = (payment: TripMessage) => requestPaymentProgress(request, [payment], members, []);
    expect(progress(waiting)).toEqual({ paid: 0, pending: 30000, remaining: 0 });
    expect(progress(card({ requestId: request.id, amountPaise: 10000 })).remaining).toBe(20000);
    expect(progress(card({ requestId: request.id, status: 'rejected' })).remaining).toBe(30000);
    expect(progress(card({ requestId: request.id, receiverId: 'p2' })).remaining).toBe(30000);
  });

  test('links only a payment from the person asked to the person asking', () => {
    expect(paidRequestId(request, members[0], members[1])).toBe('request');
    expect(paidRequestId(request, members[0], members[2])).toBeUndefined();
    expect(paidRequestId(request, members[2], members[1])).toBeUndefined();
    expect(paidRequestId(card(), members[0], members[1])).toBeUndefined();
    expect(paidRequestId(undefined, members[0], members[1])).toBeUndefined();
  });

  test('adds part payments and counts each settlement once', () => {
    const rows = [row('e1', 10000), row('e2', 20000)];
    expect(total([paid('e1')], rows)).toBe(10000);
    expect(total([paid('e1'), { ...paid('e1'), id: 'copy' }], rows)).toBe(10000);
    expect(total([paid('e1'), paid('e2', { type: 'payment_settlement' })], rows)).toBe(30000);
  });

  test('ignores pending, unlinked, deleted, disputed and unrelated payments', () => {
    const rows = [row('e1', 30000)];
    expect(total([paid('e1', { status: 'pending' })], rows)).toBe(0);
    expect(total([paid('e1', { requestId: undefined })], rows)).toBe(0);
    expect(total([paid('e1')], [])).toBe(0);
    expect(total([paid('e1')], [row('e1', 30000, { is_disputed: true })])).toBe(0);
    expect(total([{ ...paid('e1'), sender_id: 'p2' }], rows)).toBe(0);
    expect(total([paid('e1')], [row('e1', 30000, { paid_by: 'm2' })])).toBe(0);
  });
});
