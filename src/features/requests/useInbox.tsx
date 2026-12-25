import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import { AppStorage } from '../../lib/storage';
import {
  Action,
  applyOptimisticAction,
  Execute,
  readInbox,
  RequestItem,
} from './inbox';

const CACHE_KEY_PREFIX = '@splityourtrip_request_inbox_v1_';
const POLL_INTERVAL_MS = 60_000;
const DEFAULT_STALE_MS = 10_000;

export function useInboxData(viewer: string, execute: Execute) {
  const [items, setItems] = useState<RequestItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const itemsRef = useRef<RequestItem[]>([]);
  itemsRef.current = items;

  const seqRef = useRef(0);
  const hasLiveDataRef = useRef(false);
  const lastFetchedAtRef = useRef(0);
  const inFlightListRef = useRef<Promise<boolean> | null>(null);
  const inFlightActionRef = useRef(false);
  const alive = useRef(true);

  const persistCache = useCallback(
    async (nextItems: RequestItem[], syncedAt: number) => {
      if (!viewer) return;
      try {
        await AppStorage.setItem(
          `${CACHE_KEY_PREFIX}${viewer}`,
          JSON.stringify({ viewer, cachedAt: syncedAt, items: nextItems })
        );
      } catch {}
    },
    [viewer]
  );

  const runInternal = useCallback(
    async (
      action: Action = 'list',
      item?: RequestItem,
      opts?: { silent?: boolean; explicitRefresh?: boolean }
    ): Promise<boolean> => {
      if (!viewer) return false;

      if (action === 'list') {
        if (inFlightListRef.current) {
          return inFlightListRef.current;
        }
        const mySeq = ++seqRef.current;
        const silent = Boolean(opts?.silent && itemsRef.current.length > 0);
        const explicitRefresh = Boolean(opts?.explicitRefresh);

        if (explicitRefresh) {
          setRefreshing(true);
        } else if (!silent) {
          setLoading(true);
        }
        setSyncing(true);

        const promise = (async () => {
          try {
            const next = readInbox(await execute('list'), viewer);
            if (!alive.current || mySeq !== seqRef.current) return false;
            const now = Date.now();
            hasLiveDataRef.current = true;
            lastFetchedAtRef.current = now;
            setItems(next);
            setLastSyncedAt(now);
            setHydrated(true);
            setError(false);
            void persistCache(next, now);
            return true;
          } catch {
            if (alive.current && mySeq === seqRef.current) {
              setError(true);
              setHydrated(true);
            }
            return false;
          } finally {
            inFlightListRef.current = null;
            if (alive.current) {
              setLoading(false);
              setRefreshing(false);
              setSyncing(false);
            }
          }
        })();

        inFlightListRef.current = promise;
        return promise;
      }

      // Explicit mutation (yes, no, accept, decline, file, restore):
      // Never silently drop because a background list poll is in-flight!
      if (inFlightActionRef.current) return false;
      inFlightActionRef.current = true;

      const mySeq = ++seqRef.current;
      const previousItems = itemsRef.current;
      const optimistic = applyOptimisticAction(previousItems, action, item);
      setItems(optimistic);
      setActingId(item?.id || null);
      setLoading(true);

      try {
        const next = readInbox(await execute(action, item), viewer);
        if (!alive.current || mySeq !== seqRef.current) return false;
        const now = Date.now();
        hasLiveDataRef.current = true;
        lastFetchedAtRef.current = now;
        setItems(next);
        setLastSyncedAt(now);
        setError(false);
        void persistCache(next, now);
        return true;
      } catch {
        if (alive.current && mySeq === seqRef.current) {
          setItems(previousItems);
          setError(true);
        }
        return false;
      } finally {
        inFlightActionRef.current = false;
        if (alive.current) {
          setActingId(null);
          setLoading(false);
        }
      }
    },
    [viewer, execute, persistCache]
  );

  const run = useCallback(
    (action: Action = 'list', item?: RequestItem) =>
      runInternal(action, item, {
        explicitRefresh: action === 'list' && itemsRef.current.length > 0,
      }),
    [runInternal]
  );

  const refreshIfStale = useCallback(
    (maxAgeMs: number = DEFAULT_STALE_MS) => {
      if (!viewer) return Promise.resolve(false);
      if (Date.now() - lastFetchedAtRef.current < maxAgeMs) {
        return Promise.resolve(true);
      }
      return runInternal('list', undefined, { silent: true });
    },
    [viewer, runInternal]
  );

  const invalidate = useCallback(() => {
    lastFetchedAtRef.current = 0;
  }, []);

  useEffect(() => {
    alive.current = true;
    hasLiveDataRef.current = false;
    if (!viewer) {
      setItems([]);
      setHydrated(true);
      return () => {
        alive.current = false;
      };
    }

    // 1. Instant local cache hydration before network returns
    AppStorage.getItem(`${CACHE_KEY_PREFIX}${viewer}`)
      .then(raw => {
        if (!alive.current || hasLiveDataRef.current || !raw) {
          if (alive.current && !raw) setHydrated(true);
          return;
        }
        try {
          const parsed = JSON.parse(raw) as {
            viewer?: string;
            cachedAt?: number;
            items?: RequestItem[];
          };
          const cachedItems = readInbox(
            { viewer: parsed?.viewer, items: parsed?.items },
            viewer
          );
          if (alive.current && !hasLiveDataRef.current) {
            setItems(cachedItems);
            if (typeof parsed?.cachedAt === 'number') {
              setLastSyncedAt(parsed.cachedAt);
            }
            setHydrated(true);
            if (cachedItems.length > 0) {
              setLoading(false);
            }
          }
        } catch {
          if (alive.current) setHydrated(true);
        }
      })
      .catch(() => {
        if (alive.current) setHydrated(true);
      });

    // 2. Initial background fetch
    void runInternal('list', undefined, { silent: true });

    const refresh = () => {
      if (AppState.currentState === 'active') {
        void refreshIfStale(15_000);
      }
    };
    const timer = setInterval(refresh, POLL_INTERVAL_MS);
    const sub = AppState.addEventListener('change', refresh);

    return () => {
      alive.current = false;
      clearInterval(timer);
      sub.remove();
    };
  }, [viewer, runInternal, refreshIfStale]);

  const count = useMemo(
    () => items.filter(r => r.bucket === 'todo').length,
    [items]
  );

  return {
    items,
    loading,
    refreshing,
    syncing,
    hydrated,
    error,
    actingId,
    lastSyncedAt,
    run,
    refreshIfStale,
    invalidate,
    count,
  };
}

type Inbox = ReturnType<typeof useInboxData>;
const Context = createContext<Inbox | null>(null);
export const InboxProvider = Context.Provider;

export function useInbox() {
  const value = useContext(Context);
  if (!value) throw Error('Missing inbox provider');
  return value;
}
