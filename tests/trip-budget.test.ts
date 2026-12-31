import { useTripStore, fetchTripsTimestamps } from '../src/features/trips/useTripStore';

const OWNER = '11111111-1111-4111-8111-111111111111';
const TRIP = '22222222-2222-4222-8222-222222222222';
const LIST = `@splityourtrip_local_trips_${OWNER}`;

type Row = Record<string, any>;
const mockCache = new Map<string, string>();
const mockDb: Record<string, Row[]> = {};
// Before the migration PostgREST omits the column on reads and rejects it on writes.
let mockColumn = true;
let mockOffline = false;
// Row level security hides the row from a non-admin's update: no error, no rows.
let mockDenied = false;

jest.mock('react-native', () => ({}));
jest.mock('expo-location', () => ({}));
jest.mock('expo-contacts', () => ({}));
jest.mock('../src/lib/storage', () => ({ AppStorage: {
  getItem: async (k: string) => mockCache.get(k) ?? null,
  setItem: async (k: string, v: string) => { mockCache.set(k, v); },
  removeItem: async (k: string) => { mockCache.delete(k); },
} }));
jest.mock('../src/lib/supabase', () => ({ isSupabaseConfigured: true, supabase: {
  auth: { getSession: async () => ({ data: { session: null } }) },
  from: (table: string) => mockQuery(table),
} }));
jest.mock('../src/features/auth/useAuthStore', () => ({ useAuthStore: { getState: () => ({
  user: { id: '11111111-1111-4111-8111-111111111111' },
  profile: { id: '11111111-1111-4111-8111-111111111111', full_name: 'Synthetic Owner' },
}) } }));
jest.mock('../src/services/imageUpload', () => ({}));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({}));

function mockQuery(table: string) {
  const rows = (mockDb[table] ??= []);
  const filters: ((r: Row) => boolean)[] = [];
  let write: { kind: 'update' | 'upsert'; values: Row } | undefined;
  let single = false;
  const run = () => {
    if (mockOffline) throw Error('Network request failed');
    if (write && table === 'trips' && !mockColumn && 'budget_per_person_paise' in write.values) {
      return { data: null, error: { code: 'PGRST204', message: "Could not find the 'budget_per_person_paise' column" } };
    }
    if (write?.kind === 'upsert') {
      const found = rows.find(r => r.id === write!.values.id);
      if (found) Object.assign(found, write.values);
      else rows.push({ created_at: '2026-12-01T00:00:00Z', ...write.values });
      return { data: null, error: null };
    }
    const hits = write && mockDenied ? [] : rows.filter(r => filters.every(f => f(r)));
    if (write) hits.forEach(r => Object.assign(r, write!.values));
    const data = hits.map(r => {
      const copy: Row = { ...(table === 'trips' ? { budget_per_person_paise: null } : {}), ...r };
      if (table === 'trips' && !mockColumn) delete copy.budget_per_person_paise;
      return copy;
    });
    return { data: single ? data[0] ?? null : data, count: data.length, error: null };
  };
  const query: any = {
    select: () => query, order: () => query, limit: () => query, or: () => query,
    eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return query; },
    in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return query; },
    is: (k: string, v: unknown) => { filters.push(r => (r[k] ?? null) === v); return query; },
    update: (values: Row) => { write = { kind: 'update', values }; return query; },
    upsert: (values: Row) => { write = { kind: 'upsert', values }; return query; },
    maybeSingle: () => { single = true; return query; },
    single: () => { single = true; return query; },
    then: (ok: any, fail: any) => Promise.resolve().then(run).then(ok, fail),
  };
  return query;
}

const store = () => useTripStore.getState();
const shown = (id = TRIP) => store().trips.find(t => t.id === id)?.budget_per_person_paise ?? null;
const cached = (id = TRIP) =>
  JSON.parse(mockCache.get(LIST) || '[]').find((t: Row) => t.id === id)?.budget_per_person_paise ?? null;
const saved = (id = TRIP) => mockDb.trips.find(t => t.id === id)?.budget_per_person_paise ?? null;
const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
async function refresh() { await store().fetchTrips(OWNER, true); await settle(); }
// Same account, cold start: memory is gone, device storage and the server remain.
async function restart() { store().clearTripStore(); await refresh(); }
const budget = (paise: number | null) => store().updateTrip(TRIP, { budget_per_person_paise: paise });

beforeEach(async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  store().clearTripStore();
  delete fetchTripsTimestamps[OWNER];
  mockCache.clear();
  for (const k of Object.keys(mockDb)) delete mockDb[k];
  mockColumn = true;
  mockOffline = false;
  mockDenied = false;
  mockDb.trips = [{ id: TRIP, name: 'Synthetic Goa', trip_type: 'trip', currency: 'INR', status: 'active',
    created_by: OWNER, created_at: '2026-12-01T00:00:00Z' }];
  mockDb.trip_members = [{ id: 'm1', trip_id: TRIP, profile_id: OWNER, user_id: OWNER, status: 'accepted',
    display_name: 'Synthetic Owner', role: 'admin' }];
  await refresh();
});
afterEach(() => jest.restoreAllMocks());

test('set, change and clear each survive a list refresh, a detail reload and a restart', async () => {
  for (const value of [50000, 75050, null]) {
    await budget(value);
    expect(saved()).toBe(value);
    await refresh();
    expect([shown(), cached()]).toEqual([value, value]);
    await store().loadTripDetails(TRIP, true);
    expect([shown(), store().activeTrip?.budget_per_person_paise ?? null]).toEqual([value, value]);
    await restart();
    expect(shown()).toBe(value);
  }
});

test('a budget entered while creating a trip reaches the server and survives a refresh', async () => {
  const trip = (await store().createTrip('Synthetic Kochi', OWNER, 'Synthetic Owner', 'trip',
    undefined, null, null, [], 50000))!;
  expect(saved(trip.id)).toBe(50000);
  await refresh();
  expect(shown(trip.id)).toBe(50000);
});

test('a budget or a clear made on another device replaces the confirmed local value', async () => {
  await budget(50000);
  mockDb.trips[0].budget_per_person_paise = 90000;
  await refresh();
  expect(shown()).toBe(90000);
  mockDb.trips[0].budget_per_person_paise = null;
  await refresh();
  expect(shown()).toBeNull();
});

test('without the column the budget stays on the device, other edits save, and it uploads after migration', async () => {
  mockColumn = false;
  await store().updateTrip(TRIP, { name: 'Renamed', budget_per_person_paise: 50000 });
  expect(mockDb.trips[0].name).toBe('Renamed');
  await restart();
  await store().loadTripDetails(TRIP, true);
  expect([shown(), cached(), saved()]).toEqual([50000, 50000, null]);

  mockColumn = true;
  await refresh();
  expect([shown(), saved()]).toEqual([50000, 50000]);
});

test('an unsynced change or clear beats the older server value and is retried', async () => {
  await budget(50000);
  for (const value of [75000, null]) {
    const before = saved();
    mockOffline = true;
    await budget(value);
    await restart();
    expect([shown(), saved()]).toEqual([value, before]);
    mockOffline = false;
    await refresh();
    expect([shown(), saved()]).toEqual([value, value]);
  }
});

test('a trip created offline uploads its budget once the trip itself uploads', async () => {
  mockOffline = true;
  const trip = (await store().createTrip('Synthetic Offline', OWNER, 'Synthetic Owner', 'trip',
    undefined, null, null, [], 50000))!;
  mockOffline = false;
  await refresh();
  await refresh();
  expect([shown(trip.id), saved(trip.id)]).toEqual([50000, 50000]);
});

test("a regular member's rejected budget gives way to the admin's on refresh", async () => {
  await budget(50000);
  mockDenied = true;
  await budget(99900);
  await refresh();
  expect([shown(), saved()]).toEqual([50000, 50000]);
});

test('an unusable amount is stored as no budget', async () => {
  for (const value of [NaN, -100, 0]) {
    await budget(50000);
    await budget(value);
    expect([shown(), saved()]).toEqual([null, null]);
  }
});
