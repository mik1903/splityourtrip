import {
  applyOptimisticPollVote,
  formatPollShareText,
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

test('supports clear_vote, close/reopen, edit_poll option remapping, delete_poll, and share formatting', () => {
  const base: ChatPoll[] = [
    {
      id: 'ch-1',
      question: 'Dinner spot?',
      created_at: '2026-12-25T10:00:00Z',
      author: 'm1',
      options: ['Pizza', 'Momos', 'Sushi'],
      multiple: true,
      attendance: false,
      converted: false,
      closed: false,
      votes: { m1: [0, 2], m2: [0], m3: [1, 2] },
    },
    {
      id: 'att-1',
      question: 'Goa weekend?',
      created_at: '2026-12-25T11:00:00Z',
      author: 'm1',
      options: ['Yes', 'No'],
      multiple: false,
      attendance: true,
      converted: false,
      closed: false,
      votes: { m1: [0], m2: [1] },
    },
  ];

  // Clear attendance vote
  const clearedAtt = applyOptimisticPollVote(base, 'm2', 'clear_vote', { poll: 'att-1' });
  expect(clearedAtt[1].votes).toEqual({ m1: [0] });

  // Close & reopen poll
  const closed = applyOptimisticPollVote(clearedAtt, 'm1', 'close_poll', { poll: 'ch-1' });
  expect(closed[0].closed).toBe(true);
  const reopened = applyOptimisticPollVote(closed, 'm1', 'reopen_poll', { poll: 'ch-1' });
  expect(reopened[0].closed).toBe(false);

  // Edit choice poll: remove Pizza (0), keep Momos (1 -> 0) & Sushi (2 -> 1), add Tacos (-1), switch to single-select
  const edited = applyOptimisticPollVote(reopened, 'm1', 'edit_poll', {
    poll: 'ch-1',
    title: 'Final dinner spot?',
    labels: ['Momos', 'Sushi', 'Tacos'],
    multi: false,
    selected: [1, 2, -1],
  });
  expect(edited[0].question).toBe('Final dinner spot?');
  expect(edited[0].options).toEqual(['Momos', 'Sushi', 'Tacos']);
  expect(edited[0].multiple).toBe(false);
  // m1 had [0, 2] -> Sushi is now 1
  expect(edited[0].votes.m1).toEqual([1]);
  // m2 only voted for removed Pizza (0) -> removed
  expect(edited[0].votes.m2).toBeUndefined();
  // m3 had [1, 2] -> single-select clamps to first remaining [0] (Momos)
  expect(edited[0].votes.m3).toEqual([0]);

  // Share text
  const shareText = formatPollShareText(edited[0]);
  expect(shareText).toContain('Poll: Final dinner spot?');
  expect(shareText).toContain('• Momos (1)');
  expect(shareText).toContain('• Sushi (1)');
  expect(shareText).toContain('2 votes · Open');

  // Delete poll
  const afterDelete = applyOptimisticPollVote(edited, 'm1', 'delete_poll', { poll: 'ch-1' });
  expect(afterDelete).toHaveLength(1);
  expect(afterDelete[0].id).toBe('att-1');

  // Edit with reset votes (answer: true) clears all existing votes
  const resetChoice = applyOptimisticPollVote(edited, 'm1', 'edit_poll', {
    poll: 'ch-1',
    title: 'Fresh dinner poll?',
    labels: ['Momos', 'Sushi'],
    multi: true,
    selected: [0, 1],
    answer: true,
  });
  expect(resetChoice[0].question).toBe('Fresh dinner poll?');
  expect(resetChoice[0].votes).toEqual({});

  const resetAtt = applyOptimisticPollVote(afterDelete, 'm1', 'edit_poll', {
    poll: 'att-1',
    title: 'Manali next weekend?',
    answer: true,
  });
  expect(resetAtt[0].question).toBe('Manali next weekend?');
  expect(resetAtt[0].votes).toEqual({});
});

test('planToChatPolls preserves closed state on both attendance and choice polls', () => {
  const polls = planToChatPolls({
    me: 'm1',
    polls: [
      {
        id: 'att-closed',
        question: 'Closed trip poll',
        created_at: '2026-12-25T10:00:00Z',
        author: 'm1',
        closed: true,
        votes: { m1: true },
      },
    ],
    choices: [
      {
        id: 'ch-closed',
        question: 'Closed choice poll',
        created_at: '2026-12-25T11:00:00Z',
        author: 'm1',
        options: ['A', 'B'],
        multiple: false,
        closed: true,
        votes: { m1: [0] },
      },
    ],
  });
  expect(polls[0].closed).toBe(true);
  expect(polls[1].closed).toBe(true);
});

import {postedPollId} from '../src/features/trips/groupPollUtils';
test('same question never binds a location to an older poll or an ambiguous result',()=>{
  const old={id:'old',question:'Lunch?'}, created={...old,id:'new'};
  expect(postedPollId([old,created],'Lunch?',[old])).toBe('new');
  expect(postedPollId([old,created],'Lunch?')).toBeUndefined();
  expect(postedPollId([old],'Lunch?',[old])).toBeUndefined();
});
