import React, { createContext, useCallback } from 'react';
import { Action, Execute, RequestItem } from './inbox';
import { useRequestStore } from './useRequestStore';

/**
 * Store-backed adapter retained for backwards compatibility.
 * Uses Zustand (`useRequestStore`) + Supabase Realtime with zero interval polling.
 */
export function useInboxData(_viewer: string, _execute?: Execute) {
  return useInbox();
}

const Context = createContext<null>(null);
export function InboxProvider({
  children,
}: {
  value?: unknown;
  children: React.ReactNode;
}) {
  return <Context.Provider value={null}>{children}</Context.Provider>;
}

export function useInbox() {
  const items = useRequestStore(s => s.items);
  const count = useRequestStore(s => s.count);
  const loading = useRequestStore(s => s.isLoading);
  const refreshing = useRequestStore(s => s.isRefreshing);
  const syncing = useRequestStore(s => s.isSyncing);
  const hydrated = useRequestStore(s => s.isHydrated);
  const error = useRequestStore(s => s.error);
  const actingId = useRequestStore(s => s.actingId);
  const lastSyncedAt = useRequestStore(s => s.lastSyncedAt);
  const activeUserId = useRequestStore(s => s.activeUserId);
  const fetchRequests = useRequestStore(s => s.fetchRequests);
  const performAction = useRequestStore(s => s.performAction);
  const invalidateRequests = useRequestStore(s => s.invalidateRequests);

  const run = useCallback(
    (action: Action = 'list', item?: RequestItem) => {
      if (action === 'list') {
        return fetchRequests(activeUserId || undefined, true);
      }
      if (!item) return Promise.resolve(false);
      return performAction(action, item);
    },
    [activeUserId, fetchRequests, performAction]
  );

  const refreshIfStale = useCallback(
    (_maxAgeMs?: number) => fetchRequests(activeUserId || undefined, false),
    [activeUserId, fetchRequests]
  );

  const invalidate = useCallback(
    () => invalidateRequests(activeUserId || undefined),
    [activeUserId, invalidateRequests]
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
