import { beforeEach, expect, jest, test } from '@jest/globals';
import { activateAccount } from '../src/lib/accountScope';
import { useTripStore, type TripMember } from '../src/features/trips/useTripStore';

const mockMemory = new Map<string, string>();
jest.mock('react-native', () => ({ Platform: { OS: 'android' }, Linking: {} }));
jest.mock('expo-location', () => ({}));
jest.mock('../src/lib/storage', () => ({ AppStorage: {
  getItem: async (key: string) => mockMemory.get(key) ?? null,
  setItem: async (key: string, value: string) => { mockMemory.set(key, value); },
} }));
jest.mock('../src/lib/supabase', () => ({ isSupabaseConfigured: false }));
jest.mock('../src/features/auth/useAuthStore', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'ravi' } }) },
}));
jest.mock('../src/features/contacts/useContactsStore', () => ({}));
jest.mock('../src/services/imageUpload', () => ({ persistLocalAttachment: async () => null }));
jest.mock('../src/services/chatOutboxService', () => ({ chatOutbox: { onMessageSent: jest.fn() } }));
jest.mock('../src/services/pushNotificationService', () => ({ sendPushNotificationToMembers: async () => {} }));

const members: TripMember[] = [
  { id: 'm-ravi', trip_id: 'trip', role: 'admin', display_name: 'Ravi', profile_id: 'ravi' },
  { id: 'm-asha', trip_id: 'trip', role: 'member', display_name: 'Asha', profile_id: 'asha' },
];
const initial = useTripStore.getState();
const open = (currency?: string) => useTripStore.setState({
  ...initial, members, expenses: [], sendMessage: async () => true,
  trips: [{ id: 'trip', name: 'Fictional trip', currency, created_by: 'ravi', created_at: '2026-12-28' }],
}, true);
const dinner = () => useTripStore.getState().addExpense({
  tripId: 'trip', amountPaise: 6000, description: 'Dinner', paidByMemberId: 'm-ravi', paymentMode: 'cash',
  splitType: 'equal', participantMemberIds: ['m-ravi', 'm-asha'], userId: 'ravi',
});

beforeEach(() => {
  activateAccount('ravi');
  mockMemory.clear();
});

test.each([['USD', 'USD'], ['EUR', 'EUR'], ['INR', 'INR'], [undefined, 'INR']])(
  'a bill in a %s trip is stored as %s without changing the amount', async (tripCurrency, expected) => {
    open(tripCurrency);
    expect(await dinner()).toBe(true);
    const [bill] = useTripStore.getState().expenses;
    expect(bill).toMatchObject({ amount: 6000, currency: expected });
    const cached = JSON.parse(mockMemory.get('@splityourtrip_local_details_trip')!);
    expect(cached.expenses[0]).toMatchObject({ amount: 6000, currency: expected });
    expect(useTripStore.getState().balances.map(b => b.net_balance)).toEqual([3000, -3000]);
  });
