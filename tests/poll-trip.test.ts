import { beforeEach, expect, jest, test } from '@jest/globals';

const mockViewer = '11111111-1111-4111-8111-111111111111';
const mockGroup = '22222222-2222-4222-8222-222222222222';
const mockTrip = '33333333-3333-4333-8333-333333333333';
const mockPoll = '44444444-4444-4444-8444-444444444444';
const mockAuth: { user: { id: string } } = { user: { id: mockViewer } };
const mockDisk = new Map<string, string>();
const mockRows = new Map<string, any>();
const mockWrites: any[] = [];
const mockPush = jest.fn();
let mockReadable = true;
let mockOnRead: () => void = () => {};

// Run the real hook once, focused, without a renderer.
jest.mock('react', () => ({
  useCallback: (fn: unknown) => fn,
  useEffect: () => {},
  useMemo: (fn: () => unknown) => fn(),
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [initial, () => {}],
}));
jest.mock('react-native', () => ({
  Platform: { OS: 'android' }, Linking: {}, Alert: { alert: jest.fn() }, AppState: { addEventListener: () => ({ remove() {} }) },
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (fn: () => void) => { fn(); },
}));
jest.mock('expo-location', () => ({}));
jest.mock('../src/lib/storage', () => ({ AppStorage: {
  getItem: async (key: string) => mockDisk.get(key) ?? null,
  setItem: async (key: string, value: string) => { mockDisk.set(key, value); },
  removeItem: async (key: string) => { mockDisk.delete(key); },
} }));
jest.mock('../src/features/auth/useAuthStore', () => ({ useAuthStore: { getState: () => mockAuth } }));
jest.mock('../src/features/contacts/useContactsStore', () => ({}));
jest.mock('../src/services/imageUpload', () => ({}));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: () => {} } }));
jest.mock('../src/services/pushNotificationService', () => ({}));
jest.mock('../src/lib/supabase', () => {
  const channel: any = { on: () => channel, subscribe: () => channel, send: async () => {} };
  return { isSupabaseConfigured: true, supabase: {
    channel: () => channel,
    removeChannel: () => {},
    rpc: async (_name: string, args: any) => {
      if (args.action !== 'create') return { data: { me: 'asha', polls: [], choices: [] }, error: null };
      // Same columns as group_plan('create') in 20261229000000_poll_actions.sql.
      mockRows.set(mockTrip, {
        id: mockTrip, name: args.title, currency: 'USD', created_by: mockViewer, trip_type: 'trip',
        parent_group_id: mockGroup, status: 'active', created_at: '2026-12-28T00:00:00Z', updated_at: '2026-12-28T00:00:00Z', route_stops: [],
      });
      return { data: { trip: mockTrip }, error: null };
    },
    from: () => ({
      select: () => ({ eq: (_col: string, id: string) => {
        const read = async () => {
          mockOnRead();
          return mockReadable
            ? { data: mockRows.get(id) ?? null, error: null }
            : { data: null, error: { message: 'offline' } };
        };
        return { maybeSingle: read, single: read };
      } }),
      update: (patch: any) => ({ eq: (_col: string, id: string) => {
        const apply = () => {
          mockWrites.push(patch);
          mockRows.set(id, { ...mockRows.get(id), ...patch });
          return { error: null, data: { id } };
        };
        return { then: (resolve: (v: any) => void) => resolve(apply()), eq: (_key: string, version: string) => ({ select: () => ({ maybeSingle: async () => mockRows.get(id)?.updated_at === version ? apply() : { data: null, error: null } }) }) };
      } }),
    }),
  } };
});

import { useGroupPollHistory } from '../src/features/trips/useGroupPollHistory';
import { useTripStore } from '../src/features/trips/useTripStore';
import { getTripRouteMeta, saveTripRouteMeta } from '../src/services/tripRouteService';

const panaji = { destination_location: 'Panaji', destination_latitude: 15.4909, destination_longitude: 73.8278 };
const fetchTrips = jest.fn(async () => {});

beforeEach(async () => {
  mockDisk.clear();
  mockRows.clear();
  mockWrites.length = 0;
  mockPush.mockClear();
  mockReadable = true;
  mockOnRead = () => {};
  mockAuth.user = { id: mockViewer };
  useTripStore.setState({ trips: [], activeTrip: null, fetchTrips });
  await saveTripRouteMeta(`pending_poll_${mockPoll}`, {
    ...panaji, route_stops: [{ id: 'stop', name: 'Panaji', latitude: 15.4909, longitude: 73.8278, order: 0 }],
  });
});

const route = { ...panaji, route_stops: [{ id: 'stop', name: 'Panaji', latitude: 15.4909, longitude: 73.8278, order: 0 }] };
const convert = (withDestination = true) => useGroupPollHistory(mockGroup, mockViewer, 'group')
  .submit('create', { poll: mockPoll, title: 'Goa weekend', roster: ['asha', 'ravi'] }, withDestination ? route : undefined);

test('a trip created from a poll keeps its name, type and currency when a destination is chosen', async () => {
  await convert();
  const expected = { name: 'Goa weekend', trip_type: 'trip', currency: 'USD', parent_group_id: mockGroup, ...panaji };
  expect(mockRows.get(mockTrip)).toMatchObject(expected);
  expect(mockRows.get(mockTrip).route_stops).toHaveLength(1);
  expect(useTripStore.getState().trips).toEqual([expect.objectContaining(expected)]);
  expect(mockPush).toHaveBeenCalledWith(`/trip/${mockTrip}`);
});

test('an unreadable trip is never replaced with placeholder details', async () => {
  mockReadable = false;
  await convert();
  expect(mockWrites).toEqual([]);
  expect(mockRows.get(mockTrip)).toMatchObject({ name: 'Goa weekend', trip_type: 'trip', currency: 'USD' });
  expect(useTripStore.getState().trips).toEqual([]);
  expect(await getTripRouteMeta(mockTrip)).toMatchObject(panaji);
  expect(mockPush).toHaveBeenCalledWith(`/trip/${mockTrip}`);
});

test('a cleared destination never revives a stale cached poll route', async () => {
  await convert(false);
  expect(mockWrites).toEqual([]);
  expect(await getTripRouteMeta(mockTrip)).toBeNull();
});

test('a trip read for one account is not saved into another', async () => {
  mockRows.set(mockTrip, { id: mockTrip, name: 'Goa weekend', trip_type: 'trip' });
  mockOnRead = () => { mockAuth.user = { id: mockGroup }; };
  expect(await useTripStore.getState().updateTrip(mockTrip, panaji)).toBeNull();
  expect(mockWrites).toEqual([]);
  expect(useTripStore.getState().trips).toEqual([]);
});
