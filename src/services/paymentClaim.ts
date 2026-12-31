import type { Expense, TripMember, TripMessage } from '../types/database';
import { confirmedViewer } from './tripIdentity';
import { inputPaise } from './split';
import { linkedSettlement, messageData } from './settlementLink';

export function paymentAmount(text: string): number | undefined {
  const amount = inputPaise(text);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : undefined;
}

function identifies(member: TripMember, id: unknown) {
  return typeof id === 'string' && !!id &&
    (member.id === id || member.profile_id === id || member.user_id === id);
}

// A two-person friend ledger can resolve its one peer. Groups require a selection.
export function paymentParties(
  members: TripMember[], tripId: string, userId: string, targetId: string | undefined, friend = false
) {
  const roster = members.filter(m => m.trip_id === tripId);
  const payer = confirmedViewer(roster, userId);
  if (!payer) return;
  const peers = roster.filter(m => m.id !== payer.id && m.status !== 'declined' && !identifies(m, userId));
  const matched = targetId ? peers.filter(m => identifies(m, targetId)) : friend ? peers : [];
  if (matched.length !== 1) return;
  return { payer, receiver: matched[0] };
}

export function paymentClaimFields(
  payer: TripMember, receiver: TripMember, amountPaise: number, claimId: string
) {
  return {
    type: 'payment_claim' as const, status: 'pending' as const, claimId, amountPaise,
    tripId: payer.trip_id,
    payerId: payer.profile_id || payer.user_id || payer.id, payerMemberId: payer.id,
    receiverId: receiver.profile_id || receiver.user_id || receiver.id, receiverMemberId: receiver.id,
  };
}

// Only a payment between the people named on the request can count towards it.
export function paidRequestId(
  request: TripMessage | undefined, payer: TripMember, receiver: TripMember
): string | undefined {
  if (!request || request.trip_id !== payer.trip_id || request.trip_id !== receiver.trip_id) return;
  const data = messageData(request);
  if (data.type !== 'payment_request') return;
  return identifies(receiver, request.sender_id) && identifies(payer, data.targetId) ? request.id : undefined;
}

// Matches request_inbox: accepted payments count while their ledger entry is active.
export function requestPaymentProgress(
  request: TripMessage, payments: TripMessage[], members: TripMember[], expenses: readonly Expense[]
) {
  const roster = members.filter(m => m.trip_id === request.trip_id);
  const counted = new Set<string>();
  let paid = 0;
  let pending = 0;
  for (const card of payments) {
    const data = messageData(card);
    if (data.requestId !== request.id || card.trip_id !== request.trip_id) continue;
    const payer = roster.find(m => identifies(m, card.sender_id));
    const receiver = roster.find(m => identifies(m, request.sender_id));
    if (!payer || !receiver || paidRequestId(request, payer, receiver) !== request.id) continue;
    // Wait for a decision before offering to pay the same part again.
    if (data.status === 'pending') {
      const claim = pendingClaimForReceiver(card, request.trip_id, roster, request.sender_id);
      if (claim && !counted.has(card.id)) {
        pending += claim.amountPaise;
        counted.add(card.id);
      }
      continue;
    }
    if (data.status !== 'accepted') continue;
    const row = linkedSettlement(card, request.trip_id, expenses);
    if (!row || counted.has(row.id) || !identifies(payer, row.paid_by) || row.is_paused || row.is_disputed ||
        row.status === 'paused' || row.status === 'disputed') continue;
    counted.add(row.id);
    for (const share of row.splits ?? []) {
      if (identifies(receiver, share.member_id) && share.amount > 0) paid += share.amount;
    }
  }
  const data = messageData(request);
  const amount = Number(data.amountPaise ?? data.amount_paise) || 0;
  return { paid, pending, remaining: Math.max(0, amount - paid - pending) };
}

export function pendingClaimForReceiver(
  card: TripMessage | undefined, tripId: string, members: TripMember[], userId: string
) {
  if (!card || card.trip_id !== tripId || card.expense_id) return;
  const data = messageData(card);
  const type = data.type ?? card.type;
  if (type !== 'payment_claim' && type !== 'payment_settlement') return;
  if ((data.status ?? 'pending') !== 'pending' || data.expenseId || data.expense_id) return;
  if ([data.tripId, data.trip_id].some(id => id != null && id !== tripId)) return;
  const amountPaise = data.amountPaise ?? data.amount_paise;
  if (typeof amountPaise !== 'number' || !Number.isSafeInteger(amountPaise) || amountPaise <= 0) return;
  const roster = members.filter(m => m.trip_id === tripId);
  const receiver = confirmedViewer(roster, userId);
  const payer = confirmedViewer(roster, card.sender_id);
  if (!receiver || !payer || payer.id === receiver.id) return;
  if (!data.receiverMemberId && !data.receiverId) return;
  if (data.receiverMemberId != null && data.receiverMemberId !== receiver.id) return;
  if (data.receiverId != null && !identifies(receiver, data.receiverId)) return;
  if (data.payerMemberId != null && data.payerMemberId !== payer.id) return;
  if (data.payerId != null && !identifies(payer, data.payerId)) return;
  return { payer, receiver, amountPaise, data };
}

// Re-read the current card on tap. This also protects a delayed confirmation
// dialog and two simultaneous taps in the same app process.
const deciding = new Set<string>();

export function reserveClaimResponse(
  displayed: TripMessage, state: { members: TripMember[]; messages: TripMessage[] }, tripId: string, userId: string
) {
  const current = state.messages.find(m => m.id === displayed.id && m.trip_id === tripId);
  const claim = pendingClaimForReceiver(current, tripId, state.members, userId);
  const shown = pendingClaimForReceiver(displayed, tripId, state.members, userId);
  if (!claim || !shown || claim.amountPaise !== shown.amountPaise || claim.payer.id !== shown.payer.id ||
      claim.data.claimId !== shown.data.claimId) return;
  const key = tripId + '/' + displayed.id;
  if (deciding.has(key)) return;
  deciding.add(key);
  return { ...claim, release: () => deciding.delete(key) };
}
