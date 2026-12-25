import React, { useCallback, useEffect, useRef } from 'react';
import { InteractionManager } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import RequestList from '../../src/features/requests/RequestList';
import { useAuthStore } from '../../src/features/auth/useAuthStore';
import { useRequestStore } from '../../src/features/requests/useRequestStore';

export default function Requests() {
  const router = useRouter();
  const userId = useAuthStore(s => s.user?.id);
  const initRequests = useRequestStore(s => s.initRequests);
  const fetchRequests = useRequestStore(s => s.fetchRequests);
  const invalidateRequests = useRequestStore(s => s.invalidateRequests);
  const subscribeRequestsRealtime = useRequestStore(s => s.subscribeRequestsRealtime);
  const lastFetchRef = useRef<number>(0);

  // Instant local hydration on mount / account change (mirrors Expense tab)
  useEffect(() => {
    void initRequests(userId);
  }, [userId, initRequests]);

  // Focus sync + realtime subscription without polling intervals (mirrors Expense tab)
  useFocusEffect(
    useCallback(() => {
      const unsubscribe = subscribeRequestsRealtime(userId);
      let task: { cancel: () => void } | null = null;

      if (Date.now() - lastFetchRef.current > 4000) {
        lastFetchRef.current = Date.now();
        task = InteractionManager.runAfterInteractions(() => {
          void fetchRequests(userId);
        });
      }

      return () => {
        task?.cancel();
        unsubscribe();
      };
    }, [userId, fetchRequests, subscribeRequestsRealtime])
  );

  return (
    <RequestList
      open={url => {
        lastFetchRef.current = 0;
        invalidateRequests(userId);
        router.push(url);
      }}
    />
  );
}
