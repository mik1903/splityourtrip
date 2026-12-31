import { create } from 'zustand';
import { accountId, onAccountChange } from '../../lib/accountScope';
import { AppStorage } from '../../lib/storage';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';
import { useAuthStore } from '../auth/useAuthStore';
import { requestApi } from './api';
import {
  Action,
  applyOptimisticAction,
  readInbox,
  RequestItem,
} from './inbox';

const CACHE_KEY_PREFIX = '@splityourtrip_request_inbox_v1_';
const FETCH_THROTTLE_MS = 6000; // Matches useTripStore.fetchTrips 6s window

const fetchTimestamps: Record<string, number> = {};
const fetchInFlight: Record<string, Promise<boolean> | undefined> = {};
let requestSession = 0;
let activeRequestsChannel: ReturnType<typeof supabase.channel> | null = null;
let activeRequestsUserId: string | null = null;
let requestsChannelSubscribers = 0;
let realtimeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let actionInFlight = false;

export function getRequestsStorageKey(userId?: string | null): string | null {
  const id = userId || useAuthStore.getState().user?.id;
  if (!id) return null;
  return `${CACHE_KEY_PREFIX}${id}`;
}

function isRelevantMessagePayload(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  return (
    raw.includes('payment_request') ||
    raw.includes('payment_claim') ||
    raw.includes('payment_settlement') ||
    raw.includes('Trip settlement')
  );
}

interface RequestStoreState {
  items: RequestItem[];
  count: number;
  isLoading: boolean;
  isRefreshing: boolean;
  isSyncing: boolean;
  isHydrated: boolean;
  error: boolean;
  actingId: string | null;
  lastSyncedAt: number | null;
  activeUserId: string | null;

  clearRequestStore: () => void;
  invalidateRequests: (userId?: string) => void;
  initRequests: (userId?: string) => Promise<void>;
  fetchRequests: (userId?: string, forceRefresh?: boolean) => Promise<boolean>;
  performAction: (action: Exclude<Action, 'list'>, item: RequestItem) => Promise<boolean>;
  subscribeRequestsRealtime: (userId?: string) => () => void;
}

export const useRequestStore = create<RequestStoreState>((set, get) => {
  const persistCache = async (viewer: string, nextItems: RequestItem[], syncedAt: number) => {
    const key = getRequestsStorageKey(viewer);
    if (!key) return;
    try {
      await AppStorage.setItem(
        key,
        JSON.stringify({ viewer, cachedAt: syncedAt, items: nextItems })
      );
    } catch {}
  };

  return {
    items: [],
    count: 0,
    isLoading: false,
    isRefreshing: false,
    isSyncing: false,
    isHydrated: false,
    error: false,
    actingId: null,
    lastSyncedAt: null,
    activeUserId: null,

    clearRequestStore: () => {
      requestSession++;
      actionInFlight = false;
      Object.keys(fetchTimestamps).forEach(k => delete fetchTimestamps[k]);
      Object.keys(fetchInFlight).forEach(k => delete fetchInFlight[k]);
      if (realtimeDebounceTimer) {
        clearTimeout(realtimeDebounceTimer);
        realtimeDebounceTimer = null;
      }
      if (activeRequestsChannel) {
        supabase.removeChannel(activeRequestsChannel);
        activeRequestsChannel = null;
        activeRequestsUserId = null;
        requestsChannelSubscribers = 0;
      }
      set({
        items: [],
        count: 0,
        isLoading: false,
        isRefreshing: false,
        isSyncing: false,
        isHydrated: false,
        error: false,
        actingId: null,
        lastSyncedAt: null,
        activeUserId: null,
      });
    },

    invalidateRequests: (userId?: string) => {
      const targetUserId = userId || get().activeUserId || useAuthStore.getState().user?.id;
      if (targetUserId) {
        delete fetchTimestamps[targetUserId];
      }
    },

    initRequests: async (userId?: string) => {
      const targetUserId = userId || useAuthStore.getState().user?.id;
      if (!targetUserId) {
        set({ items: [], count: 0, isHydrated: true, isLoading: false, activeUserId: null });
        return;
      }

      const session = requestSession;
      if (get().activeUserId && get().activeUserId !== targetUserId) {
        set({
          items: [],
          count: 0,
          isHydrated: false,
          isLoading: true,
          error: false,
          lastSyncedAt: null,
          activeUserId: targetUserId,
        });
      } else if (!get().activeUserId) {
        set({ activeUserId: targetUserId });
      }

      // 1. Instant local cache hydration (same pattern as useTripStore.initTrips)
      const key = getRequestsStorageKey(targetUserId);
      if (key) {
        try {
          const raw = await AppStorage.getItem(key);
          if (
            session !== requestSession ||
            useAuthStore.getState().user?.id !== targetUserId
          ) {
            return;
          }
          if (raw) {
            const parsed = JSON.parse(raw) as {
              viewer?: string;
              cachedAt?: number;
              items?: RequestItem[];
            };
            const cachedItems = readInbox(
              { viewer: parsed?.viewer, items: parsed?.items },
              targetUserId
            );
            if (session === requestSession && get().items.length === 0) {
              set({
                items: cachedItems,
                count: cachedItems.filter(r => r.bucket === 'todo').length,
                lastSyncedAt: typeof parsed?.cachedAt === 'number' ? parsed.cachedAt : null,
                isHydrated: true,
                isLoading: false,
                activeUserId: targetUserId,
              });
            } else {
              set({ isHydrated: true, activeUserId: targetUserId });
            }
          } else {
            set({ isHydrated: true, activeUserId: targetUserId });
          }
        } catch {
          if (session === requestSession) {
            set({ isHydrated: true, activeUserId: targetUserId });
          }
        }
      }

      // 2. Sync once with cloud (respects 6s throttle & deduplication)
      get().fetchRequests(targetUserId, false).catch(() => {});
    },

    fetchRequests: async (userId?: string, forceRefresh = false): Promise<boolean> => {
      const authUserId = useAuthStore.getState().user?.id;
      if (userId && authUserId !== userId) return false;
      const targetUserId = userId || authUserId;
      if (!targetUserId) {
        set({ items: [], count: 0, isLoading: false, isRefreshing: false, isSyncing: false, isHydrated: true });
        return false;
      }

      const session = requestSession;
      const active = () =>
        session === requestSession && useAuthStore.getState().user?.id === targetUserId;

      if (get().activeUserId && get().activeUserId !== targetUserId) {
        set({
          items: [],
          count: 0,
          isLoading: true,
          isHydrated: false,
          error: false,
          activeUserId: targetUserId,
        });
      }

      // Throttle & in-flight deduplication BEFORE any await (prevents duplicate cache reads / RPCs)
      const now = Date.now();
      const lastFetch = fetchTimestamps[targetUserId] || 0;
      if (!forceRefresh && now - lastFetch < FETCH_THROTTLE_MS) {
        set({ isLoading: false, isRefreshing: false, isSyncing: false, isHydrated: true });
        return true;
      }

      const existingPromise = fetchInFlight[targetUserId];
      if (existingPromise) {
        if (forceRefresh) {
          set({ isRefreshing: get().items.length > 0 });
        }
        return existingPromise;
      }

      if (forceRefresh && get().items.length > 0) {
        set({ isRefreshing: true, isSyncing: true });
      } else if (get().items.length === 0) {
        set({ isLoading: true, isSyncing: true });
      } else {
        set({ isSyncing: true });
      }

      const execute = requestApi(targetUserId);
      const promise = (async (): Promise<boolean> => {
        fetchTimestamps[targetUserId] = Date.now();
        try {
          if (get().items.length === 0 && !get().isHydrated) {
            const key = getRequestsStorageKey(targetUserId);
            if (key) {
              try {
                const raw = await AppStorage.getItem(key);
                if (!active()) return false;
                if (raw) {
                  const parsed = JSON.parse(raw) as {
                    viewer?: string;
                    cachedAt?: number;
                    items?: RequestItem[];
                  };
                  const cachedItems = readInbox(
                    { viewer: parsed?.viewer, items: parsed?.items },
                    targetUserId
                  );
                  set({
                    items: cachedItems,
                    count: cachedItems.filter(r => r.bucket === 'todo').length,
                    lastSyncedAt: typeof parsed?.cachedAt === 'number' ? parsed.cachedAt : null,
                    isHydrated: true,
                    isLoading: false,
                    activeUserId: targetUserId,
                  });
                }
              } catch {}
            }
          }

          if (!isSupabaseConfigured) {
            set({ isLoading: false, isRefreshing: false, isSyncing: false, isHydrated: true });
            return false;
          }

          const next = readInbox(await execute('list'), targetUserId);
          if (!active()) return false;
          const syncedAt = Date.now();
          fetchTimestamps[targetUserId] = syncedAt;
          set({
            items: next,
            count: next.filter(r => r.bucket === 'todo').length,
            lastSyncedAt: syncedAt,
            isHydrated: true,
            isLoading: false,
            isRefreshing: false,
            isSyncing: false,
            error: false,
            activeUserId: targetUserId,
          });
          void persistCache(targetUserId, next, syncedAt);
          return true;
        } catch {
          if (active()) {
            set({
              error: true,
              isHydrated: true,
              isLoading: false,
              isRefreshing: false,
              isSyncing: false,
            });
          }
          return false;
        } finally {
          delete fetchInFlight[targetUserId];
        }
      })();

      fetchInFlight[targetUserId] = promise;
      return promise;
    },

    performAction: async (action, item): Promise<boolean> => {
      const targetUserId = useAuthStore.getState().user?.id;
      if (!targetUserId || actionInFlight) return false;

      actionInFlight = true;
      const session = ++requestSession;
      const previousItems = get().items;
      const optimistic = applyOptimisticAction(previousItems, action, item);

      set({
        items: optimistic,
        count: optimistic.filter(r => r.bucket === 'todo').length,
        actingId: item.id,
        isLoading: true,
        error: false,
      });

      try {
        const execute = requestApi(targetUserId);
        const next = readInbox(await execute(action, item), targetUserId);
        if (session !== requestSession || useAuthStore.getState().user?.id !== targetUserId) {
          return false;
        }
        const syncedAt = Date.now();
        fetchTimestamps[targetUserId] = syncedAt;
        set({
          items: next,
          count: next.filter(r => r.bucket === 'todo').length,
          lastSyncedAt: syncedAt,
          error: false,
          actingId: null,
          isLoading: false,
        });
        void persistCache(targetUserId, next, syncedAt);
        return true;
      } catch {
        if (session === requestSession && useAuthStore.getState().user?.id === targetUserId) {
          set({
            items: previousItems,
            count: previousItems.filter(r => r.bucket === 'todo').length,
            error: true,
            actingId: null,
            isLoading: false,
          });
        }
        return false;
      } finally {
        actionInFlight = false;
      }
    },

    subscribeRequestsRealtime: (userId?: string) => {
      if (!isSupabaseConfigured || !userId) return () => {};

      if (activeRequestsChannel && activeRequestsUserId === userId) {
        requestsChannelSubscribers++;
        return () => {
          requestsChannelSubscribers--;
          if (requestsChannelSubscribers <= 0) {
            requestsChannelSubscribers = 0;
            if (realtimeDebounceTimer) {
              clearTimeout(realtimeDebounceTimer);
              realtimeDebounceTimer = null;
            }
            if (activeRequestsChannel) {
              supabase.removeChannel(activeRequestsChannel);
              activeRequestsChannel = null;
              activeRequestsUserId = null;
            }
          }
        };
      }

      if (activeRequestsChannel) {
        supabase.removeChannel(activeRequestsChannel);
        activeRequestsChannel = null;
        activeRequestsUserId = null;
        requestsChannelSubscribers = 0;
      }

      activeRequestsUserId = userId;
      requestsChannelSubscribers = 1;

      const scheduleRefresh = () => {
        if (realtimeDebounceTimer) clearTimeout(realtimeDebounceTimer);
        realtimeDebounceTimer = setTimeout(() => {
          realtimeDebounceTimer = null;
          if (useAuthStore.getState().user?.id === userId) {
            void get().fetchRequests(userId, true);
          }
        }, 1200);
      };

      activeRequestsChannel = supabase
        .channel(`realtime:requests_dynamic:${userId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'trip_members' },
          () => {
            scheduleRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'trip_messages' },
          payload => {
            const raw = (payload.new as any)?.message;
            if (isRelevantMessagePayload(raw)) scheduleRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'trip_messages' },
          payload => {
            const raw = (payload.new as any)?.message;
            if (isRelevantMessagePayload(raw)) scheduleRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: 'DELETE', schema: 'public', table: 'trip_messages' },
          payload => {
            const oldId = (payload.old as any)?.id;
            if (!oldId || get().items.some(i => i.id === oldId)) {
              scheduleRefresh();
            }
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'trips' },
          () => {
            scheduleRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: 'DELETE', schema: 'public', table: 'trips' },
          () => {
            scheduleRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'expenses' },
          payload => {
            const exp = payload.new as any;
            if (exp?.category === 'settlement' && get().items.some(i => i.kind === 'settlement')) {
              scheduleRefresh();
            }
          }
        )
        .subscribe();

      return () => {
        requestsChannelSubscribers--;
        if (requestsChannelSubscribers <= 0) {
          requestsChannelSubscribers = 0;
          if (realtimeDebounceTimer) {
            clearTimeout(realtimeDebounceTimer);
            realtimeDebounceTimer = null;
          }
          if (activeRequestsChannel) {
            supabase.removeChannel(activeRequestsChannel);
            activeRequestsChannel = null;
            activeRequestsUserId = null;
          }
        }
      };
    },
  };
});

onAccountChange(() => {
  useRequestStore.getState().clearRequestStore();
});
