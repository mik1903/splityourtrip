import type { Trip, TripMember } from '../types/database';

// Universal helper to reliably find the active user's TripMember row without assuming admin
export function findMyMember(
  members: TripMember[],
  userId?: string | null,
  userPhone?: string | null
): TripMember | undefined {
  if (!members || members.length === 0) return undefined;

  // 1. Strict match by Supabase auth ID / profile ID
  if (userId) {
    const byProfile = members.find(
      m => (m.profile_id && m.profile_id === userId) || (m.user_id && m.user_id === userId)
    );
    if (byProfile) return byProfile;
  }

  // 2. Strict match by user's phone number
  const cleanPhone = userPhone ? normalizePhone(userPhone) : '';
  if (cleanPhone && cleanPhone.length >= 6) {
    const byPhone = members.find(m => {
      if (!m.phone_number) return false;
      const mNorm = normalizePhone(m.phone_number);
      return mNorm === cleanPhone || (mNorm.length >= 6 && cleanPhone.includes(mNorm.slice(-10)));
    });
    if (byPhone) return byPhone;
  }

  // 3. Fallback ONLY if completely unauthenticated / offline guest mode (no user id and no phone)
  if (!userId && !cleanPhone) {
    return members.find(m => m.role === 'admin') || members[0];
  }

  return undefined;
}

// Clean phone number to compare reliably (e.g. extracts last 10 digits)
export function normalizePhone(rawPhone?: string | null): string {
  if (!rawPhone) return '';
  const digits = rawPhone.replace(/[^0-9]/g, '');
  if (digits.length > 10) {
    return digits.slice(-10);
  }
  return digits;
}

// A phone match can help label a guest, but cannot authorize a financial summary.
export function confirmedViewer(members: TripMember[], userId: string) {
  if (!userId) return;
  const linked = members.filter(m => m.profile_id === userId || m.user_id === userId);
  if (linked.length !== 1) return;
  const viewer = findMyMember(linked, userId, null);
  if (!viewer || (viewer.status && viewer.status !== 'accepted') ||
      (viewer.profile_id && viewer.profile_id !== userId) ||
      (viewer.user_id && viewer.user_id !== userId)) return;
  return viewer;
}

// Matches the server rule: only the creator or an admin can change a trip's route.
// While the viewer's role is unknown, leave editing on and let the server decide.
export function canEditRoute(trip: Pick<Trip, 'created_by'>, viewer?: TripMember, userId?: string) {
  return !viewer || viewer.role === 'admin' || (!!userId && trip.created_by === userId);
}

// Explicit kinds always win, even for a two-person group named "Split with …".
export function ledgerKind(t?: {trip_type?: string | null; name?: string} | null) {
  if (t?.trip_type) return t.trip_type;
  if (t && ('is_friend_split' in t && t.is_friend_split || /^split with /i.test(t.name || ''))) return 'friend_split';
  if (/^(personal( \(you\)| expenses)?|you \(personal\))$/i.test(t?.name || '')) return 'personal';
  return 'group';
}
