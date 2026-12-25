import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const mockStorage = new Map<string, string>();
let mockInsertResult: { error: any } = { error: null };
const mockTripInsert = jest.fn(async () => mockInsertResult);
const mockLegacyMsgInsert = jest.fn(async () => ({ error: null }));
const mockFrom = jest.fn((table: string) => ({
  insert: table === 'trip_messages' ? mockTripInsert : mockLegacyMsgInsert,
}));

jest.mock('react-native', () => ({
  Platform: { OS: 'web' },
  AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));

jest.mock('../src/lib/storage', () => ({
  AppStorage: {
    getItem: jest.fn(async (k: string) => mockStorage.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStorage.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      mockStorage.delete(k);
    }),
  },
}));

jest.mock('../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'anon',
  supabase: {
    from: (...args: any[]) => (mockFrom as any)(...args),
  },
}));

jest.mock('../src/services/imageUpload', () => ({
  uploadImageToSupabase: jest.fn(async () => null),
  uploadAudioToSupabase: jest.fn(async () => null),
  uploadDocumentToSupabase: jest.fn(async () => null),
  uploadVideoToSupabase: jest.fn(async () => null),
}));

jest.mock('../src/services/pushNotificationService', () => ({
  sendPushNotificationToMembers: jest.fn(async () => undefined),
}));

import { activateAccount } from '../src/lib/accountScope';
import { chatOutbox } from '../src/services/chatOutboxService';

describe('chatOutboxService exponential backoff', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockStorage.clear();
    activateAccount('user-outbox');
  });

  afterEach(async () => {
    await chatOutbox.remove('msg-backoff-1');
    jest.useRealTimers();
  });

  test('backs off exponentially on network errors and stops timer once queue empties', async () => {
    mockInsertResult = { error: { message: 'Network request failed' } };

    await chatOutbox.enqueue({
      id: 'msg-backoff-1',
      tripId: 'trip-1',
      senderId: 'user-outbox',
      senderName: 'Alex',
      text: 'Hello offline',
      type: 'text',
      chatType: 'group',
      status: 'queued',
      createdAt: '2026-12-25T00:00:00Z',
      retryCount: 0,
    });

    // Initial enqueue attempt runs immediately (1 call)
    await Promise.resolve();
    await Promise.resolve();
    expect(mockTripInsert).toHaveBeenCalledTimes(1);

    // First retry fires at 4s (not 1s)
    await jest.advanceTimersByTimeAsync(3900);
    expect(mockTripInsert).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(200);
    expect(mockTripInsert).toHaveBeenCalledTimes(2);

    // Second retry backs off to 8s (nothing fires at 4s)
    await jest.advanceTimersByTimeAsync(4000);
    expect(mockTripInsert).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(4100);
    expect(mockTripInsert).toHaveBeenCalledTimes(3);

    // Once network succeeds, queue empties and no more retries fire
    mockInsertResult = { error: null };
    chatOutbox.retryNow('msg-backoff-1');
    await jest.advanceTimersByTimeAsync(100);
    expect(mockTripInsert).toHaveBeenCalledTimes(4);
    expect(chatOutbox.getQueue()).toHaveLength(0);

    await jest.advanceTimersByTimeAsync(60000);
    expect(mockTripInsert).toHaveBeenCalledTimes(4);
  });
});
