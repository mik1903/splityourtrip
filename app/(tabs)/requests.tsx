import React, { useCallback, useEffect, useRef } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import RequestList from '../../src/features/requests/RequestList';
import { useInbox } from '../../src/features/requests/useInbox';
import { useTripStore } from '../../src/features/trips/useTripStore';

export default function Requests() {
  const inbox = useInbox();
  const router = useRouter();
  const tripDetailsRevision = useTripStore(s => s.tripDetailsRevision);
  const lastSeenRevision = useRef(tripDetailsRevision);

  useEffect(() => {
    if (tripDetailsRevision !== lastSeenRevision.current) {
      lastSeenRevision.current = tripDetailsRevision;
      inbox.invalidate();
    }
  }, [tripDetailsRevision, inbox.invalidate]);

  useFocusEffect(
    useCallback(() => {
      void inbox.refreshIfStale(8000);
    }, [inbox.refreshIfStale])
  );

  return (
    <RequestList
      inbox={inbox}
      open={url => {
        inbox.invalidate();
        router.push(url);
      }}
    />
  );
}
