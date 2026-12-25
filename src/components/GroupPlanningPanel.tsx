import React, { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { supabase } from '../lib/supabase';
import { findMyMember, useTripStore } from '../features/trips/useTripStore';
import { useAuthStore } from '../features/auth/useAuthStore';
import { ledgerKind } from '../services/tripIdentity';
import GroupPlanner from './GroupPlanner';

type Props = {
  onPosted?: (data?: unknown) => void;
  id: string;
  compose?: boolean;
  close?: () => void;
  back?: () => void;
};

export default function GroupPlanningPanel({ id, compose, close, back, onPosted }: Props) {
  const router = useRouter();
  const { user, profile } = useAuthStore();
  const { trips, activeTrip, members, fetchTrips, loadTripDetails } = useTripStore();

  const ledger =
    trips.find(t => t.id === id) || (activeTrip?.id === id ? activeTrip : undefined);
  const kind = ledger ? ledgerKind(ledger) : 'group';
  const isPollLedger = kind === 'group' || kind === 'trip';
  const allowTripPoll = kind === 'group';

  const people = members.filter(m => m.trip_id === id && (!m.status || m.status === 'accepted'));
  const mine = findMyMember(people, user?.id, profile?.phone_number);

  const request = useCallback(
    async (action: string, params: Record<string, unknown>) => {
      if (!user?.id) throw new Error('Sign in to plan');
      // Attendance is authorized by the server. Don't block posting on history hydration.
      if (action === 'list' && !close) void loadTripDetails(id, true).catch(() => {});
      const { data, error } = await supabase.rpc('group_poll_plan', {
        g: id,
        action,
        ...params,
      });
      if (error || !data || useAuthStore.getState().user?.id !== user.id) {
        throw new Error(error?.message || 'Sync failed');
      }
      if (action === 'create') await fetchTrips(user.id, true);
      return data;
    },
    [id, user?.id, loadTripDetails, fetchTrips, close]
  );

  const open = useCallback(
    (trip: string, info = false) => {
      close?.();
      if (info) router.push({ pathname: '/trip/[id]/info', params: { id: trip, tab: 'members' } });
      else if (!close || id !== trip) router.push(`/trip/${trip}`);
    },
    [router, close, id]
  );

  return (
    <GroupPlanner
      key={id + user?.id}
      id={id}
      active={Boolean(ledger && isPollLedger && (ledger.status ?? 'active') === 'active')}
      allowTripPoll={allowTripPoll}
      people={people}
      myId={mine?.id}
      trips={trips}
      request={request}
      open={open}
      onPosted={onPosted}
      compose={compose}
      close={close}
      back={back}
    />
  );
}
