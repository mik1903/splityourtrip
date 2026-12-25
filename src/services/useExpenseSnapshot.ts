import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useTripStore } from '../features/trips/useTripStore';
import { useContactsStore } from '../features/contacts/useContactsStore';
import { useAuthStore } from '../features/auth/useAuthStore';
import { ExpenseSnapshot, readExpenseSnapshot } from './expenseAggregator';
import { getUserCurrencyPreference } from './currency';

export function useExpenseSnapshot() {
  const userId = useAuthStore(s => s.user?.id);
  const { trips, expenses, members, tripDetailsRevision, isHydrated } = useTripStore();
  const scope = JSON.stringify([userId, ...trips.map(t => t.id).sort()]);
  const [snapshot, setSnapshot] = useState<{ scope: string; data: ExpenseSnapshot; complete: boolean }>();
  const [sync, setSync] = useState<{ scope: string; ok: boolean }>();
  const [refreshing, setRefreshing] = useState(false);
  const [userCurrency, setCurrency] = useState('INR');
  const readId = useRef(0);
  const syncId = useRef(0);

  const read = useCallback(async () => {
    const id = ++readId.current;
    const result = await readExpenseSnapshot(useTripStore.getState().trips);
    if (id === readId.current) setSnapshot({ scope, ...result });
  }, [scope]);

  // Store revisions only reload local details. They must never start another sync.
  useEffect(() => {
    read().catch(() => setSync({ scope, ok: false }));
    return () => { readId.current++; };
  }, [read, trips, members, expenses, tripDetailsRevision, scope]);

  const refresh = useCallback(async (manual: boolean) => {
    const id = ++syncId.current;
    setRefreshing(manual);
    setSync(undefined);
    try {
      const store = useTripStore.getState();
      if (manual) await store.fetchTrips(undefined, true);
      if (id !== syncId.current) return;
      const ids = useTripStore.getState().trips.map(t => t.id);
      const ok = await store.prefetchAllTripDetails(ids, manual);
      if (id !== syncId.current) return;
      await read();
      if (id === syncId.current) setSync({ scope, ok });
    } catch {
      if (id === syncId.current) setSync({ scope, ok: false });
    } finally {
      if (id === syncId.current) setRefreshing(false);
    }
  }, [read, scope]);

  useFocusEffect(useCallback(() => {
    void refresh(false);
    getUserCurrencyPreference().then(setCurrency).catch(() => {});
    if (userId) useContactsStore.getState().fetchFriendsSummary(userId).catch(() => {});
    return () => { syncId.current++; };
  }, [refresh, userId]));

  const current = snapshot?.scope === scope ? snapshot : undefined;
  const loading = !current || (!isHydrated && !trips.length);
  const notice = sync?.scope !== scope || loading
    ? 'Updating expenses… Totals may change.'
    : !sync.ok || !current?.complete
      ? 'Showing saved expenses. Totals may be incomplete. Tap to retry.'
      : '';
  return { data: current?.data ?? {}, loading, notice, refreshing, userCurrency,
    onRefresh: () => refresh(true) };
}
