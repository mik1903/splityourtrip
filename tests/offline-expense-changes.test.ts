import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { activateAccount, storageKey } from '../src/lib/accountScope';
import { AppStorage } from '../src/lib/storage';
import { dropChange, isChangeWaiting } from '../src/services/expenseChanges';
import { computeBalances, deletedExpenseIdsSet, normalizeExpensesForTrip, useTripStore } from '../src/features/trips/useTripStore';
import type { Expense, TripMember } from '../src/types/database';

// The store, its account-scoped cache and its calculations are real. Only the
// disk, the network and the server tables are simulated.
type Row = Record<string, any>;
const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const mockDisk = new Map<string, string>();
let mockDiskFull: ((key: string) => boolean) | undefined;
let mockDiskRead: ((key: string) => void) | undefined;
let mockBeforeReplay: (() => void) | undefined;
let mockReplayError: string | undefined;
let mockUser = uuid(1);
const mockNet: { online: boolean; writes: string[]; fail?: (op: string) => 'refuse' | 'offline' | 'lost-reply' | undefined } =
  { online: true, writes: [] };
const db: Record<string, Row[]> = {};
const mockNotices: Row[] = [];

jest.mock('react-native', () => ({ Platform: { OS: 'android' }, Linking: {} }));
jest.mock('expo-location', () => ({}));
jest.mock('../src/features/auth/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: { id: mockUser } }) },
}));
jest.mock('../src/features/contacts/useContactsStore', () => ({
  getEffectiveContactName: (o: Row) => o.displayName, getContactNameByPhone: () => null,
  useContactsStore: { getState: () => ({ computeFriendBalances: async () => {}, fetchFriendsSummary: async () => {} }) },
}));
jest.mock('../src/features/notifications/useNotificationStore', () => ({
  useNotificationStore: { getState: () => ({ addNotification: (n: Row) => { mockNotices.push(n); } }) },
}));
jest.mock('../src/services/imageUpload', () => ({
  persistLocalAttachment: async (uri: string | null) => uri,
  uploadExpenseAttachment: async (_t: string, _e: string, uri: string) =>
    mockNet.online && !mockNet.fail?.('upload') ? 'https://files.test/receipt.jpg' : uri,
}));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({ sendPushNotificationToMembers: async () => {} }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: async (k: string) => { mockDiskRead?.(k); return mockDisk.get(k) ?? null; },
  removeItem: async (k: string) => { mockDisk.delete(k); },
  setItem: async (k: string, v: string) => {
    if (mockDiskFull?.(k)) throw Error('disk full');
    mockDisk.set(k, v);
  },
}));
jest.mock('../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: mockUser } } } }) },
    from: (table: string) => mockQuery(table),
    rpc: (name: string, args: Row) => mockReplay(name, args),
  },
}));

const offline = { data: null, count: null, error: { message: 'TypeError: Network request failed', code: '' } };
async function mockReplay(name: string, args: Row) {
  if (name !== 'replay_expense_change' || !mockNet.online) return offline;
  if (mockReplayError) return { data: null, error: { code: mockReplayError, message: 'Missing function' } };
  const { expected_bill, expected_splits, operation, new_fields, new_splits } = args;
  mockBeforeReplay?.();
  const row = db.expenses.find(e => e.id === expected_bill.id);
  if (!row) return { data: 'missing', error: null };
  const splits = db.expense_splits.filter(s => s.expense_id === row.id);
  if (JSON.stringify([row, splits]) !== JSON.stringify([expected_bill, expected_splits])) {
    return { data: 'changed', error: null };
  }
  const op = operation === 'edit' ? 'update expenses' : 'delete expenses';
  const fault = mockNet.fail?.(op);
  if (fault === 'refuse') return { data: 'refused', error: null };
  if (fault === 'offline') return offline;
  // A failing insert aborts the whole RPC. The SQL test exercises the actual rollback.
  if (operation === 'edit' && mockNet.fail?.('insert expense_splits') === 'refuse') {
    return { data: null, error: { code: '23505', message: 'Duplicate split ID' } };
  }
  mockNet.writes.push(op);
  db.expense_splits = db.expense_splits.filter(s => s.expense_id !== row.id);
  if (operation === 'delete') db.expenses = db.expenses.filter(e => e !== row);
  else {
    Object.assign(row, new_fields);
    db.expense_splits.push(...new_splits);
  }
  return fault === 'lost-reply' ? offline : { data: 'synced', error: null };
}

function mockQuery(table: string) {
  const where: Array<(r: Row) => boolean> = [];
  let op = 'select', values: any, single = '';
  const run = () => {
    if (!mockNet.online) return offline;
    const rows = (db[table] ??= []);
    const hit = rows.filter(r => where.every(fn => fn(r)));
    const fault = op === 'select' ? undefined : mockNet.fail?.(op + ' ' + table);
    if (fault === 'refuse') return { data: null, error: { message: 'row-level security', code: '42501' } };
    if (fault === 'offline') return offline;
    if (op !== 'select') mockNet.writes.push(op + ' ' + table);
    if (op === 'update') hit.forEach(r => Object.assign(r, JSON.parse(JSON.stringify(values))));
    if (op === 'insert') {
      const list = [values].flat();
      if (list.some(v => rows.some(r => r.id === v.id))) return { data: null, error: { message: 'duplicate', code: '23505' } };
      rows.push(...JSON.parse(JSON.stringify(list)));
    }
    if (op === 'delete') {
      db[table] = rows.filter(r => !hit.includes(r));
      if (table === 'expenses') db.expense_splits = db.expense_splits.filter(s => !hit.some(e => e.id === s.expense_id));
    }
    if (fault === 'lost-reply') return offline;
    const data = JSON.parse(JSON.stringify(hit));
    if (single === 'one' && data.length !== 1) return { data: null, error: { message: 'no rows', code: 'PGRST116' } };
    return { data: single ? data[0] ?? null : data, count: data.length, error: null };
  };
  const q: Row = {
    select: () => q, order: () => q, range: () => q,
    eq: (k: string, v: unknown) => { where.push(r => r[k] === v); return q; },
    in: (k: string, v: unknown[]) => { where.push(r => v.includes(r[k])); return q; },
    ilike: (k: string, v: string) => { where.push(r => String(r[k]).includes(v.replace(/%/g, ''))); return q; },
    update: (v: Row) => { op = 'update'; values = v; return q; },
    insert: (v: Row) => { op = 'insert'; values = v; return q; },
    upsert: (v: Row) => { op = 'insert'; values = v; return q; },
    delete: () => { op = 'delete'; return q; },
    maybeSingle: () => { single = 'maybe'; return q; },
    single: () => { single = 'one'; return q; },
    then: (done: any, bad: any) => Promise.resolve().then(run).then(done, bad),
  };
  return q;
}

const trip = uuid(2), bill = uuid(3), asha = uuid(4), ravi = uuid(5), card = uuid(6);
const key = '@splityourtrip_local_details_' + trip;
const store = useTripStore.getState;
const base = store();
const roster: TripMember[] = [
  { id: asha, trip_id: trip, profile_id: uuid(1), display_name: 'Asha', role: 'admin' },
  { id: ravi, trip_id: trip, profile_id: uuid(9), display_name: 'Ravi', role: 'member' },
];
const cached = () => JSON.parse(mockDisk.get(storageKey(key)!)!) as { expenses: Expense[] };
const refresh = () => store().loadTripDetails(trip, true);
const directory = () => store().prefetchAllTripDetails([trip], true);
const net = (rows: ReturnType<typeof computeBalances>) => rows.map(r => r.net_balance);
const onThisPhone = () => net(store().balances);
// Another member's phone knows only what the server returns.
const onRavisPhone = () => net(computeBalances(trip, roster, normalizeExpensesForTrip(
  db.expenses.map(e => ({ ...e, splits: db.expense_splits.filter(s => s.expense_id === e.id) })) as Expense[], roster)));
const edit = (amountPaise = 80000, more: Row = {}) => store().updateExpense({
  tripId: trip, expenseId: bill, amountPaise, description: 'Dinner', category: 'Food', paidByMemberId: asha,
  paymentMode: 'upi', splitType: 'equal', participantMemberIds: [asha, ravi], userId: mockUser, editorName: 'Asha', ...more,
});
const remove = () => store().deleteExpense(trip, bill);
const setServerAmount = (amount: number) => {
  const row = db.expenses[0];
  const splits = [asha, ravi].map((member_id, i) => ({ id: uuid(70 + i), expense_id: bill, member_id, amount: amount / 2 }));
  Object.assign(row, { amount, merchant_name: JSON.stringify({ payer_id: asha, split_type: 'equal', splits }) });
  db.expense_splits = splits;
};
async function reopen(user = uuid(1)) {
  // A restart keeps only what reached the disk.
  mockUser = user;
  activateAccount(null);
  activateAccount(user);
  store().clearTripStore();
  useTripStore.setState({
    ...base, trips: [{ id: trip, name: 'Goa', trip_type: 'trip', created_by: uuid(1), created_at: '2026-12-27' }],
    sendMessage: async () => true,
  }, true);
  await new Promise(done => setImmediate(done));
}

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockDisk.clear();
  deletedExpenseIdsSet.clear();
  mockNotices.length = 0;
  Object.assign(mockNet, { online: true, writes: [], fail: undefined });
  mockDiskFull = undefined;
  mockDiskRead = undefined;
  mockBeforeReplay = undefined;
  mockReplayError = undefined;
  for (const table of Object.keys(db)) delete db[table];
  Object.assign(db, {
    trips: [{ id: trip, name: 'Goa', trip_type: 'trip', created_by: uuid(1) }],
    trip_members: roster.map(m => ({ ...m })),
    expenses: [{
      id: bill, trip_id: trip, amount: 60000, paid_by: uuid(1), created_by: uuid(1), description: 'Dinner',
      category: 'Food', payment_mode: 'upi', split_type: 'equal', created_at: '2026-12-27T10:00:00+00:00',
      merchant_name: JSON.stringify({ payer_id: asha, split_type: 'equal' }),
    }],
    expense_splits: [asha, ravi].map((member_id, i) => ({ id: uuid(10 + i), expense_id: bill, member_id, amount: 30000 })),
    trip_messages: [{
      id: card, trip_id: trip, sender_id: uuid(1), created_at: '2026-12-27T10:00:00+00:00',
      message: JSON.stringify({ type: 'expense', text: 'Added', expense_id: bill, expense_data: { id: bill, amount: 60000 } }),
    }],
    messages: [], profiles: [], settlement_payments: [],
  });
  await reopen();
  await refresh();
  expect([onThisPhone(), onRavisPhone()]).toEqual([[30000, -30000], [30000, -30000]]);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

describe('switching accounts during a queued write', () => {
  const outbox = '@splityourtrip_expense_changes';
  test.each([
    ['edit', 1], ['edit', 2], ['edit', 3], ['delete', 1], ['delete', 2],
  ])('never saves the %s to the next account during read %i', async (kind, switchAt) => {
    mockNet.online = false;
    let reads = 0;
    mockDiskRead = k => {
      if (!k.endsWith(outbox) || ++reads !== switchAt) return;
      mockUser = uuid(9);
      activateAccount(mockUser);
    };
    expect(await (kind === 'edit' ? edit() : remove())).toBe(false);
    expect(mockUser).toBe(uuid(9));
    expect(mockDisk.has(storageKey(outbox)!)).toBe(false);
  });

  test('a removal waiting for its turn cannot clear the next account’s queue', async () => {
    const removing = dropChange(bill);
    activateAccount(uuid(9));
    await expect(removing).rejects.toThrow('Storage account changed');
    expect(mockDisk.has(storageKey(outbox)!)).toBe(false);
  });
});

describe('an edit saved without a connection', () => {
  test.each([['reopening the trip', refresh], ['refreshing the directory', directory]])(
    'reaches the other member after %s', async (_name, reconnect) => {
      mockNet.online = false;
      expect(await edit()).toBe(true);
      expect(onThisPhone()).toEqual([40000, -40000]);
      expect(onRavisPhone()).toEqual([30000, -30000]);
      mockNet.online = true;
      await reconnect();
      expect(onRavisPhone()).toEqual([40000, -40000]);
      expect(cached().expenses[0]).toMatchObject({ amount: 80000, syncState: 'confirmed' });
      expect(JSON.parse(db.trip_messages[0].message).expense_data.amount).toBe(80000);
      // A second refresh has nothing left to send.
      mockNet.writes = [];
      await refresh();
      expect(mockNet.writes).toEqual([]);
      expect(onThisPhone()).toEqual([40000, -40000]);
    });

  test('survives a failed refresh and a restart, then syncs', async () => {
    mockNet.online = false;
    await edit();
    await refresh();
    await reopen();
    await refresh();
    expect(onThisPhone()).toEqual([40000, -40000]);
    mockNet.online = true;
    await refresh();
    expect([onThisPhone(), onRavisPhone()]).toEqual([[40000, -40000], [40000, -40000]]);
  });

  test('only the last of several offline edits is kept', async () => {
    mockNet.online = false;
    await edit(80000);
    await edit(90000);
    mockNet.online = true;
    await refresh();
    expect(onRavisPhone()).toEqual([45000, -45000]);
    expect(db.expense_splits).toHaveLength(2);
    expect(mockNotices).toEqual([]);
  });

  test('syncs by itself when the connection returns with the app open', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    mockNet.online = false;
    await edit();
    await jest.advanceTimersByTimeAsync(20000);
    expect(onRavisPhone()).toEqual([30000, -30000]);
    mockNet.online = true;
    await jest.advanceTimersByTimeAsync(120000);
    expect(onRavisPhone()).toEqual([40000, -40000]);
    expect(store().expenses[0].syncState).toBe('confirmed');
    // Nothing keeps polling once the queue is empty.
    expect(jest.getTimerCount()).toBe(0);
  });

  test('never overwrites a newer change by another member, and tells the owner', async () => {
    mockNet.online = false;
    await edit();
    setServerAmount(70000);
    mockNet.online = true;
    await refresh();
    expect([onThisPhone(), onRavisPhone()]).toEqual([[35000, -35000], [35000, -35000]]);
    expect(mockNet.writes).toEqual([]);
    expect(mockNotices).toHaveLength(1);
    expect(mockNotices[0].message).toMatch(/₹\s?800/);
    await refresh();
    expect(mockNotices).toHaveLength(1);
    // Editing again on top of their version works.
    expect(await edit(75000)).toBe(true);
    expect(onRavisPhone()).toEqual([37500, -37500]);
  });

  test('keeps a payer change made during receipt upload even when the amount and description match', async () => {
    mockNet.online = false;
    await edit(80000, { attachmentUrl: 'file:///photo.jpg' });
    mockNet.fail = op => {
      if (op === 'upload') {
        db.expenses[0].paid_by = uuid(9);
        db.expenses[0].merchant_name = JSON.stringify({ payer_id: ravi });
      }
      return undefined;
    };
    mockNet.online = true;
    await refresh();
    expect(db.expenses[0]).toMatchObject({ amount: 60000, paid_by: uuid(9) });
    expect([onThisPhone(), onRavisPhone()]).toEqual([[-30000, 30000], [-30000, 30000]]);
    expect(mockNet.writes).toEqual([]);
    expect(mockNotices).toHaveLength(1);
  });

  test.each(['PGRST202', '42883'])('keeps the edit queued until the replay migration is available (%s)', async code => {
    mockNet.online = false;
    await edit();
    mockNet.online = true;
    mockReplayError = code;
    await refresh();
    expect(mockNet.writes).toEqual([]);
    expect(cached().expenses[0]).toMatchObject({ syncState: 'edited', amount: 80000 });
    mockReplayError = undefined;
    await refresh();
    expect(onRavisPhone()).toEqual([40000, -40000]);
    expect(mockNotices).toEqual([]);
  });

  test.each(['edit', 'delete'])('rejects a stale %s if only the shares changed after the read', async kind => {
    mockNet.online = false;
    await (kind === 'edit' ? edit() : remove());
    mockBeforeReplay = () => {
      db.expense_splits[0].amount = 20000;
      db.expense_splits[1].amount = 40000;
    };
    mockNet.online = true;
    await refresh();
    expect(db.expenses[0].amount).toBe(60000);
    expect(db.expense_splits.map(s => s.amount)).toEqual([20000, 40000]);
    expect(db.trip_messages).toHaveLength(1);
    expect(mockNet.writes).toEqual([]);
    expect(mockNotices).toHaveLength(1);
    expect(onThisPhone()).toEqual(onRavisPhone());
  });

  test('does not recreate a bill another member deleted', async () => {
    mockNet.online = false;
    await edit();
    db.expenses = []; db.expense_splits = [];
    mockNet.online = true;
    await refresh();
    expect(db.expenses).toEqual([]);
    expect(store().expenses).toEqual([]);
    expect(mockNotices).toHaveLength(1);
  });

  test('keeps a dispute raised by another member in the meantime', async () => {
    mockNet.online = false;
    await edit();
    Object.assign(db.expenses[0], { is_paused: true, is_disputed: true, status: 'paused', dispute_reason: 'Not mine' });
    mockNet.online = true;
    await refresh();
    expect(db.expenses[0]).toMatchObject({ amount: 80000, is_paused: true });
    expect(JSON.parse(db.expenses[0].merchant_name)).toMatchObject({ is_paused: true, dispute_reason: 'Not mine' });
    expect(onThisPhone()).toEqual([0, 0]);
  });

  test('a rejected change is undone with a notice instead of retried forever', async () => {
    mockNet.online = false;
    await edit();
    mockNet.online = true;
    mockNet.fail = op => op === 'update expenses' ? 'refuse' : undefined;
    await refresh();
    expect(onThisPhone()).toEqual([30000, -30000]);
    expect(mockNotices).toHaveLength(1);
    mockNet.fail = undefined;
    await refresh();
    expect(onRavisPhone()).toEqual([30000, -30000]);
  });

  test('uploads a photo that was attached offline', async () => {
    mockNet.online = false;
    await edit(80000, { attachmentUrl: 'file:///photo.jpg', attachmentName: 'Bill', attachmentType: 'image' });
    mockNet.online = true;
    mockNet.fail = op => op === 'upload' ? 'offline' : undefined;
    await refresh();
    expect(cached().expenses[0]).toMatchObject({ syncState: 'edited', attachment_url: 'file:///photo.jpg' });
    mockNet.fail = undefined;
    await refresh();
    expect(db.expenses[0].attachment_url).toBe('https://files.test/receipt.jpg');
  });

  test('a second offline edit keeps the first one\'s photo and place', async () => {
    mockNet.online = false;
    await edit(80000, { attachmentUrl: 'file:///photo.jpg', location: 'Baga' });
    await edit(90000);
    mockNet.online = true;
    await refresh();
    expect(db.expenses[0]).toMatchObject({
      amount: 90000, location: 'Baga', attachment_url: 'https://files.test/receipt.jpg',
    });
  });

  test('a photo removed again before reconnecting is not uploaded', async () => {
    mockNet.online = false;
    await edit(80000, { attachmentUrl: 'file:///photo.jpg' });
    await edit(80000, { attachmentUrl: null });
    mockNet.online = true;
    await refresh();
    expect(db.expenses[0]).toMatchObject({ amount: 80000, attachment_url: null });
  });

  test('is refused up front when it cannot be saved for later', async () => {
    mockNet.online = false;
    mockDiskFull = () => true;
    expect(await edit()).toBe(false);
    expect(onThisPhone()).toEqual([30000, -30000]);
  });

  test('is not reverted by a refresh that was already running', async () => {
    const running = refresh();
    mockNet.online = false;
    await edit();
    await running;
    await reopen();
    await refresh();
    expect(onThisPhone()).toEqual([40000, -40000]);
  });

  test('is never sent from a different account', async () => {
    mockNet.online = false;
    await edit();
    mockNet.online = true;
    await reopen(uuid(9));
    await refresh();
    expect(onRavisPhone()).toEqual([30000, -30000]);
    await reopen();
    await refresh();
    expect(onRavisPhone()).toEqual([40000, -40000]);
  });
});

describe('a deletion made without a connection', () => {
  test.each([['reopening the trip', refresh], ['refreshing the directory', directory]])(
    'reaches the other member after %s', async (_name, reconnect) => {
      mockNet.online = false;
      expect(await remove()).toBe(true);
      expect(onThisPhone()).toEqual([0, 0]);
      expect(onRavisPhone()).toEqual([30000, -30000]);
      await reopen();
      mockNet.online = true;
      await reconnect();
      expect(db.expenses).toEqual([]);
      expect(db.expense_splits).toEqual([]);
      expect(db.trip_messages).toEqual([]);
      expect(onRavisPhone()).toEqual([0, 0]);
      expect(cached().expenses).toEqual([]);
    });

  test('replaces an earlier offline edit', async () => {
    mockNet.online = false;
    await edit();
    await remove();
    mockNet.online = true;
    await refresh();
    expect(db.expenses).toEqual([]);
    expect(mockNotices).toEqual([]);
  });

  test.each(['offline', 'lost-reply'] as const)('is retried when the delete call fails (%s)', async kind => {
    mockNet.fail = op => op === 'delete expenses' ? kind : undefined;
    expect(await remove()).toBe(true);
    mockNet.fail = undefined;
    await refresh();
    expect(db.expenses).toEqual([]);
    expect(store().expenses).toEqual([]);
    expect(mockNotices).toEqual([]);
  });

  test.each(['changed', 'disputed'])('brings back a bill another member %s, and tells the owner', async how => {
    mockNet.online = false;
    await remove();
    if (how === 'changed') setServerAmount(70000);
    else Object.assign(db.expenses[0], { is_paused: true, is_disputed: true, status: 'paused' });
    mockNet.online = true;
    await refresh();
    expect(db.expenses).toHaveLength(1);
    expect(store().expenses).toHaveLength(1);
    expect(onThisPhone()).toEqual(onRavisPhone());
    expect(mockNotices).toHaveLength(1);
    await reopen();
    await refresh();
    expect(store().expenses).toHaveLength(1);
  });

  test('is refused up front when it cannot be saved for later', async () => {
    mockNet.online = false;
    mockDiskFull = () => true;
    expect(await remove()).toBe(false);
    expect(store().expenses).toHaveLength(1);
    expect(deletedExpenseIdsSet.has(bill)).toBe(false);
  });

  test('an old local tombstone without a saved request is not uploaded', async () => {
    deletedExpenseIdsSet.add(bill);
    await refresh();
    expect(db.expenses).toHaveLength(1);
    expect(mockNet.writes).toEqual([]);
  });
});

describe('online bill edits', () => {
  test('a rejected replacement split preserves the complete bill and all original allocations', async () => {
    const before = JSON.parse(JSON.stringify(db));
    mockNet.fail = op => op === 'insert expense_splits' ? 'refuse' : undefined;
    expect(await edit(80000, { description: 'New dinner', location: 'Baga' })).toBe(false);
    expect(db.expenses).toEqual(before.expenses);
    expect(db.expense_splits).toEqual(before.expense_splits);
    expect(db.trip_messages).toEqual(before.trip_messages);
    expect(onThisPhone()).toEqual([30000, -30000]);
    expect(mockNotices).toHaveLength(1);
    mockNet.fail = undefined;
    await refresh();
    expect(db.expenses).toEqual(before.expenses);
    expect(db.expense_splits).toEqual(before.expense_splits);
  });

  test('keeps the other member’s complete edit when they save first', async () => {
    mockBeforeReplay = () => setServerAmount(70000);
    expect(await edit(80000)).toBe(false);
    expect(db.expenses[0].amount).toBe(70000);
    expect(db.expense_splits.map(s => s.amount)).toEqual([35000, 35000]);
    expect(mockNet.writes).toEqual([]);
    expect(onThisPhone()).toEqual([35000, -35000]);
    expect(mockNotices).toHaveLength(1);
  });

  test('keeps an edit queued without partial writes if the transaction is unavailable', async () => {
    mockReplayError = 'PGRST202';
    expect(await edit()).toBe(true);
    expect(await isChangeWaiting(bill)).toBe(true);
    expect(mockNet.writes).toEqual([]);
    expect(onRavisPhone()).toEqual([30000, -30000]);
    mockReplayError = undefined;
    await refresh();
    expect(onRavisPhone()).toEqual([40000, -40000]);
    expect(await isChangeWaiting(bill)).toBe(false);
  });

  test('a bill just added on this phone can be edited twice without a refresh', async () => {
    // Every edit now checks that nobody else changed the bill. The owner's own
    // unrefreshed copy, here paid by a guest, must not look like someone else's change.
    const guest = uuid(7);
    db.trip_members.push({ id: guest, trip_id: trip, profile_id: null, display_name: 'Dev', role: 'member' });
    await refresh();
    const input = {
      tripId: trip, paidByMemberId: guest, amountPaise: 10000, description: 'Taxi', category: 'Travel',
      paymentMode: 'cash' as const, splitType: 'equal' as const, participantMemberIds: [asha, ravi, guest],
      notes: 'Airport', location: 'Panaji', userId: mockUser,
    };
    expect(await store().addExpense(input)).toBe(true);
    const id = store().expenses.find(e => e.description === 'Taxi')!.id;
    for (const amountPaise of [20000, 25000]) {
      expect(await store().updateExpense({ ...input, expenseId: id, amountPaise, splitType: 'exact', editorName: 'Asha',
        customSplits: [{ memberId: asha, shareAmount: 5000 }, { memberId: guest, shareAmount: amountPaise - 5000 }],
      })).toBe(true);
      expect(db.expenses.find(e => e.id === id)!.amount).toBe(amountPaise);
      expect(db.expense_splits.filter(s => s.expense_id === id).map(s => s.amount)).toEqual([5000, amountPaise - 5000]);
    }
    expect(await isChangeWaiting(id)).toBe(false);
    expect(mockNotices).toEqual([]);
  });

  test.each(['offline', 'lost-reply'] as const)('retries the entire edit after %s', async kind => {
    mockNet.fail = op => op === 'update expenses' ? kind : undefined;
    expect(await edit()).toBe(true);
    expect(await isChangeWaiting(bill)).toBe(true);
    const total = kind === 'offline' ? 60000 : 80000;
    expect(db.expenses[0].amount).toBe(total);
    expect(db.expense_splits.map(s => s.amount)).toEqual([total / 2, total / 2]);
    mockNet.fail = undefined;
    await refresh();
    expect(await isChangeWaiting(bill)).toBe(false);
    expect([onThisPhone(), onRavisPhone()]).toEqual([[40000, -40000], [40000, -40000]]);
    expect(db.expense_splits.map(s => s.amount)).toEqual([40000, 40000]);
    expect(mockNotices).toEqual([]);
  });
});

test('online edits and deletions still apply immediately', async () => {
  expect(await edit()).toBe(true);
  expect(onRavisPhone()).toEqual([40000, -40000]);
  expect(store().expenses[0].syncState).toBe('confirmed');
  expect(await remove()).toBe(true);
  expect(db.expenses).toEqual([]);
  expect(mockNotices).toEqual([]);
});
