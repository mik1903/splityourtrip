import { beforeEach, expect, jest, test } from '@jest/globals';
import { Alert, Linking } from 'react-native';
import { activateAccount } from '../src/lib/accountScope';
import { useUpiPaymentStore, type PendingUpiPayment } from '../src/features/settlements/useUpiPaymentStore';

const mockExpense = jest.fn(async (_row: Record<string,unknown>) => true);
const mockMessage = jest.fn(async (..._args: unknown[]) => true);
const mockUpload = jest.fn(async () => 'https://fixture.invalid/proof.jpg');
const mockRecord = jest.fn(async () => ({ error: null }));
const mockNotify = jest.fn();
const mockStorage = new Map<string, string>();
let mockUser = 'alex';
type AuthState = { user: { id: string } };
const mockAuthListeners = new Set<(next: AuthState, previous: AuthState) => void>();
let mockId = 0;
type MockTrip = { id: string; trip_type: string; currency?: string };
let mockTrips: MockTrip[] = [];
let mockExpenses: { trip_id: string; currency?: string }[] = [];
jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: jest.fn() }) },
  Linking: { canOpenURL: async () => true, openURL: jest.fn() }, Alert: { alert: jest.fn() },
}));
jest.mock('../src/lib/storage', () => ({ AppStorage: {
  getItem: async (key: string) => mockStorage.get(key) ?? null,
  setItem: async (key: string, value: string) => { mockStorage.set(key, value); },
  removeItem: async (key: string) => { mockStorage.delete(key); },
} }));
jest.mock('../src/lib/supabase', () => ({
  isSupabaseConfigured: true, supabase: { from: () => ({ insert: () => mockRecord() }) },
}));
jest.mock('../src/features/trips/useTripStore', () => ({
  isValidUUID: (value: string) => value.startsWith('uuid-'),
  generateUUID: () => 'uuid-' + ++mockId,
  useTripStore: { getState: () => ({
    addExpense: mockExpense, sendMessage: mockMessage, loadTripDetails: async () => {}, fetchTrips: async () => {},
    trips: mockTrips, activeTrip: null, expenses: mockExpenses,
  }) },
}));
jest.mock('../src/features/auth/useAuthStore', () => ({ useAuthStore: {
  getState: () => ({ user: { id: mockUser } }),
  subscribe: (listener: (next: AuthState, previous: AuthState) => void) => mockAuthListeners.add(listener),
} }));
jest.mock('../src/features/contacts/useContactsStore', () => ({ useContactsStore: { getState: () => ({ fetchFriendsSummary: async () => {} }) } }));
jest.mock('../src/features/notifications/useNotificationStore', () => ({ useNotificationStore: { getState: () => ({ addNotification: mockNotify }) } }));
jest.mock('../src/services/imageUpload', () => ({ uploadImageToSupabase: () => mockUpload() }));

const state = useUpiPaymentStore.getState;
const pending = (): PendingUpiPayment => ({
  id: 'uuid-pending', tripId: 'uuid-trip', initiatedAt: Date.now(), amountPaise: 10101,
  fromMemberId: 'a', toMemberId: 'b', receiverName: 'Bea',
});
beforeEach(() => {
  mockUser = 'alex';
  activateAccount('alex');
  mockStorage.clear();
  mockTrips = [{ id: 'uuid-trip', trip_type: 'group' }];
  mockExpenses = [];
  jest.clearAllMocks();
  useUpiPaymentStore.setState({ pendingPayment: pending(), showConfirmModal: true, isSubmitting: false });
});

test('a rapid second confirmation cannot post a second payment', async () => {
  const results = await Promise.all([state().confirmAndSettle(), state().confirmAndSettle()]);
  expect(results.sort()).toEqual([false, true]);
  expect(mockExpense).toHaveBeenCalledTimes(1);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockMessage).toHaveBeenCalledTimes(1);
  expect(mockNotify).toHaveBeenCalledTimes(1);
  expect(state().pendingPayment).toBeNull();
});

test('an old proof upload cannot post into or clear a newly signed-in account', async () => {
  let complete!: (url: string) => void;
  mockUpload.mockImplementationOnce(() => new Promise<string>(resolve => { complete = resolve; }));
  const result = state().confirmAndSettle('file:///fixture.png');
  expect(mockUpload).toHaveBeenCalledTimes(1);
  mockUser = 'cal';
  activateAccount('cal');
  const next = { ...pending(), id: 'uuid-new' };
  useUpiPaymentStore.setState({ pendingPayment: next, showConfirmModal: true, isSubmitting: false });
  complete('https://fixture.invalid/old.jpg');
  expect(await result).toBe(false);
  expect(mockExpense).not.toHaveBeenCalled();
  expect(mockMessage).not.toHaveBeenCalled();
  expect(state().pendingPayment).toEqual(next);
});

test('a refused write can be retried with the same bill ID', async () => {
  mockExpense.mockResolvedValueOnce(false);
  expect(await state().confirmAndSettle()).toBe(false);
  expect(mockRecord).not.toHaveBeenCalled();
  expect(mockMessage).not.toHaveBeenCalled();
  expect(state().isSubmitting).toBe(false);
  expect(await state().confirmAndSettle()).toBe(true);
  expect(mockExpense.mock.calls.map(([row]) => row.expenseId)).toEqual(['uuid-pending', 'uuid-pending']);
});

test('an old dialog cannot confirm a replacement payment or attach its proof', async () => {
  expect(await state().confirmAndSettle('file:///old.png', 'uuid-other')).toBe(false);
  expect(mockUpload).not.toHaveBeenCalled();
  expect(mockExpense).not.toHaveBeenCalled();
  expect(state().pendingPayment?.id).toBe('uuid-pending');
});

test('switching during a save cannot release notifications or clear a newer pending payment', async () => {
  let complete!: (value: boolean) => void;
  mockExpense.mockImplementationOnce(() => new Promise<boolean>(resolve => { complete = resolve; }));
  const result = state().confirmAndSettle();
  const next = { ...pending(), id: 'uuid-next' };
  activateAccount('other');
  activateAccount('alex');
  useUpiPaymentStore.setState({ pendingPayment: next, isSubmitting: false });
  complete(true);
  expect(await result).toBe(false);
  expect(state().pendingPayment).toEqual(next);
  expect(mockNotify).not.toHaveBeenCalled();
  expect(mockRecord).not.toHaveBeenCalled();
  expect(mockMessage).not.toHaveBeenCalled();
});

test('restoring an account before the auth profile is ready preserves its own pending payment', async () => {
  const key = '@splityourtrip_pending_upi_payment';
  const next = { ...pending(), id: 'uuid-next', ownerId: 'bea' };
  state().initUpiListener();
  await Promise.resolve();
  mockStorage.set(key, JSON.stringify(next));
  activateAccount('bea');
  await Promise.resolve();
  expect(state().pendingPayment).toBeNull();
  expect(mockStorage.get(key)).toBe(JSON.stringify(next));
  mockUser = 'bea';
  for (const listener of mockAuthListeners) listener({ user: { id: 'bea' } }, { user: { id: 'alex' } });
  await Promise.resolve();
  expect(state().pendingPayment).toEqual(next);
  expect(state().showConfirmModal).toBe(true);
  expect(mockExpense).not.toHaveBeenCalled();
});

test('a UPI payment started from a request keeps its link through to the settlement card', async () => {
  useUpiPaymentStore.setState({ pendingPayment: null, showConfirmModal: false });
  await state().startUpiPayment({
    amountPaise: 30000, receiverName: 'Bea', fromMemberId: 'a', toMemberId: 'b', tripId: 'uuid-trip', requestId: 'uuid-request',
  });
  expect(await state().confirmAndSettle()).toBe(true);
  expect(JSON.parse(String(mockMessage.mock.calls[0][3]))).toMatchObject({
    type: 'payment_settlement', status: 'accepted', requestId: 'uuid-request',
  });
});

const debt = {
  tripId: 'uuid-trip', amountPaise: 3000, fromMemberId: 'asha', toMemberId: 'ravi', receiverName: 'Ravi',
};
const startFresh = () => {
  useUpiPaymentStore.setState({ pendingPayment: null, showConfirmModal: false });
  return state().startUpiPayment(debt);
};

test.each([
  ['the trip is in USD', () => { mockTrips[0].currency = 'USD'; }],
  ['a bill in an INR trip is in USD', () => { mockExpenses = [{ trip_id: 'uuid-trip', currency: 'USD' }]; }],
  ['the trip is not loaded', () => { mockTrips = []; }],
])('UPI is refused before any payment starts when %s', async (_case, arrange) => {
  arrange();
  expect(await startFresh()).toBe(false);
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(state().pendingPayment).toBeNull();
  expect(mockStorage.size).toBe(0);
});

test.each(['INR', undefined])('a rupee debt (%s) still opens UPI for the exact amount', async currency => {
  mockTrips[0].currency = currency;
  mockExpenses = [{ trip_id: 'uuid-trip', currency }, { trip_id: 'uuid-other', currency: 'USD' }];
  expect(await startFresh()).toBe(true);
  const url = String(jest.mocked(Linking.openURL).mock.calls[0][0]);
  expect(url).toContain('am=30.00&cu=INR');
  expect(state().pendingPayment).toMatchObject({ amountPaise: 3000, currency: 'INR' });
  expect(Alert.alert).not.toHaveBeenCalled();
});
