import { ledgerKind, confirmedViewer } from './tripIdentity';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { AppStorage } from '../lib/storage';
import { calculateSettlement } from './settle';
import { FriendContact, normalizePhone, normalizeNameForMatch, getContactNameByPhone, getEffectiveContactName, isGenericPlaceholder, isSelfContact } from '../features/contacts/useContactsStore';
import { Trip, TripMember, Expense, ExpenseSplit } from '../types/database';
import { computeBalances, normalizeExpensesForTrip, parseMessagePayload, deletedTripIdsSet } from '../features/trips/useTripStore';
import { getBilateralBlockedSet, parseTripBlockMeta } from './blockService';


export interface FriendsApiResult {
  totalOwedToYouPaise: number;
  totalYouOwePaise: number;
  netOverallPaise: number;
  friends: FriendContact[];
}

interface MemoryCacheEntry {
  timestamp: number;
  data: FriendsApiResult;
}

const memoryCache = new Map<string, MemoryCacheEntry>();
const inFlightPromises = new Map<string, Promise<FriendsApiResult>>();
const MEMORY_CACHE_TTL_MS = 5000; // 5-second cache window to eliminate rapid bursts

export function invalidateFriendsSummaryCache(userId?: string) {
  if (userId) {
    memoryCache.delete(userId);
    inFlightPromises.delete(userId);
  } else {
    memoryCache.clear();
    inFlightPromises.clear();
  }
}

/**
 * Dedicated database-driven Friends API.
 * Accurately calculates total owed/owe across ALL friends in database (not just the paginated 10-20),
 * and returns the full list of friends with pending settlements sorted to the very top.
 */
export async function fetchFriendsSummaryApi(
  userId: string,
  options?: { forceRefresh?: boolean }
): Promise<FriendsApiResult> {
  if (!userId) {
    return { totalOwedToYouPaise: 0, totalYouOwePaise: 0, netOverallPaise: 0, friends: [] };
  }

  // 0. Check 5-second in-memory cache first if not explicitly force-refreshing
  if (!options?.forceRefresh) {
    const memoryHit = memoryCache.get(userId);
    if (memoryHit && Date.now() - memoryHit.timestamp < MEMORY_CACHE_TTL_MS) {
      return memoryHit.data;
    }
    // Deduplicate in-flight requests: attach to existing promise if already executing
    const existingPromise = inFlightPromises.get(userId);
    if (existingPromise) {
      return existingPromise;
    }
  }

  const executionPromise = (async (): Promise<FriendsApiResult> => {
    const cacheKey = `@splityourtrip_friends_summary_${userId}`;

    // 1. Check local cache first for instant UI response
    let cachedResult: FriendsApiResult | null = null;
    try {
      const rawCache = await AppStorage.getItem(cacheKey);
      if (rawCache) {
        const parsed = JSON.parse(rawCache);
        if (parsed.directOnly === true && parsed.verifiedFor === userId) cachedResult = parsed;
      }
    } catch {}

    let myUserPhone: string | null = null;
  let myUserName: string | null = null;
  try {
    const { useAuthStore } = require('../features/auth/useAuthStore');
    const authState = useAuthStore.getState();
    myUserPhone =
      authState.profile?.phone_number ||
      (authState.user as any)?.phone ||
      (authState.user as any)?.user_metadata?.phone_number ||
      null;
    myUserName =
      authState.profile?.full_name ||
      authState.profile?.name ||
      (authState.user as any)?.user_metadata?.full_name ||
      (authState.user as any)?.user_metadata?.name ||
      null;
  } catch {}

  try {
    const sb = supabase;

    // Ensure we have current user's own profile data for strict self-filtering
    if ((!myUserPhone || !myUserName) && userId) {
      try {
        const { data: myProf } = await sb
          .from('profiles')
          .select('phone_number, full_name')
          .eq('id', userId)
          .maybeSingle();
        if (myProf?.phone_number && !myUserPhone) myUserPhone = myProf.phone_number;
        if (myProf?.full_name && !myUserName) myUserName = myProf.full_name;
      } catch {}
    }

    // Only a linked roster row establishes access. A stale friend_id, a phone
    // match or a historical chat message cannot establish membership.
    const memberTripsRes = await sb.from('trip_members')
      .select('trip_id,profile_id,user_id,status', { count: 'exact' })
      .or(`profile_id.eq.${userId},user_id.eq.${userId}`);
    if (memberTripsRes.error || !memberTripsRes.data ||
        memberTripsRes.count !== memberTripsRes.data.length) throw Error('Incomplete membership read');

    // Also collect local trip IDs from storage to include offline/local trips
    let localTrips: Trip[] = [];
    try {
      const rawLocal = await AppStorage.getItem(`@splityourtrip_local_trips_${userId}`);
      if (rawLocal) localTrips = JSON.parse(rawLocal);
    } catch {}

    const candidates = Array.from(
      new Set([
        ...memberTripsRes.data.map((r: any) => r.trip_id),
        ...localTrips.filter(t => t.created_by === userId && (t as any)._pendingSync).map(t => t.id),
      ])
    ).filter(id => Boolean(id) && !deletedTripIdsSet.has(id));

    const allTripsRes = candidates.length
      ? await sb.from('trips').select('id, name, trip_type, friend_id, created_by, description').in('id', candidates)
      : {data: [],error:null};
    if (allTripsRes.error) throw Error('Incomplete trip metadata');
    const remoteTrips = allTripsRes.data || [];
    type LedgerMetadata = Pick<Trip, 'id' | 'name' | 'description' | 'trip_type' | 'friend_id' | 'created_by'>;
    const allTripsMap = new Map<string, LedgerMetadata>();
    localTrips.forEach(t => allTripsMap.set(t.id,t));
    remoteTrips.forEach((t: LedgerMetadata) => allTripsMap.set(t.id,t));
    const tripIds = candidates.filter(id=>ledgerKind(allTripsMap.get(id))==='friend_split');
    if (tripIds.length === 0) {
      const emptyResult: FriendsApiResult = {
        totalOwedToYouPaise: 0,
        totalYouOwePaise: 0,
        netOverallPaise: 0,
        friends: [],
      };
      await AppStorage.setItem(cacheKey, JSON.stringify({ ...emptyResult, directOnly: true, verifiedFor: userId })).catch(() => {});
      return emptyResult;
    }

    // Never fetch group or trip messages and bills into the Friends summary.
    const [allMembersRes, allExpensesRes, allMessagesRes, bilateralBlocks] = await Promise.all([
      sb.from('trip_members').select('*', { count: 'exact' }).in('trip_id', tripIds),
      sb.from('expenses').select('*').in('trip_id', tripIds),
      sb.from('trip_messages').select('id, trip_id, sender_id, message, created_at').in('trip_id', tripIds).order('created_at', { ascending: false }).limit(400),
      getBilateralBlockedSet(userId, myUserPhone),
    ]);

    if (allMembersRes.error || !allMembersRes.data || allMembersRes.count !== allMembersRes.data.length ||
        allExpensesRes.error || allTripsRes.error) throw Error('Incomplete friend data');
    const remoteMembers = allMembersRes.data || [];
    const remoteExpenses = allExpensesRes.data || [];
    const remoteMessages = allMessagesRes.data || [];
    const expIds = remoteExpenses.map((e: any) => e.id);

    const { blockedUserIds, blockedPhones, blockedTripIds } = bilateralBlocks;

    // Scan trips for blocked descriptions and register them
    remoteTrips.forEach((t: any) => {
      const meta = parseTripBlockMeta(t.description);
      if (meta && meta.is_blocked) {
        blockedTripIds.add(t.id);
        if (meta.blocked_id) blockedUserIds.add(meta.blocked_id);
        if (meta.blocked_by) blockedUserIds.add(meta.blocked_by);
        if (meta.blocked_phone) {
          const norm = normalizePhone(meta.blocked_phone);
          if (norm) {
            blockedPhones.add(norm);
            if (norm.length >= 6) blockedPhones.add(norm.slice(-10));
          }
        }
      }
    });
    localTrips.forEach(t => {
      const meta = parseTripBlockMeta(t.description);
      if (meta && meta.is_blocked) {
        blockedTripIds.add(t.id);
      }
    });

    const splitsRes = expIds.length > 0
      ? await sb.from('expense_splits').select('*').in('expense_id', expIds)
      : { data: [] };
    if ('error' in splitsRes && splitsRes.error) throw Error('Incomplete friend shares');
    const allSplits = splitsRes.data || [];

    // Map trips for lookup


    // Preload last-read timestamps for all trips in parallel
    const lastReadMap = new Map<string, number>();
    await Promise.all(
      tripIds.map(async tId => {
        try {
          const lr = await AppStorage.getItem(`@splityourtrip_last_read_${tId}`);
          if (lr) {
            const num = Number(lr);
            if (!isNaN(num) && num > 0) {
              lastReadMap.set(tId, num);
            } else {
              const parsed = new Date(lr).getTime();
              if (!isNaN(parsed) && parsed > 0) lastReadMap.set(tId, parsed);
            }
          }
        } catch {}
      })
    );

    // Collect all profile IDs to fetch real profiles (avatar, full name, phone)
    const allProfileIds = new Set<string>();
    remoteMembers.forEach((m: any) => {
      if (m.profile_id && m.profile_id !== userId) allProfileIds.add(m.profile_id);
      if (m.user_id && m.user_id !== userId) allProfileIds.add(m.user_id);
    });
    const validProfileIds = Array.from(allProfileIds).filter(
      id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    );

    const profilesMap = new Map<string, any>();
    if (validProfileIds.length > 0) {
      try {
        const { data: profs } = await sb
          .from('profiles')
          .select('id, full_name, phone_number, avatar_url')
          .in('id', validProfileIds);
        if (profs) {
          profs.forEach((p: any) => profilesMap.set(p.id, p));
        }
      } catch (profErr) {
        console.warn('Profiles fetch notice in friendsApi:', profErr);
      }
    }

interface FriendMapEntry {
  id: string;
  name: string;
  phoneNumber?: string;
  cleanPhone?: string;
  profileId?: string;
  isGuest?: boolean;
  avatarUrl?: string;
  owedToYouPaise: number;
  youOwePaise: number;
  trips: Set<string>;
  unseenMessagesCount: number;
  lastMessageAt?: string;
}

    const friendMap = new Map<string, FriendMapEntry>();

    // Process each trip independently
    for (const tId of tripIds) {
      // Merge remote + local cached details for this trip
      let localDetails: any = null;
      try {
        const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tId}`);
        if (raw) localDetails = JSON.parse(raw);
      } catch {}

      const live = remoteMembers.filter((m: any) => m.trip_id === tId);
      const pending = localTrips.some(t => t.id === tId && t.created_by === userId && (t as any)._pendingSync);
      const tMembers: TripMember[] = !live.length && pending
        ? (localDetails?.members || []).filter((m: TripMember) => m.trip_id === tId)
        : live;
      const myMember = confirmedViewer(tMembers, userId);
      if (!myMember) continue;

      const tExpenses: any[] = [
        ...remoteExpenses.filter((e: any) => e.trip_id === tId),
        ...(localDetails?.expenses || []).filter(
          (le: any) => le.trip_id === tId && !remoteExpenses.some((re: any) => re.id === le.id)
        ),
      ];

      const tripMeta = allTripsMap.get(tId);
      const isOneOnOneTrip = ledgerKind(tripMeta) === 'friend_split';
      if (!isOneOnOneTrip || tMembers.length !== 2) continue;
      if (isOneOnOneTrip && (blockedTripIds.has(tId) || parseTripBlockMeta(tripMeta?.description)?.is_blocked)) {
        continue;
      }
      const lastReadMs = lastReadMap.get(tId) || 0;
      const tMessages = remoteMessages.filter((m: any) => m.trip_id === tId);

      // Attach splits to raw expenses
      const expensesWithSplits = tExpenses.map((exp: any) => {
        const expSplits = allSplits.filter((s: any) => s.expense_id === exp.id);
        return {
          ...exp,
          splits: expSplits.length > 0 ? expSplits : exp.splits,
        };
      });

      const normalizedExps = normalizeExpensesForTrip(expensesWithSplits, tMembers);
      const tripBalances = computeBalances(tId, tMembers, normalizedExps);
      const netRecord: Record<string, number> = {};
      tripBalances.forEach(b => {
        netRecord[b.member_id] = b.net_balance;
      });

      // Simplify settlements for this trip
      const settlements = calculateSettlement(netRecord);

      for (const otherMember of tMembers) {
        if (otherMember.id === myMember.id || otherMember.status === 'declined') continue;
        if (isSelfContact({
          id: otherMember.id,
          profileId: otherMember.profile_id,
          phoneNumber: otherMember.phone_number,
          name: otherMember.display_name,
        }, { id: userId, name: myUserName, phone: myUserPhone })) {
          continue;
        }

        const linkedProfile = otherMember.profile_id || otherMember.user_id;
        const prof = linkedProfile ? profilesMap.get(linkedProfile) : null;
        const friendPhone = prof?.phone_number || otherMember.phone_number || undefined;
        const normPhone = normalizePhone(otherMember.phone_number);
        const resolvedPhone = normalizePhone(friendPhone) || normPhone;
        // A shared or recycled number must not combine two registered profiles.
        const friendKey = linkedProfile ? 'profile:' + linkedProfile :
          resolvedPhone ? 'guest:' + resolvedPhone : 'member:' + otherMember.id;

        const isOtherMemberMe = myUserName && otherMember.display_name && normalizeNameForMatch(otherMember.display_name) === normalizeNameForMatch(myUserName);
        const safeDisplayName = (!isOtherMemberMe && otherMember.display_name && otherMember.display_name !== 'You') ? otherMember.display_name : null;

        const resolvedFriendName = getEffectiveContactName({
          phoneNumber: friendPhone,
          contactName: safeDisplayName,
          displayName: safeDisplayName,
          profileName: prof?.full_name || (prof as any)?.name,
          fallback: prof?.full_name || (prof as any)?.name || safeDisplayName || 'Friend',
          currentUserName: myUserName,
        });

        const entry: FriendMapEntry = friendMap.get(friendKey) || {
          id: linkedProfile || otherMember.id,
          name: resolvedFriendName,
          phoneNumber: friendPhone,
          cleanPhone: resolvedPhone || undefined,
          profileId: linkedProfile || undefined,
          isGuest: otherMember.is_guest,
          avatarUrl: prof?.avatar_url || (otherMember as any).avatar_url,
          owedToYouPaise: 0,
          youOwePaise: 0,
          trips: new Set<string>(),
          unseenMessagesCount: 0,
          lastMessageAt: undefined,
        };

        if (prof?.avatar_url && !entry.avatarUrl) {
          entry.avatarUrl = prof.avatar_url;
        }

        // Prioritize device contact name. If none exists, use profile name or resolved friend name
        const matchedContactName = getContactNameByPhone(friendPhone || entry.phoneNumber || entry.cleanPhone);
        if (matchedContactName) {
          entry.name = matchedContactName;
        } else if (!entry.name || isGenericPlaceholder(entry.name) || (myUserName && normalizeNameForMatch(entry.name) === normalizeNameForMatch(myUserName))) {
          entry.name = resolvedFriendName;
        }
        if (friendPhone && !entry.phoneNumber) {
          entry.phoneNumber = friendPhone;
          entry.cleanPhone = resolvedPhone || undefined;
        }

        entry.trips.add(tId);

        // Check unseen messages from this other member in direct 1-on-1 friend split trips
        const isDirectFriendTrip =
          tMembers.length === 2 ||
          tripMeta?.trip_type === 'friend_split' ||
          tripMeta?.name?.toLowerCase().startsWith('split with ');

        for (const msg of (tMessages as any[])) {
          const isSenderOther =
            msg.sender_id === otherMember.id ||
            (otherMember.profile_id && msg.sender_id === otherMember.profile_id) ||
            (tMembers.length === 2 && msg.sender_id !== userId);

          if (!isSenderOther) continue;

          const parsed = parseMessagePayload(msg.message || msg.content || '');

          // Group trip messages belong to the group trip on the Trips tab, NOT this individual friend's 1-on-1 badge
          if (!isDirectFriendTrip && parsed.chatType !== 'individual') {
            continue;
          }

          const isSeen = msg.is_seen !== undefined ? !!msg.is_seen : (parsed.is_seen !== undefined ? !!parsed.is_seen : false);
          const msgTime = new Date(msg.created_at).getTime();

          // A message is unseen ONLY if it is not marked seen AND was sent after user's lastRead timestamp (or user never opened the chat)
          const isUnseen = !isSeen && (lastReadMs > 0 ? msgTime > lastReadMs : true);
          if (isUnseen) {
            entry.unseenMessagesCount += 1;
          }
          if (!entry.lastMessageAt || msg.created_at > entry.lastMessageAt) {
            entry.lastMessageAt = msg.created_at;
          }
        }

        for (const s of settlements) {
          if (s.from === otherMember.id && s.to === myMember.id) {
            entry.owedToYouPaise += Number(s.amount) || 0;
          } else if (s.from === myMember.id && s.to === otherMember.id) {
            entry.youOwePaise += Number(s.amount) || 0;
          }
        }

        friendMap.set(friendKey, entry);
      }
    }

    let totalOwedToYouPaise = 0;
    let totalYouOwePaise = 0;
    const friendsList: FriendContact[] = [];

    for (const [, f] of friendMap.entries()) {
      if (isSelfContact(f, { id: userId, name: myUserName, phone: myUserPhone })) continue;

      const normP = f.cleanPhone || normalizePhone(f.phoneNumber);
      const isBlocked =
        (f.profileId && blockedUserIds.has(f.profileId)) ||
        (f.id && blockedUserIds.has(f.id)) ||
        (normP && (blockedPhones.has(normP) || (normP.length >= 6 && blockedPhones.has(normP.slice(-10))))) ||
        (f.trips.size > 0 && Array.from(f.trips).every(tId => blockedTripIds.has(tId)));

      if (isBlocked) {
        continue;
      }

      const prof = f.profileId ? profilesMap.get(f.profileId) : null;
      // If f.name was accidentally set to the current user's name, strip it so profileName wins!
      const isMyName = isSelfContact({ name: f.name }, { id: userId, name: myUserName, phone: myUserPhone });
      const safeContactName = isMyName ? null : f.name;

      const finalResolvedName = getEffectiveContactName({
        phoneNumber: f.phoneNumber || f.cleanPhone,
        contactName: safeContactName,
        displayName: safeContactName,
        profileName: prof?.full_name || (prof as any)?.name,
        fallback: prof?.full_name || (prof as any)?.name || safeContactName || 'Friend',
        currentUserName: myUserName,
      });

      if (isSelfContact({ ...f, name: finalResolvedName }, { id: userId, name: myUserName, phone: myUserPhone })) {
        continue;
      }
      const net = f.owedToYouPaise - f.youOwePaise;
      totalOwedToYouPaise += f.owedToYouPaise;
      totalYouOwePaise += f.youOwePaise;

      // Select defaultTripId: ONLY assign if a 1-on-1 friend split trip exists and matches this friend!
      const tripsArray = Array.from(f.trips);
      const oneOnOneTrip = tripsArray.find(tId => {
        const meta = allTripsMap.get(tId);
        if (!meta) return false;
        return ledgerKind(meta) === 'friend_split';
      });
      const defaultTripId = oneOnOneTrip || undefined;

      friendsList.push({
        id: f.id,
        name: finalResolvedName,
        phoneNumber: f.phoneNumber,
        cleanPhone: f.cleanPhone,
        profileId: f.profileId,
        isGuest: f.isGuest,
        isRegistered: Boolean(f.profileId && !f.isGuest),
        avatarUrl: f.avatarUrl,
        owedToYouPaise: f.owedToYouPaise,
        youOwePaise: f.youOwePaise,
        netBalancePaise: net,
        sharedTripsCount: f.trips.size,
        defaultTripId,
        unseenMessagesCount: f.unseenMessagesCount || 0,
        lastMessageAt: f.lastMessageAt,
      });
    }

    // Sort Order:
    // 1. Unseen messages on top (newest message first)
    // 2. High amount user next (descending by absolute pending balance)
    // 3. Settled / zero-balance friends
    friendsList.sort((a, b) => {
      const aUnseen = (a.unseenMessagesCount || 0) > 0;
      const bUnseen = (b.unseenMessagesCount || 0) > 0;
      if (aUnseen && !bUnseen) return -1;
      if (!aUnseen && bUnseen) return 1;
      if (aUnseen && bUnseen) {
        return new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime();
      }

      const aAmt = Math.abs(a.netBalancePaise || (a.owedToYouPaise || 0) - (a.youOwePaise || 0));
      const bAmt = Math.abs(b.netBalancePaise || (b.owedToYouPaise || 0) - (b.youOwePaise || 0));
      const aPending = aAmt > 0 || (a.owedToYouPaise || 0) > 0 || (a.youOwePaise || 0) > 0;
      const bPending = bAmt > 0 || (b.owedToYouPaise || 0) > 0 || (b.youOwePaise || 0) > 0;

      if (aPending && !bPending) return -1;
      if (!aPending && bPending) return 1;
      if (aPending && bPending) {
        if (bAmt !== aAmt) return bAmt - aAmt;
      }

      const tripDiff = (b.sharedTripsCount || 0) - (a.sharedTripsCount || 0);
      if (tripDiff !== 0) return tripDiff;
      return (a.name || '').localeCompare(b.name || '');
    });

    const result: FriendsApiResult = {
      totalOwedToYouPaise,
      totalYouOwePaise,
      netOverallPaise: totalOwedToYouPaise - totalYouOwePaise,
      friends: friendsList,
    };

    // Cache computed result for subsequent opens
    await AppStorage.setItem(cacheKey, JSON.stringify({ ...result, directOnly: true, verifiedFor: userId })).catch(() => {});
    return result;
  } catch (err: any) {
    console.warn('fetchFriendsSummaryApi notice:', err?.message);
    return cachedResult || { totalOwedToYouPaise: 0, totalYouOwePaise: 0, netOverallPaise: 0, friends: [] };
  }
  })();

  inFlightPromises.set(userId, executionPromise);
  try {
    const finalResult = await executionPromise;
    if (inFlightPromises.get(userId) === executionPromise) {
      memoryCache.set(userId, { timestamp: Date.now(), data: finalResult });
    }
    return finalResult;
  } finally {
    if (inFlightPromises.get(userId) === executionPromise) inFlightPromises.delete(userId);
  }
}
