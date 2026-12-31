import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const mockStorage = new Map<string, string>();
const mockAuthState: { user: { id: string } | null } = { user: { id: 'user-a' } };
const mockExecute = jest.fn<(...args: any[]) => Promise<unknown>>();
const mockChannelHandlers: Array<{
  event: string;
  table?: string;
  cb: (payload: any) => void;
}> = [];
interface MockChannel {
  on: (_type: string, filter: any, cb: (payload: any) => void) => MockChannel;
  subscribe: jest.Mock<() => MockChannel>;
}
const mockChannelObj: MockChannel = {
  on: jest.fn((_type: string, filter: any, cb: (payload: any) => void) => {
    mockChannelHandlers.push({ event: filter?.event, table: filter?.table, cb });
    return mockChannelObj;
  }) as MockChannel['on'],
  subscribe: jest.fn(() => mockChannelObj),
};
const mockRemoveChannel = jest.fn();

jest.mock('../src/lib/storage', () => ({
  AppStorage: {
    getItem: jest.fn(async (key: string) => mockStorage.get(key) ?? null),
    setItem: jest.fn(async (key: string, val: string) => {
      mockStorage.set(key, val);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockStorage.delete(key);
    }),
  },
}));

jest.mock('../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    channel: jest.fn(() => mockChannelObj),
    removeChannel: (...args: any[]) => mockRemoveChannel(...args),
  },
}));

jest.mock('../src/features/auth/useAuthStore', () => ({
  useAuthStore: {
    getState: () => mockAuthState,
  },
}));

jest.mock('../src/features/requests/api', () => ({
  requestApi: () => (...args: any[]) => mockExecute(...args),
}));

import { activateAccount } from '../src/lib/accountScope';
import { RequestItem } from '../src/features/requests/inbox';
import { getRequestsStorageKey, useRequestStore } from '../src/features/requests/useRequestStore';

const makePayment = (id = 'req-1', overrides: Partial<RequestItem> = {}): RequestItem =>
  ({
    kind: 'payment',
    id,
    source: 'trip-1',
    name: 'Goa Trip',
    peer: 'Alex',
    amount: 15000,
    currency: 'INR',
    outgoing: false,
    at: '2026-12-24T10:00:00Z',
    state: 'pending',
    bucket: 'todo',
    ...overrides,
  }) as RequestItem;

describe('useRequestStore (Expense-tab architecture parity)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStorage.clear();
    mockChannelHandlers.length = 0;
    mockAuthState.user = { id: 'user-a' };
    activateAccount('user-a');
    useRequestStore.getState().clearRequestStore();
  });

  test('hydrates cached requests immediately from AppStorage and ignores mismatched account cache', async () => {
    const cachedItem = makePayment('cached-1');
    const key = getRequestsStorageKey('user-a')!;
    mockStorage.set(
      key,
      JSON.stringify({ viewer: 'user-a', cachedAt: 1700000000000, items: [cachedItem] })
    );

    mockExecute.mockResolvedValue({ viewer: 'user-a', items: [cachedItem] });
    await useRequestStore.getState().initRequests('user-a');

    expect(useRequestStore.getState().items).toHaveLength(1);
    expect(useRequestStore.getState().count).toBe(1);
    expect(useRequestStore.getState().isHydrated).toBe(true);

    // Tampered cache belonging to user-b must not be hydrated for user-a
    useRequestStore.getState().clearRequestStore();
    mockStorage.set(
      key,
      JSON.stringify({ viewer: 'user-b', cachedAt: 1700000000000, items: [cachedItem] })
    );
    mockExecute.mockRejectedValueOnce(new Error('offline'));
    await useRequestStore.getState().initRequests('user-a');
    await new Promise(r => setTimeout(r, 10));

    expect(useRequestStore.getState().items).toEqual([]);
  });

  test('throttles focus fetches within 6s and deduplicates concurrent in-flight requests', async () => {
    let resolveRpc!: (val: unknown) => void;
    mockExecute.mockImplementationOnce(
      () =>
        new Promise(res => {
          resolveRpc = res;
        })
    );

    const p1 = useRequestStore.getState().fetchRequests('user-a', false);
    const p2 = useRequestStore.getState().fetchRequests('user-a', false);
    // Allow initial cache read microtask to reach execute('list')
    await Promise.resolve();
    await Promise.resolve();
    expect(mockExecute).toHaveBeenCalledTimes(1);

    resolveRpc({ viewer: 'user-a', items: [makePayment('p1')] });
    await Promise.all([p1, p2]);

    // Subsequent non-forced focus fetch within 6s is skipped
    await useRequestStore.getState().fetchRequests('user-a', false);
    expect(mockExecute).toHaveBeenCalledTimes(1);

    // Manual force refresh bypasses throttle
    mockExecute.mockResolvedValueOnce({ viewer: 'user-a', items: [makePayment('p2')] });
    await useRequestStore.getState().fetchRequests('user-a', true);
    expect(mockExecute).toHaveBeenCalledTimes(2);
    expect(useRequestStore.getState().items[0].id).toBe('p2');
  });

  test('applies optimistic update on action and rolls back cleanly on API error', async () => {
    const item = makePayment('req-file');
    mockExecute.mockResolvedValueOnce({ viewer: 'user-a', items: [item] });
    await useRequestStore.getState().fetchRequests('user-a', true);
    expect(useRequestStore.getState().count).toBe(1);

    let rejectAction!: (err: Error) => void;
    mockExecute.mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          rejectAction = rej;
        })
    );

    const actionPromise = useRequestStore.getState().performAction('file', item);
    // Optimistically moved out of todo immediately
    expect(useRequestStore.getState().count).toBe(0);
    expect(useRequestStore.getState().items[0]).toMatchObject({ state: 'filed', bucket: 'done' });

    rejectAction(new Error('network error'));
    const ok = await actionPromise;
    expect(ok).toBe(false);
    // Rolled back cleanly
    expect(useRequestStore.getState().count).toBe(1);
    expect(useRequestStore.getState().items[0]).toMatchObject({ state: 'pending', bucket: 'todo' });
    expect(useRequestStore.getState().error).toBe(true);
  });

  test('clears request store automatically when account switches', async () => {
    mockExecute.mockResolvedValueOnce({ viewer: 'user-a', items: [makePayment('a-1')] });
    await useRequestStore.getState().fetchRequests('user-a', true);
    expect(useRequestStore.getState().items).toHaveLength(1);

    mockAuthState.user = { id: 'user-b' };
    activateAccount('user-b');
    expect(useRequestStore.getState().items).toEqual([]);
    expect(useRequestStore.getState().count).toBe(0);
  });

  test('realtime subscription filters normal chat text and debounces payment request updates without polling', async () => {
    jest.useFakeTimers();
    mockExecute.mockResolvedValue({ viewer: 'user-a', items: [makePayment('rt-1')] });

    const unsub1 = useRequestStore.getState().subscribeRequestsRealtime('user-a');
    const unsub2 = useRequestStore.getState().subscribeRequestsRealtime('user-a');
    // Reuses single channel across multiple subscribers
    expect(mockChannelObj.subscribe).toHaveBeenCalledTimes(1);

    const insertHandler = mockChannelHandlers.find(
      h => h.table === 'trip_messages' && h.event === 'INSERT'
    );
    expect(insertHandler).toBeDefined();

    // Ordinary text chat message should NOT trigger request_inbox fetch
    insertHandler!.cb({ new: { id: 'm1', message: 'Hey are we ready?' } });
    jest.advanceTimersByTime(2000);
    expect(mockExecute).not.toHaveBeenCalled();

    // Payment request message triggers debounced refresh
    insertHandler!.cb({ new: { id: 'm2', message: '{"type":"payment_request","amountPaise":5000}' } });
    await jest.advanceTimersByTimeAsync(1300);
    expect(mockExecute).toHaveBeenCalledTimes(1);

    unsub1();
    expect(mockRemoveChannel).not.toHaveBeenCalled();
    unsub2();
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  test.each(['payment_claim', 'payment_settlement'])(
    'a pending %s from another member, and its later acceptance, refresh Requests',
    async type => {
      jest.useFakeTimers();
      const unsub = useRequestStore.getState().subscribeRequestsRealtime('user-a');
      const receive = async (event: string, status: string) => {
        mockChannelHandlers
          .find(h => h.table === 'trip_messages' && h.event === event)!
          .cb({ new: { id: 'card', message: JSON.stringify({ type, status, amountPaise: 30000 }) } });
        await jest.advanceTimersByTimeAsync(1300);
      };
      try {
        const claim = makePayment('card', { kind: 'claim', amount: 30000 });
        mockExecute.mockResolvedValueOnce({ viewer: 'user-a', items: [claim] });
        await receive('INSERT', 'pending');
        expect(useRequestStore.getState().items).toEqual([claim]);
        expect(useRequestStore.getState().count).toBe(1);

        const accepted = { ...claim, state: 'accepted', bucket: 'done' };
        mockExecute.mockResolvedValueOnce({ viewer: 'user-a', items: [accepted] });
        await receive('UPDATE', 'accepted');
        expect(useRequestStore.getState().items).toEqual([accepted]);
        expect(useRequestStore.getState().count).toBe(0);
      } finally {
        unsub();
        jest.useRealTimers();
      }
    }
  );
});
