import {
  applyOptimisticAction,
  computeRequestSummary,
  destination,
  extractEnrichmentForItem,
  filterRequestItems,
  readInbox,
  RequestItem,
} from '../src/features/requests/inbox';
import type { Trip, TripMember, TripMessage } from '../src/types/database';

const reminder: RequestItem = {
  kind: 'settlement',
  id: 'dm-message',
  source: 'trip-id',
  name: 'Goa',
  amount: 10000,
  peer: 'Alex',
  at: '2026-12-22',
  currency: 'INR',
  state: 'pending',
  bucket: 'todo',
  outgoing: false,
};

test('account switches reject a delayed response for another user', () => {
  expect(() => readInbox({ viewer: 'alex', items: [reminder] }, 'bea')).toThrow();
  expect(() => readInbox(null, 'bea')).toThrow();
});

test('money is positive safe integer paise only', () => {
  const invalid = [0, -1, 12.5, Number.MAX_SAFE_INTEGER + 1, '100'].map(amount => ({
    ...reminder,
    amount,
  }));
  expect(readInbox({ viewer: 'bea', items: [...invalid, reminder] }, 'bea')).toEqual([reminder]);
});

test('settlement opens the original ledger and polls stay out of requests', () => {
  expect(destination(reminder, true)).toBe('/trip/trip-id/info?tab=settle');
  expect(destination(reminder)).toBe('/trip/trip-id');
  const poll: RequestItem = {
    ...reminder,
    kind: 'poll',
    source: 'group-id',
    members: 3,
    votes: 1,
    question: 'Coming?',
  };
  expect(destination(poll)).toBe('/trip/group-id');
  expect(readInbox({ viewer: 'bea', items: [poll, { ...reminder, at: '2026-12-23' }] }, 'bea')).toEqual([
    { ...reminder, at: '2026-12-23' },
  ]);
});

test('computes integer-paise summary totals and bucket counts accurately', () => {
  const items: RequestItem[] = [
    reminder, // todo settlement incoming: 10000
    {
      kind: 'payment',
      id: 'p-in',
      source: 'dm-1',
      name: 'Split with Sam',
      peer: 'Sam',
      amount: 25000,
      currency: 'INR',
      outgoing: false,
      at: '2026-12-24',
      state: 'pending',
      bucket: 'todo',
    },
    {
      kind: 'claim',
      id: 'c-in',
      source: 'dm-2',
      name: 'Split with Riya',
      peer: 'Riya',
      amount: 15000,
      currency: 'INR',
      outgoing: false,
      at: '2026-12-24',
      state: 'pending',
      bucket: 'todo',
    },
    {
      kind: 'payment',
      id: 'p-out',
      source: 'dm-3',
      name: 'Split with Neha',
      peer: 'Neha',
      amount: 40000,
      currency: 'INR',
      outgoing: true,
      at: '2026-12-24',
      state: 'pending',
      bucket: 'sent',
    },
    {
      kind: 'invite',
      id: 'inv-1',
      source: 'grp-1',
      name: 'Weekend Squad',
      peer: 'Kabir',
      group: true,
      at: '2026-12-24',
      state: 'invited',
      bucket: 'todo',
    },
    {
      kind: 'poll',
      id: 'poll-1',
      source: 'grp-1',
      name: 'Weekend Squad',
      peer: 'Kabir',
      question: 'Goa in Jan?',
      votes: 2,
      members: 5,
      at: '2026-12-24',
      state: 'yes',
      bucket: 'done',
    },
  ];

  const summary = computeRequestSummary(items, 'INR');
  expect(summary.currency).toBe('INR');
  expect(summary.hasMixedCurrencies).toBe(false);
  expect(summary.toPayPaise).toBe(35000);
  expect(summary.payCount).toBe(2);
  expect(summary.toCollectPaise).toBe(40000);
  expect(summary.collectCount).toBe(1);
  expect(summary.toVerifyPaise).toBe(15000);
  expect(summary.verifyCount).toBe(1);
  expect(summary.todoCount).toBe(4);
  expect(summary.sentCount).toBe(1);
  expect(summary.doneCount).toBe(1);
  expect(summary.kindCountsByBucket.todo.invite).toBe(1);
  expect(summary.kindCountsByBucket.done.poll).toBe(1);
});

test('handles mixed currencies without mixing paise across currencies', () => {
  const items: RequestItem[] = [
    reminder, // 10000 INR
    {
      kind: 'payment',
      id: 'usd-1',
      source: 'dm-usd',
      name: 'NYC Trip',
      peer: 'John',
      amount: 5000,
      currency: 'USD',
      outgoing: false,
      at: '2026-12-24',
      state: 'pending',
      bucket: 'todo',
    },
  ];
  const summary = computeRequestSummary(items, 'INR');
  expect(summary.currency).toBe('INR');
  expect(summary.hasMixedCurrencies).toBe(true);
  expect(summary.toPayPaise).toBe(10000);
  expect(summary.payCount).toBe(2);
});

test('optimistic actions transition invite, poll, file, and restore immediately', () => {
  const invite: RequestItem = {
    kind: 'invite',
    id: 'inv-1',
    source: 'grp-1',
    name: 'Manali',
    peer: 'Asha',
    group: false,
    at: '2026-12-24',
    state: 'invited',
    bucket: 'todo',
  };
  const poll: RequestItem = {
    kind: 'poll',
    id: 'poll-1',
    source: 'grp-1',
    name: 'Weekend',
    peer: 'Asha',
    question: 'Trek?',
    votes: 1,
    members: 4,
    at: '2026-12-24',
    state: 'open',
    bucket: 'todo',
  };
  const sentReq: RequestItem = {
    ...reminder,
    kind: 'payment',
    id: 'pay-sent',
    outgoing: true,
    bucket: 'sent',
    state: 'pending',
  };

  const accepted = applyOptimisticAction([invite, poll, sentReq], 'accept', invite);
  expect(accepted[0]).toMatchObject({ state: 'accepted', bucket: 'done' });

  const voted = applyOptimisticAction(accepted, 'yes', poll);
  expect(voted[1]).toMatchObject({ state: 'yes', votes: 2, bucket: 'done' });

  const filed = applyOptimisticAction(voted, 'file', sentReq);
  expect(filed[2]).toMatchObject({ state: 'filed', bucket: 'done' });

  const restored = applyOptimisticAction(filed, 'restore', filed[2]);
  expect(restored[2]).toMatchObject({ state: 'pending', bucket: 'sent' });
});

test('enrichment extracts local note, paymentMode, proof, parent group, and filters accurately', () => {
  const claim: RequestItem = {
    kind: 'claim',
    id: 'msg-claim-1',
    source: 'trip-goa',
    name: 'Goa Trip',
    peer: 'Rohan',
    amount: 22000,
    currency: 'INR',
    outgoing: false,
    at: '2026-12-24T10:00:00Z',
    state: 'pending',
    bucket: 'todo',
  };

  const tripsById = new Map<string, Trip>([
    [
      'grp-friends',
      {
        id: 'grp-friends',
        name: 'College Gang',
        trip_type: 'group',
        created_by: 'u1',
        created_at: '2026-12-01',
      },
    ],
    [
      'trip-goa',
      {
        id: 'trip-goa',
        name: 'Goa Trip',
        trip_type: 'trip',
        parent_group_id: 'grp-friends',
        status: 'active',
        created_by: 'u1',
        created_at: '2026-12-10',
      },
    ],
  ]);

  const membersByTrip = new Map<string, TripMember[]>([
    [
      'trip-goa',
      [
        { id: 'm1', trip_id: 'trip-goa', profile_id: 'u1', display_name: 'You', role: 'admin' },
        {
          id: 'm2',
          trip_id: 'trip-goa',
          profile_id: 'u2',
          display_name: 'Rohan',
          phone_number: '+91 9876543210',
          role: 'member',
        },
      ],
    ],
  ]);

  const messagesById = new Map<string, TripMessage>([
    [
      'msg-claim-1',
      {
        id: 'msg-claim-1',
        trip_id: 'trip-goa',
        sender_id: 'u2',
        type: 'payment_claim',
        message: JSON.stringify({
          type: 'payment_claim',
          paymentMode: 'upi',
          note: 'Scooter rental share',
          screenshotUrl: 'https://example.com/proof.jpg',
        }),
        created_at: '2026-12-24T10:00:00Z',
      },
    ],
  ]);

  const enrichment = extractEnrichmentForItem(claim, {
    tripsById,
    membersByTrip,
    expensesCountByTrip: new Map([['trip-goa', 8]]),
    messagesById,
    contactsByName: new Map(),
    contactsByUserId: new Map([['u2', { avatarUrl: 'https://example.com/rohan.jpg', netBalancePaise: -22000 }]]),
    userId: 'u1',
    userPhone: null,
  });

  expect(enrichment.paymentMode).toBe('upi');
  expect(enrichment.note).toBe('Scooter rental share');
  expect(enrichment.screenshotUrl).toBe('https://example.com/proof.jpg');
  expect(enrichment.parentGroupName).toBe('College Gang');
  expect(enrichment.memberCount).toBe(2);
  expect(enrichment.expenseCount).toBe(8);
  expect(enrichment.peerPhone).toBe('+91 9876543210');

  const filteredByNote = filterRequestItems([claim], 'todo', 'claim', 'scooter', {
    [claim.id]: enrichment,
  });
  expect(filteredByNote).toHaveLength(1);

  const filteredByParent = filterRequestItems([claim], 'todo', 'all', 'college gang', {
    [claim.id]: enrichment,
  });
  expect(filteredByParent).toHaveLength(1);

  const filteredWrongKind = filterRequestItems([claim], 'todo', 'invite', '', {
    [claim.id]: enrichment,
  });
  expect(filteredWrongKind).toHaveLength(0);
});
