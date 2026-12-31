import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { supabase } from '../../lib/supabase';
import { AppStorage } from '../../lib/storage';
import { useAuthStore } from '../auth/useAuthStore';
import { useTripStore } from './useTripStore';
import {
  removePollLocationMeta,
  savePollLocationMeta,
  saveTripRouteMeta,
  type SavedLocationMeta,
  type TripRouteMeta,
} from '../../services/tripRouteService';
import type { ChatPoll, GroupPollHistoryPayload } from './groupPollUtils';
import {
  applyOptimisticPollVote,
  extractPollLocation,
  isLedgerTypeRejectionError,
  isMissingRpcError,
  planToChatPolls,
  pollsToTripMessages,
} from './groupPollUtils';

const pollCacheKey = (groupId: string) => `@splityourtrip_poll_history_${groupId}`;

export function useGroupPollHistory(
  group: string | undefined,
  viewer?: string,
  ledgerType?: string
) {
  const router = useRouter();
  const [history, setHistory] = useState<GroupPollHistoryPayload>();
  const [failed, setFailed] = useState(false);

  const historyRef = useRef<GroupPollHistoryPayload | undefined>(history);
  historyRef.current = history;

  const generation = useRef(0);
  const lastRefreshAt = useRef(0);
  const focused = useRef(false);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

  const current = useCallback(
    () =>
      focused.current &&
      Boolean(group) &&
      Boolean(viewer) &&
      useAuthStore.getState().user?.id === viewer,
    [group, viewer]
  );

  const commitHistory = useCallback((next: GroupPollHistoryPayload | undefined) => {
    if (!next) {
      historyRef.current = undefined;
      setHistory(undefined);
      return;
    }
    const prev = historyRef.current;
    if (
      prev &&
      prev.group === next.group &&
      prev.viewer === next.viewer &&
      prev.me === next.me &&
      JSON.stringify(prev.items) === JSON.stringify(next.items)
    ) {
      return;
    }
    historyRef.current = next;
    setHistory(next);
    if (next.group && next.viewer) {
      AppStorage.setItem(pollCacheKey(next.group), JSON.stringify(next)).catch(() => {});
    }
  }, []);

  // Reset in-memory state when switching groups or accounts so polls never bleed across chats.
  useEffect(() => {
    setHistory(prev =>
      prev && prev.group === group && prev.viewer === viewer ? prev : undefined
    );
    setFailed(false);

    if (!group || !viewer) return;
    let cancelled = false;
    AppStorage.getItem(pollCacheKey(group))
      .then(raw => {
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as Partial<GroupPollHistoryPayload>;
        if (
          parsed?.group === group &&
          parsed?.viewer === viewer &&
          typeof parsed?.me === 'string' &&
          Array.isArray(parsed?.items)
        ) {
          setHistory(prev =>
            prev && prev.group === group && prev.viewer === viewer
              ? prev
              : (parsed as GroupPollHistoryPayload)
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [group, viewer]);

  const broadcastPollUpdate = useCallback(() => {
    if (!group) return;
    const ch = channelRef.current;
    if (ch) {
      ch.send({
        type: 'broadcast',
        event: 'poll_updated',
        payload: { tripId: group },
      }).catch(() => {});
    }
  }, [group]);

  const refreshInternal = useCallback(async (force = false) => {
    if (!current() || !group || !viewer) return;
    const now = Date.now();
    if (!force && now - lastRefreshAt.current < 5000) return;
    lastRefreshAt.current = now;
    const version = ++generation.current;
    const { data, error } = await supabase.rpc('group_poll_history', { g: group });
    if (version !== generation.current || !current()) return;

    if (!error && data?.me && data.group === group && Array.isArray(data.items)) {
      const normalized = (data.items as any[]).map(raw => ({
        ...raw,
        closed: Boolean(raw.closed),
        location: extractPollLocation(raw),
      })) as ChatPoll[];
      setFailed(false);
      commitHistory({ group, me: data.me, items: normalized, viewer });
      return;
    }

    // Fallback to `group_poll_plan('list')` when `group_poll_history` is not deployed yet.
    if (isMissingRpcError(error, 'group_poll_history')) {
      const fallback = await supabase.rpc('group_poll_plan', { g: group, action: 'list' });
      if (version !== generation.current || !current()) return;
      if (!fallback.error && fallback.data?.me) {
        const items = planToChatPolls(
          fallback.data,
          historyRef.current?.group === group ? historyRef.current.items : [],
          true
        );
        setFailed(false);
        commitHistory({ group, me: fallback.data.me, items, viewer });
        return;
      }
      if (
        ledgerType === 'trip' &&
        isLedgerTypeRejectionError(fallback.error) &&
        !(historyRef.current?.group === group && historyRef.current.items.length > 0)
      ) {
        setFailed(false);
        return;
      }
    } else if (
      ledgerType === 'trip' &&
      isLedgerTypeRejectionError(error) &&
      !(historyRef.current?.group === group && historyRef.current.items.length > 0)
    ) {
      // Trip chat on a backend without the trip-poll migration yet: keep chat clean unless user creates a poll.
      setFailed(false);
      return;
    }

    if (error?.code === 'P0002' || error?.code === '42501') {
      commitHistory(undefined);
    }
    setFailed(true);
  }, [current, group, viewer, ledgerType, commitHistory]);

  const refresh = useCallback(() => refreshInternal(true), [refreshInternal]);

  useFocusEffect(
    useCallback(() => {
      if (!group || !viewer) return;
      focused.current = true;
      void refreshInternal(false);

      let hasSubscribedOnce = false;
      const ch = supabase
        .channel(`realtime:trip_polls:${group.toLowerCase()}`)
        .on('broadcast', { event: 'poll_updated' }, () => {
          void refreshInternal(true);
        })
        .subscribe(status => {
          if (status === 'SUBSCRIBED') {
            if (hasSubscribedOnce) {
              void refreshInternal(true);
            }
            hasSubscribedOnce = true;
          }
        });
      channelRef.current = ch;

      const sub = AppState.addEventListener('change', state => {
        if (state === 'active') void refreshInternal(false);
      });

      return () => {
        focused.current = false;
        generation.current++;
        sub.remove();
        channelRef.current = null;
        supabase.removeChannel(ch);
      };
    }, [group, viewer, refreshInternal])
  );

  const applyPlanResponse = useCallback(
    (data: any) => {
      if (!group || !viewer || !data || typeof data.me !== 'string') return;
      const existing =
        historyRef.current?.group === group && historyRef.current?.viewer === viewer
          ? historyRef.current.items
          : [];
      const items = planToChatPolls(data, existing, true);
      setFailed(false);
      commitHistory({ group, me: data.me, items, viewer });
    },
    [group, viewer, commitHistory]
  );

  const onPosted = useCallback(
    (planData?: unknown) => {
      if (planData) {
        applyPlanResponse(planData);
      }
      broadcastPollUpdate();
      void refresh();
    },
    [applyPlanResponse, broadcastPollUpdate, refresh]
  );

  const submit = useCallback(
    async (
      action: string,
      params: Record<string, unknown>,
      route?: TripRouteMeta,
      pollLocationUpdate?: SavedLocationMeta | null
    ) => {
      if (!current() || !group || !viewer) throw Error('Account changed');
      const snapshot = historyRef.current;
      // Do not optimistically remove a poll during delete_poll before the server confirms it,
      // otherwise an error causes the card to unmount and lose its error alert.
      if (
        action !== 'delete_poll' &&
        snapshot &&
        snapshot.group === group &&
        snapshot.viewer === viewer
      ) {
        commitHistory({
          ...snapshot,
          items: applyOptimisticPollVote(snapshot.items, snapshot.me, action, params),
        });
      }

      const { data, error } = await supabase.rpc('group_poll_plan', {
        g: group,
        action,
        ...params,
      });

      if (!current()) return;
      if (error || !data) {
        if (
          action !== 'delete_poll' &&
          snapshot &&
          snapshot.group === group &&
          snapshot.viewer === viewer
        ) {
          commitHistory(snapshot);
        }
        throw new Error(error?.message || 'Could not update poll');
      }

      if (action === 'delete_poll' && typeof params.poll === 'string') {
        await removePollLocationMeta(params.poll);
        if (snapshot && snapshot.group === group && snapshot.viewer === viewer) {
          commitHistory({
            ...snapshot,
            items: applyOptimisticPollVote(snapshot.items, snapshot.me, action, params),
          });
        }
        applyPlanResponse(data);
        broadcastPollUpdate();
        void refresh();
        return;
      }

      if (action === 'edit_poll' && typeof params.poll === 'string' && pollLocationUpdate !== undefined) {
        if (pollLocationUpdate) {
          await savePollLocationMeta(params.poll, pollLocationUpdate);
          const locRes = await supabase.rpc('set_poll_location', {
            g: group,
            poll: params.poll,
            loc_name: pollLocationUpdate.name,
            loc_lat: pollLocationUpdate.latitude,
            loc_lng: pollLocationUpdate.longitude,
          });
          if (locRes.error && !isMissingRpcError(locRes.error, 'set_poll_location')) {
            // Local storage still preserves the location cleanly if offline/unmigrated
          }
        } else {
          await removePollLocationMeta(params.poll);
          const locRes = await supabase.rpc('set_poll_location', {
            g: group,
            poll: params.poll,
            loc_name: null,
            loc_lat: null,
            loc_lng: null,
          });
          if (locRes.error && !isMissingRpcError(locRes.error, 'set_poll_location')) {
            // Local storage removal still applies
          }
        }
      }

      if (action === 'create' && data.trip) {
        broadcastPollUpdate();
        void refresh();
        await useTripStore.getState().fetchTrips(viewer, true);
        // Only apply this submission's destination. A failed attempt must not
        // revive a removed location or patch a placeholder trip.
        if (current() && route) {
          const {route_stops, ...destination} = route;
          // updateTrip reads the actual recently-created row when it is not cached.
          const updated = await useTripStore.getState().updateTrip(data.trip, destination);
          if (current() && !updated) {
            await saveTripRouteMeta(data.trip, route);
            if (current()) Alert.alert('Trip created', 'Destination saved on this device. Check the route after reconnecting.');
          } else if (current() && route_stops?.[0]) {
            await useTripStore.getState().changeRoute(data.trip, {append:route_stops[0]})
              .catch(() => { if (current()) Alert.alert('Trip created', 'Could not save the route stop. Check the route before adding it again.'); });
          }
        }
        if (current()) router.push(`/trip/${data.trip}`);
        return;
      }

      applyPlanResponse(data);
      broadcastPollUpdate();
      void refresh();
    },
    [current, group, viewer, commitHistory, applyPlanResponse, broadcastPollUpdate, refresh, router]
  );

  const messages = useMemo(() => {
    if (!group || !history || history.group !== group || history.viewer !== viewer) return [];
    return pollsToTripMessages(group, history.items);
  }, [group, viewer, history]);

  const byId = useMemo(() => {
    if (!history || history.group !== group || history.viewer !== viewer) {
      return new Map<string, ChatPoll>();
    }
    return new Map<string, ChatPoll>(
      history.items.map(poll => ['group-poll:' + poll.id, poll])
    );
  }, [group, viewer, history]);

  return {
    messages,
    byId,
    me: history?.me,
    refresh,
    onPosted,
    submit,
    failed: Boolean(group) && failed,
  };
}
