import {
  applyOptimisticPollVote,
  isLedgerTypeRejectionError,
  isMissingRpcError,
  planToChatPolls,
  pollsToTripMessages,
  type ChatPoll,
} from '../src/features/trips/groupPollUtils';

test('normalizes group_poll_plan attendance and choice polls into chronological chat messages', () => {
  const planResponse = {
    me: 'm1',
    polls: [
      {
        id: 'att-1',
        question: 'Going to Goa?',
        created_at: '2026-12-25T10:00:00Z',
        author: 'm1',
        votes: { m1: true, m2: false },
      },
    ],
    choices: [
      {
        id: 'ch-1',
        question: 'How do we travel?',
        created_at: '2026-12-25T09:00:00Z',
        author: 'm2',
        options: ['Train', 'Flight', 'Bus'],
        multiple: true,
        votes: { m1: [0, 2], m2: [1] },
      },
    ],
  };

  const polls = planToChatPolls(planResponse);
  expect(polls).toHaveLength(2);
  expect(polls[0]).toMatchObject({
    id: 'ch-1',
    attendance: false,
    multiple: true,
    options: ['Train', 'Flight', 'Bus'],
    votes: { m1: [0, 2], m2: [1] },
  });
  expect(polls[1]).toMatchObject({
    id: 'att-1',
    attendance: true,
    multiple: false,
    options: ['Yes', 'No'],
    votes: { m1: [0], m2: [1] },
  });

  const chatMessages = pollsToTripMessages('trip-1', polls);
  expect(chatMessages).toEqual([
    {
      id: 'group-poll:ch-1',
      trip_id: 'trip-1',
      created_at: '2026-12-25T09:00:00Z',
      sender_id: 'm2',
    },
    {
      id: 'group-poll:att-1',
      trip_id: 'trip-1',
      created_at: '2026-12-25T10:00:00Z',
      sender_id: 'm1',
    },
  ]);
});

test('preserves cached timestamps, authors, and converted attendance polls during plan fallback', () => {
  const existing: ChatPoll[] = [
    {
      id: 'att-converted',
      question: 'Weekend trek?',
      created_at: '2026-12-20T08:00:00Z',
      author: 'm1',
      options: ['Yes', 'No'],
      multiple: false,
      attendance: true,
      converted: true,
      votes: { m1: [0], m2: [0] },
    },
    {
      id: 'ch-legacy',
      question: 'Hotel area?',
      created_at: '2026-12-22T12:00:00Z',
      author: 'm2',
      options: ['North', 'South'],
      multiple: false,
      attendance: false,
      converted: false,
      votes: { m2: [0] },
    },
  ];

  const fallback = planToChatPolls(
    {
      me: 'm1',
      polls: [],
      choices: [
        {
          id: 'ch-legacy',
          question: 'Hotel area?',
          options: ['North', 'South'],
          multiple: false,
          votes: { m1: [1], m2: [0] },
        },
      ],
    },
    existing,
    true
  );

  expect(fallback).toHaveLength(2);
  expect(fallback[0].id).toBe('att-converted');
  expect(fallback[0].converted).toBe(true);
  expect(fallback[1]).toMatchObject({
    id: 'ch-legacy',
    created_at: '2026-12-22T12:00:00Z',
    author: 'm2',
    votes: { m1: [1], m2: [0] },
  });
});

test('optimistic voting updates choice selections, removals, attendance, and trip conversion', () => {
  const base: ChatPoll[] = [
    {
      id: 'ch-1',
      question: 'Snacks?',
      created_at: '2026-12-25T10:00:00Z',
      author: 'm2',
      options: ['Pizza', 'Momos'],
      multiple: true,
      attendance: false,
      converted: false,
      votes: { m2: [0] },
    },
    {
      id: 'att-1',
      question: 'Join trip?',
      created_at: '2026-12-25T11:00:00Z',
      author: 'm1',
      options: ['Yes', 'No'],
      multiple: false,
      attendance: true,
      converted: false,
      votes: { m1: [0] },
    },
  ];

  const picked = applyOptimisticPollVote(base, 'm1', 'pick', { poll: 'ch-1', selected: [0, 1] });
  expect(picked[0].votes.m1).toEqual([0, 1]);

  const cleared = applyOptimisticPollVote(picked, 'm1', 'pick', { poll: 'ch-1', selected: [] });
  expect(cleared[0].votes.m1).toBeUndefined();

  const votedNo = applyOptimisticPollVote(cleared, 'm1', 'vote', { poll: 'att-1', answer: false });
  expect(votedNo[1].votes.m1).toEqual([1]);

  const converted = applyOptimisticPollVote(votedNo, 'm1', 'create', { poll: 'att-1' });
  expect(converted[1].converted).toBe(true);
});

test('classifies missing RPC and ledger type errors accurately', () => {
  expect(isMissingRpcError({ code: 'PGRST202' }, 'group_poll_history')).toBe(true);
  expect(
    isMissingRpcError(
      { message: 'Could not find the function public.group_poll_history(g) in the schema cache' },
      'group_poll_history'
    )
  ).toBe(true);
  expect(isMissingRpcError({ code: '42501', message: 'permission denied' }, 'group_poll_history')).toBe(false);
  expect(isLedgerTypeRejectionError({ code: 'P0002' })).toBe(true);
});
