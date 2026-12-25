import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import PrivateImage from '../../components/PrivateImage';
import RequestListSkeleton from '../../components/RequestListSkeleton';
import { useAuthStore } from '../auth/useAuthStore';
import { useContactsStore } from '../contacts/useContactsStore';
import { useTripStore } from '../trips/useTripStore';
import { AppStorage } from '../../lib/storage';
import { formatCurrencyAmount, getUserCurrencyPreference } from '../../services/currency';
import { useResponsive } from '../../theme/responsive';
import { useTheme } from '../../theme/useThemeStore';
import type { Trip, TripMember, TripMessage } from '../../types/database';
import {
  Action,
  Bucket,
  computeRequestSummary,
  destination,
  extractEnrichmentForItem,
  filterRequestItems,
  RequestEnrichment,
  RequestItem,
  RequestKind,
  RequestKindFilter,
} from './inbox';
import type { useInboxData } from './useInbox';
import { useRequestStore } from './useRequestStore';

const BUCKET_LABELS: Record<Bucket, string> = {
  todo: 'To do',
  sent: 'Sent',
  done: 'Done',
};

const KIND_FILTER_META: Array<{ key: RequestKindFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'payment', label: 'Pay' },
  { key: 'claim', label: 'Claims' },
  { key: 'settlement', label: 'Trips' },
  { key: 'invite', label: 'Invites' },
];

const clamp = {
  numberOfLines: 1,
  adjustsFontSizeToFit: true,
  minimumFontScale: 0.72,
} as const;

function formatAge(date: string | null): string {
  if (!date) return '';
  const minutes = Math.floor((Date.now() - Date.parse(date)) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'Now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  const days = Math.floor(minutes / 1440);
  if (days < 30) return `${days}d`;
  return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatSyncAge(ts: number | null): string {
  if (!ts) return '';
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return 'Synced now';
  if (mins < 60) return `Synced ${mins}m ago`;
  return `Synced ${Math.floor(mins / 60)}h ago`;
}

function formatFullDateTime(date: string | null): string {
  if (!date) return 'Unknown date';
  const parsed = new Date(date);
  if (isNaN(parsed.getTime())) return 'Unknown date';
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatStateLabel(state: string): string {
  switch (state) {
    case 'filed':
      return 'Filed · unverified';
    case 'pending':
      return 'Pending';
    case 'invited':
      return 'Invited';
    case 'accepted':
      return 'Accepted';
    case 'declined':
      return 'Declined';
    case 'settled':
      return 'Settled';
    case 'paid':
      return 'Paid';
    case 'rejected':
      return 'Rejected';
    case 'cancelled':
      return 'Cancelled';
    case 'closed':
      return 'Closed';
    case 'open':
      return 'Open';
    case 'yes':
      return 'Voted Yes';
    case 'no':
      return 'Voted No';
    default:
      return state.charAt(0).toUpperCase() + state.slice(1);
  }
}

export default function RequestList({
  inbox,
  open,
}: {
  inbox?: ReturnType<typeof useInboxData>;
  open: (url: ReturnType<typeof destination>) => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors: c, isDark } = useTheme();
  const { scaleFont: font, isSmall } = useResponsive();
  const { user, profile } = useAuthStore();
  const { trips, members, expenses, messages, tripDetailsRevision } = useTripStore();
  const { contacts } = useContactsStore();
  const storeItems = useRequestStore(s => s.items);
  const storeLoading = useRequestStore(s => s.isLoading);
  const storeRefreshing = useRequestStore(s => s.isRefreshing);
  const storeSyncing = useRequestStore(s => s.isSyncing);
  const storeHydrated = useRequestStore(s => s.isHydrated);
  const storeError = useRequestStore(s => s.error);
  const storeActingId = useRequestStore(s => s.actingId);
  const storeLastSyncedAt = useRequestStore(s => s.lastSyncedAt);
  const storeFetchRequests = useRequestStore(s => s.fetchRequests);
  const storePerformAction = useRequestStore(s => s.performAction);

  const [tab, setTab] = useState<Bucket>('todo');
  const [kindFilter, setKindFilter] = useState<RequestKindFilter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [preferredCurrency, setPreferredCurrency] = useState(profile?.currency || 'INR');
  const [cachedDetailsByTrip, setCachedDetailsByTrip] = useState<
    Record<string, { members?: TripMember[]; expensesCount?: number; messages?: TripMessage[] }>
  >({});

  const items = inbox ? inbox.items : storeItems;
  const loading = inbox ? inbox.loading : storeLoading;
  const refreshing = inbox ? inbox.refreshing : storeRefreshing;
  const syncing = inbox ? inbox.syncing : storeSyncing;
  const hydrated = inbox ? inbox.hydrated : storeHydrated;
  const error = inbox ? inbox.error : storeError;
  const actingId = inbox ? inbox.actingId : storeActingId;
  const lastSyncedAt = inbox ? inbox.lastSyncedAt : storeLastSyncedAt;
  const run = useCallback(
    (action: Action = 'list', item?: RequestItem) => {
      if (inbox) return inbox.run(action, item);
      if (action === 'list') return storeFetchRequests(user?.id, true);
      if (!item) return Promise.resolve(false);
      return storePerformAction(action, item);
    },
    [inbox, storeFetchRequests, storePerformAction, user?.id]
  );

  useEffect(() => {
    if (profile?.currency) {
      setPreferredCurrency(profile.currency);
      return;
    }
    getUserCurrencyPreference()
      .then(curr => {
        if (curr) setPreferredCurrency(curr);
      })
      .catch(() => {});
  }, [profile?.currency]);

  // Lazily hydrate cached trip details only for unique sources present in inbox items
  // that aren't already fully present in Zustand messages.
  const sourceSignature = useMemo(
    () => Array.from(new Set(items.map(i => i.source))).sort().join(','),
    [items]
  );

  useEffect(() => {
    if (!sourceSignature) return;
    let cancelled = false;
    const sources = sourceSignature.split(',').filter(Boolean);
    Promise.all(
      sources.map(async id => {
        try {
          const raw = await AppStorage.getItem(`@splityourtrip_local_details_${id}`);
          if (!raw) return [id, null] as const;
          const parsed = JSON.parse(raw);
          return [
            id,
            {
              members: Array.isArray(parsed?.members) ? (parsed.members as TripMember[]) : undefined,
              expensesCount: Array.isArray(parsed?.expenses) ? parsed.expenses.length : undefined,
              messages: Array.isArray(parsed?.messages) ? (parsed.messages as TripMessage[]) : undefined,
            },
          ] as const;
        } catch {
          return [id, null] as const;
        }
      })
    ).then(entries => {
      if (cancelled) return;
      const next: Record<
        string,
        { members?: TripMember[]; expensesCount?: number; messages?: TripMessage[] }
      > = {};
      for (const [id, val] of entries) {
        if (val) next[id] = val;
      }
      setCachedDetailsByTrip(next);
    });

    return () => {
      cancelled = true;
    };
  }, [sourceSignature, tripDetailsRevision]);

  const userPhone =
    profile?.phone_number ||
    (user as any)?.phone ||
    (user as any)?.user_metadata?.phone_number ||
    undefined;

  const enrichmentById = useMemo(() => {
    const tripsById = new Map<string, Trip>();
    for (const t of trips) {
      if (t?.id) tripsById.set(t.id, t);
    }

    const membersByTrip = new Map<string, TripMember[]>();
    for (const [tripId, cached] of Object.entries(cachedDetailsByTrip)) {
      if (cached.members?.length) membersByTrip.set(tripId, cached.members);
    }
    for (const m of members) {
      if (!m?.trip_id) continue;
      const existing = membersByTrip.get(m.trip_id);
      if (!existing) {
        membersByTrip.set(m.trip_id, [m]);
      } else if (!existing.some(e => e.id === m.id)) {
        membersByTrip.set(m.trip_id, [...existing, m]);
      }
    }

    const expensesCountByTrip = new Map<string, number>();
    for (const [tripId, cached] of Object.entries(cachedDetailsByTrip)) {
      if (typeof cached.expensesCount === 'number') {
        expensesCountByTrip.set(tripId, cached.expensesCount);
      }
    }
    const storeExpCount = new Map<string, number>();
    for (const e of expenses) {
      if (e?.trip_id) storeExpCount.set(e.trip_id, (storeExpCount.get(e.trip_id) || 0) + 1);
    }
    for (const [tid, cnt] of storeExpCount.entries()) {
      if (!expensesCountByTrip.has(tid) || cnt > (expensesCountByTrip.get(tid) || 0)) {
        expensesCountByTrip.set(tid, cnt);
      }
    }

    const messagesById = new Map<string, TripMessage>();
    for (const cached of Object.values(cachedDetailsByTrip)) {
      for (const m of cached.messages || []) {
        if (m?.id) messagesById.set(m.id, m);
      }
    }
    for (const m of messages) {
      if (m?.id) messagesById.set(m.id, m);
    }

    const contactsByName = new Map<
      string,
      { avatarUrl?: string | null; phoneNumber?: string | null; netBalancePaise?: number }
    >();
    const contactsByUserId = new Map<
      string,
      { avatarUrl?: string | null; phoneNumber?: string | null; netBalancePaise?: number }
    >();
    for (const contact of contacts) {
      const entry = {
        avatarUrl: contact.avatarUrl,
        phoneNumber: contact.phoneNumber,
        netBalancePaise: contact.netBalancePaise,
      };
      if (contact.profileId) contactsByUserId.set(contact.profileId, entry);
      if (contact.name) contactsByName.set(contact.name.trim().toLowerCase(), entry);
    }

    const out: Record<string, RequestEnrichment> = {};
    for (const item of items) {
      out[item.id] = extractEnrichmentForItem(item, {
        tripsById,
        membersByTrip,
        expensesCountByTrip,
        messagesById,
        contactsByName,
        contactsByUserId,
        userId: user?.id,
        userPhone,
      });
    }
    return out;
  }, [items, trips, members, expenses, messages, contacts, cachedDetailsByTrip, user?.id, userPhone]);

  const summary = useMemo(
    () => computeRequestSummary(items, preferredCurrency),
    [items, preferredCurrency]
  );

  // Reset kindFilter to 'all' if switching buckets leaves the active kind with 0 items
  useEffect(() => {
    if (kindFilter !== 'all' && summary.kindCountsByBucket[tab][kindFilter] === 0) {
      setKindFilter('all');
    }
  }, [tab, kindFilter, summary.kindCountsByBucket]);

  const visibleItems = useMemo(
    () => filterRequestItems(items, tab, kindFilter, query, enrichmentById),
    [items, tab, kindFilter, query, enrichmentById]
  );

  const current = useMemo(
    () => items.find(x => x.id === selected) || null,
    [items, selected]
  );

  const retry = useCallback(() => void run('list'), [run]);
  const exit = useCallback(() => setSelected(null), []);

  const performItemAction = useCallback(
    async (action: Action, item: RequestItem, closeModal = false) => {
      const ok = await run(action, item);
      if (ok && closeModal) exit();
    },
    [run, exit]
  );

  const activePillFg = isDark ? c.textOnSilver : '#FFFFFF';
  const alertColor = isDark ? '#FF9A97' : c.secondary;
  const pollColor = isDark ? '#9FC7FF' : '#285F99';
  const inviteColor = isDark ? '#98DFC7' : '#256552';

  const describe = useCallback(
    (x: RequestItem) => {
      const enrich = enrichmentById[x.id];
      const ledgerType =
        enrich?.tripType === 'group' || (x.kind === 'invite' && x.group)
          ? 'Group'
          : enrich?.tripType === 'friend_split'
          ? 'Direct'
          : enrich?.tripType === 'trip'
          ? 'Trip'
          : undefined;

      if (x.kind === 'poll') {
        const pct = x.members > 0 ? Math.round((x.votes / x.members) * 100) : 0;
        return {
          tag: 'Poll',
          fullTag: 'Group Poll',
          title: x.question,
          context: `${x.name} · by ${x.peer}`,
          detailSummary: `${x.name} · ${x.votes} of ${x.members} voted (${pct}%)`,
          color: pollColor,
          icon: 'stats-chart' as const,
          isPerson: false,
          initial: x.name,
          badgeIcon: 'bar-chart-outline' as const,
          pct,
        };
      }

      if (x.kind === 'invite') {
        const kindLabel = x.group ? 'Group Invite' : 'Trip Invite';
        const memberSuffix = enrich?.memberCount ? ` · ${enrich.memberCount} members` : '';
        return {
          tag: x.group ? 'Group' : 'Trip',
          fullTag: kindLabel,
          title: x.name,
          context: `Invited by ${x.peer}${memberSuffix}`,
          detailSummary: `${kindLabel} from ${x.peer}`,
          color: inviteColor,
          icon: (x.group ? 'people-outline' : 'airplane-outline') as keyof typeof Ionicons.glyphMap,
          isPerson: false,
          initial: x.name,
          badgeIcon: 'mail-unread-outline' as const,
          pct: 0,
        };
      }

      const money = formatCurrencyAmount(x.amount, x.currency);
      if (x.kind === 'claim') {
        return {
          tag: x.outgoing ? 'Paid' : 'Verify',
          fullTag: 'Payment Confirmation',
          title: x.outgoing ? `Paid ${x.peer}` : `${x.peer} paid you`,
          context: [
            x.outgoing ? 'Awaiting confirmation' : 'Confirm payment',
            x.name,
            enrich?.parentGroupName,
          ]
            .filter(Boolean)
            .join(' · '),
          detailSummary: `${x.outgoing ? 'You reported paying' : `${x.peer} reported paying`} ${money}`,
          color: c.success,
          icon: 'checkmark-done-outline' as const,
          isPerson: true,
          initial: x.peer,
          badgeIcon: 'shield-checkmark-outline' as const,
          pct: 0,
        };
      }

      if (x.kind === 'settlement') {
        const memberSuffix = enrich?.memberCount ? ` · ${enrich.memberCount} members` : '';
        return {
          tag: 'Settle',
          fullTag: 'Trip Settlement',
          title: x.outgoing ? `${x.peer} owes you` : `Settle with ${x.peer}`,
          context: `Trip closed · ${x.name}${memberSuffix}`,
          detailSummary: `${x.name} · ${x.outgoing ? 'Owed to you' : 'Remaining trip balance'}`,
          color: x.outgoing ? c.success : alertColor,
          icon: 'swap-horizontal-outline' as const,
          isPerson: true,
          initial: x.peer,
          badgeIcon: 'airplane-outline' as const,
          pct: 0,
        };
      }

      // payment request
      return {
        tag: x.outgoing ? 'Sent' : 'Pay Due',
        fullTag: 'Payment Request',
        title: x.outgoing ? `To ${x.peer}` : `${x.peer}`,
        context: [
          x.outgoing ? 'Waiting for payment' : 'Requested from you',
          x.name,
          ledgerType && ledgerType !== 'Direct' ? ledgerType : undefined,
        ]
          .filter(Boolean)
          .join(' · '),
        detailSummary: `${x.outgoing ? `Requested from ${x.peer}` : `${x.peer} requested`} · ${x.name}`,
        color: x.outgoing ? c.warning : alertColor,
        icon: 'wallet-outline' as const,
        isPerson: true,
        initial: x.peer,
        badgeIcon: (x.outgoing ? 'arrow-up-outline' : 'arrow-down-outline') as keyof typeof Ionicons.glyphMap,
        pct: 0,
      };
    },
    [enrichmentById, pollColor, inviteColor, c.success, c.warning, alertColor]
  );

  const renderAvatar = (x: RequestItem, size: number) => {
    const info = describe(x);
    const enrich = enrichmentById[x.id];
    const photo = info.isPerson ? enrich?.peerAvatar : enrich?.tripCover;
    const uri = photo?.trim();
    const emoji = uri?.startsWith('emoji:') ? uri.slice(6).trim() : '';
    const radius = info.isPerson ? size / 2 : Math.round(size * 0.28);

    return (
      <View style={{ width: size, height: size, position: 'relative' }}>
        <View
          style={{
            width: size,
            height: size,
            borderRadius: radius,
            backgroundColor: info.color + '1D',
            borderWidth: 1,
            borderColor: info.color + '33',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
          }}
        >
          {emoji ? (
            <Text allowFontScaling={false} style={{ fontSize: font(size * 0.5) }}>
              {emoji}
            </Text>
          ) : uri && !uri.startsWith('emoji:') ? (
            <PrivateImage
              source={{ uri }}
              resizeMode="cover"
              style={{ width: size, height: size, borderRadius: radius }}
            />
          ) : (
            <Text
              {...clamp}
              style={{
                color: info.color,
                fontWeight: '800',
                fontSize: font(size * 0.38),
              }}
            >
              {Array.from(info.initial.trim())[0]?.toUpperCase() || '?'}
            </Text>
          )}
        </View>
        <View
          style={[
            styles.avatarMiniBadge,
            {
              backgroundColor: c.card,
              borderColor: info.color + '55',
            },
          ]}
        >
          <Ionicons name={info.badgeIcon} size={9} color={info.color} />
        </View>
      </View>
    );
  };

  const renderMicroChip = (
    key: string,
    label: string,
    fg: string,
    bg: string,
    icon?: keyof typeof Ionicons.glyphMap
  ) => (
    <View key={key} style={[styles.microChip, { backgroundColor: bg }]}>
      {icon ? <Ionicons name={icon} size={10} color={fg} /> : null}
      <Text
        numberOfLines={1}
        style={[styles.microChipText, { color: fg, fontSize: font(10) }]}
      >
        {label}
      </Text>
    </View>
  );

  const renderInlineButton = (
    label: string,
    onPress: () => void,
    variant: 'primary' | 'success' | 'neutral',
    disabled = false
  ) => {
    const bg =
      variant === 'success'
        ? c.success
        : variant === 'primary'
        ? c.primary
        : 'transparent';
    const fg =
      variant === 'success'
        ? '#FFFFFF'
        : variant === 'primary'
        ? activePillFg
        : c.textSecondary;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        onPress={e => {
          e.stopPropagation?.();
          onPress();
        }}
        style={({ pressed }) => [
          styles.inlineBtn,
          {
            backgroundColor: bg,
            borderColor: variant === 'neutral' ? c.border : bg,
            opacity: disabled ? 0.5 : pressed ? 0.72 : 1,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[styles.inlineBtnText, { color: fg, fontSize: font(11) }]}
        >
          {label}
        </Text>
      </Pressable>
    );
  };

  const renderModalButton = (
    label: string,
    onPress: () => void,
    variant: 'primary' | 'success' | 'dangerOutline' | 'ghost' = 'primary',
    disabled = false
  ) => {
    const bg =
      variant === 'success'
        ? c.success
        : variant === 'primary'
        ? c.primary
        : variant === 'dangerOutline'
        ? c.dangerBg
        : c.cardSecondary;
    const fg =
      variant === 'success'
        ? '#FFFFFF'
        : variant === 'primary'
        ? activePillFg
        : variant === 'dangerOutline'
        ? alertColor
        : c.text;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [
          styles.modalActionBtn,
          {
            backgroundColor: bg,
            borderColor: variant === 'dangerOutline' ? alertColor + '44' : 'transparent',
            borderWidth: variant === 'dangerOutline' ? 1 : 0,
            opacity: disabled ? 0.5 : pressed ? 0.78 : 1,
          },
        ]}
      >
        <Text
          {...clamp}
          style={[styles.modalActionBtnText, { color: fg, fontSize: font(14.5) }]}
        >
          {label}
        </Text>
      </Pressable>
    );
  };

  const queueSublabel = useMemo(() => {
    if (summary.verifyCount > 0) {
      return `${summary.verifyCount} to verify (${formatCurrencyAmount(
        summary.toVerifyPaise,
        summary.currency
      )})`;
    }
    const parts: string[] = [];
    const inv = summary.kindCountsByBucket.todo.invite;
    const pol = summary.kindCountsByBucket.todo.poll;
    if (inv > 0) parts.push(`${inv} invite${inv > 1 ? 's' : ''}`);
    if (pol > 0) parts.push(`${pol} poll${pol > 1 ? 's' : ''}`);
    if (parts.length > 0) return parts.join(' · ');
    return formatSyncAge(lastSyncedAt) || 'Up to date';
  }, [summary, lastSyncedAt]);

  const activeKindFilters = useMemo(() => {
    const counts = summary.kindCountsByBucket[tab];
    return KIND_FILTER_META.filter(
      k => k.key === 'all' || counts[k.key] > 0 || kindFilter === k.key
    );
  }, [summary.kindCountsByBucket, tab, kindFilter]);

  const showKindStrip =
    activeKindFilters.length > 2 || kindFilter !== 'all';

  const warningBanner = error ? (
    <View
      style={[
        styles.warningBanner,
        { backgroundColor: c.warningBg, borderColor: c.warning + '44' },
      ]}
    >
      <Ionicons name="cloud-offline-outline" size={16} color={c.warning} />
      <Text
        numberOfLines={2}
        style={[styles.warningText, { color: c.text, fontSize: font(12) }]}
      >
        {items.length > 0
          ? 'Offline or sync issue · Showing saved items'
          : 'Couldn’t refresh requests. Check connection.'}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Retry"
        disabled={loading}
        onPress={retry}
        style={[styles.retryPill, { backgroundColor: c.card, borderColor: c.border }]}
      >
        <Text style={{ color: c.primary, fontWeight: '700', fontSize: font(11.5) }}>
          Retry
        </Text>
      </Pressable>
    </View>
  ) : null;

  const renderDetailModal = (x: RequestItem) => {
    const info = describe(x);
    const enrich = enrichmentById[x.id];
    const isActing = actingId === x.id;
    const go = (settle = false) => {
      exit();
      open(destination(x, settle));
    };
    const act = (
      label: string,
      a: Action,
      variant: 'primary' | 'success' | 'dangerOutline' | 'ghost' = 'primary'
    ) =>
      renderModalButton(
        isActing ? 'Updating…' : label,
        () => void performItemAction(a, x, true),
        variant,
        Boolean(actingId)
      );

    const detailRow = (key: string, value: string, highlightColor?: string) => (
      <View style={styles.detailLine}>
        <Text style={[styles.detailKey, { color: c.textSecondary, fontSize: font(13) }]}>
          {key}
        </Text>
        <Text
          numberOfLines={2}
          style={[
            styles.detailVal,
            { color: highlightColor || c.text, fontSize: font(13.5) },
          ]}
        >
          {value}
        </Text>
      </View>
    );

    const statusBadgeBg =
      x.state === 'accepted' || x.state === 'settled' || x.state === 'paid' || x.state === 'yes'
        ? c.successBg
        : x.state === 'declined' || x.state === 'rejected' || x.state === 'cancelled' || x.state === 'no'
        ? c.dangerBg
        : x.state === 'pending' || x.state === 'invited' || x.state === 'open'
        ? c.warningBg
        : c.cardSecondary;
    const statusBadgeFg =
      x.state === 'accepted' || x.state === 'settled' || x.state === 'paid' || x.state === 'yes'
        ? c.success
        : x.state === 'declined' || x.state === 'rejected' || x.state === 'cancelled' || x.state === 'no'
        ? alertColor
        : x.state === 'pending' || x.state === 'invited' || x.state === 'open'
        ? c.warning
        : c.textSecondary;

    return (
      <View
        style={{
          flex: 1,
          backgroundColor: c.background,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        }}
      >
        {/* Top Modal Header */}
        <View style={[styles.modalHeader, { borderBottomColor: c.borderLight }]}>
          <Pressable
            accessibilityLabel="Back"
            accessibilityRole="button"
            onPress={exit}
            style={styles.modalBackBtn}
          >
            <Ionicons name="chevron-back" size={22} color={c.text} />
          </Pressable>
          <View style={[styles.modalTagPill, { backgroundColor: info.color + '1D' }]}>
            <Text style={{ color: info.color, fontSize: font(11.5), fontWeight: '700' }}>
              {info.fullTag}
            </Text>
          </View>
          <Text
            numberOfLines={1}
            style={{ color: c.textMuted, fontSize: font(11), fontWeight: '600' }}
          >
            {formatAge(x.at)}
          </Text>
        </View>

        <ScrollView
          contentContainerStyle={{
            width: '100%',
            maxWidth: 640,
            alignSelf: 'center',
            padding: 16,
            paddingBottom: 36,
            gap: 12,
          }}
        >
          {/* Hero Summary Card */}
          <View
            style={[
              styles.modalHeroCard,
              { backgroundColor: c.card, borderColor: c.border },
            ]}
          >
            {renderAvatar(x, 54)}
            <Text
              style={[
                styles.modalHeroTitle,
                { color: c.text, fontSize: font(17), textAlign: 'center' },
              ]}
            >
              {'amount' in x
                ? x.kind === 'claim'
                  ? x.outgoing
                    ? `You paid ${x.peer}`
                    : `${x.peer} paid you`
                  : x.outgoing
                  ? `Requested from ${x.peer}`
                  : `${x.peer} requested`
                : info.title}
            </Text>

            {'amount' in x && (
              <Text
                {...clamp}
                style={[styles.modalHeroAmount, { color: c.text, fontSize: font(34) }]}
              >
                {formatCurrencyAmount(x.amount, x.currency)}
              </Text>
            )}

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
              <View style={[styles.microChip, { backgroundColor: statusBadgeBg }]}>
                <Text style={{ color: statusBadgeFg, fontSize: font(11), fontWeight: '700' }}>
                  {formatStateLabel(x.state)}
                </Text>
              </View>
              {enrich?.paymentMode &&
                renderMicroChip(
                  'mode',
                  enrich.paymentMode === 'upi' ? 'UPI' : enrich.paymentMode === 'cash' ? 'Cash' : 'Other',
                  c.primary,
                  c.primaryLight,
                  enrich.paymentMode === 'upi' ? 'phone-portrait-outline' : 'cash-outline'
                )}
              {'amount' in x &&
                renderMicroChip('curr', x.currency.toUpperCase(), c.textSecondary, c.cardSecondary)}
            </View>

            {x.kind === 'poll' && (
              <View style={{ width: '100%', gap: 6, marginTop: 4 }}>
                <View style={[styles.pollTrack, { backgroundColor: c.cardSecondary, height: 6 }]}>
                  <View
                    style={{
                      width: `${info.pct}%`,
                      height: '100%',
                      borderRadius: 3,
                      backgroundColor: pollColor,
                    }}
                  />
                </View>
                <Text style={{ color: c.textSecondary, fontSize: font(12), textAlign: 'center' }}>
                  {x.votes} of {x.members} voted ({info.pct}%) · Asked by {x.peer}
                </Text>
              </View>
            )}
          </View>

          {warningBanner}

          {/* Structured Info Card */}
          <View
            style={[
              styles.detailCard,
              { backgroundColor: c.card, borderColor: c.border },
            ]}
          >
            <Text style={[styles.detailCardHeading, { color: c.text, fontSize: font(14) }]}>
              {x.kind === 'poll'
                ? 'Poll details'
                : x.kind === 'invite'
                ? 'Invitation details'
                : x.kind === 'settlement'
                ? 'Settlement details'
                : 'Transaction details'}
            </Text>

            {detailRow(
              x.kind === 'poll'
                ? 'Group'
                : x.kind === 'invite'
                ? x.group
                  ? 'Group'
                  : 'Trip'
                : x.kind === 'settlement'
                ? 'Trip'
                : 'Conversation',
              enrich?.parentGroupName ? `${x.name} (${enrich.parentGroupName})` : x.name
            )}

            {detailRow(
              x.kind === 'poll'
                ? 'Asked by'
                : x.kind === 'invite'
                ? 'Invited by'
                : x.kind === 'settlement'
                ? x.outgoing
                  ? 'Owed by'
                  : 'Owed to'
                : x.outgoing
                ? 'To'
                : 'From',
              enrich?.peerPhone ? `${x.peer} · ${enrich.peerPhone}` : x.peer
            )}

            {x.kind === 'settlement' &&
              detailRow(
                x.state === 'settled' ? 'Settled amount' : 'Remaining balance',
                formatCurrencyAmount(x.amount, x.currency),
                x.state === 'settled' ? c.success : alertColor
              )}

            {typeof enrich?.memberCount === 'number' &&
              detailRow(
                'Participants',
                typeof enrich.expenseCount === 'number'
                  ? `${enrich.memberCount} members · ${enrich.expenseCount} expenses`
                  : `${enrich.memberCount} members`
              )}

            {typeof enrich?.peerNetBalancePaise === 'number' &&
              enrich.peerNetBalancePaise !== 0 &&
              detailRow(
                'Overall with peer',
                enrich.peerNetBalancePaise > 0
                  ? `Owes you ${formatCurrencyAmount(enrich.peerNetBalancePaise, preferredCurrency)}`
                  : `You owe ${formatCurrencyAmount(Math.abs(enrich.peerNetBalancePaise), preferredCurrency)}`,
                enrich.peerNetBalancePaise > 0 ? c.success : alertColor
              )}

            {enrich?.note ? detailRow('Note', enrich.note) : null}

            <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.borderLight }} />
            {detailRow('Status', formatStateLabel(x.state), statusBadgeFg)}
            {detailRow('Date', formatFullDateTime(x.at))}
          </View>

          {/* Payment Proof Thumbnail if cached */}
          {enrich?.screenshotUrl ? (
            <View
              style={[
                styles.detailCard,
                { backgroundColor: c.card, borderColor: c.border },
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name="image-outline" size={16} color={c.primary} />
                <Text style={[styles.detailCardHeading, { color: c.text, fontSize: font(13.5) }]}>
                  Attached payment proof
                </Text>
              </View>
              <PrivateImage
                source={{ uri: enrich.screenshotUrl }}
                resizeMode="cover"
                style={{ width: '100%', height: 180, borderRadius: 10 }}
              />
            </View>
          ) : null}

          {/* Actions Section */}
          <View style={{ gap: 8 }}>
            {x.kind === 'poll' ? (
              <>
                {x.state !== 'closed' && (
                  <View style={styles.dualBtnRow}>
                    <View style={{ flex: 1 }}>{act('No, can’t make it', 'no', 'dangerOutline')}</View>
                    <View style={{ flex: 1 }}>{act('Yes, I’m coming', 'yes', 'success')}</View>
                  </View>
                )}
                {renderModalButton('Open Group Chat', () => go(), 'ghost')}
              </>
            ) : x.kind === 'invite' ? (
              x.state === 'invited' ? (
                <View style={styles.dualBtnRow}>
                  <View style={{ flex: 1 }}>{act('Decline', 'decline', 'dangerOutline')}</View>
                  <View style={{ flex: 1 }}>{act('Accept Invite', 'accept', 'success')}</View>
                </View>
              ) : x.state === 'accepted' ? (
                renderModalButton(x.group ? 'Open Group' : 'Open Trip', () => go(), 'primary')
              ) : null
            ) : (
              <>
                {x.kind === 'settlement' ? (
                  <>
                    <Text style={{ color: c.textSecondary, fontSize: font(12), textAlign: 'center' }}>
                      This balance stays inside the trip ledger. Your direct personal balance stays separate.
                    </Text>
                    {renderModalButton(
                      x.outgoing || x.state === 'settled'
                        ? 'View Trip Balances'
                        : `Settle ${formatCurrencyAmount(x.amount, x.currency)} in ${x.name}`,
                      () => go(true),
                      'primary'
                    )}
                    {renderModalButton('Open Original Trip', () => go(), 'ghost')}
                  </>
                ) : (
                  renderModalButton(
                    x.kind === 'claim' && !x.outgoing && x.state === 'pending'
                      ? 'Review & Verify in Chat'
                      : 'Open Conversation',
                    () => go(),
                    'primary'
                  )
                )}

                {x.state === 'pending' && (
                  <>
                    {act('Archive to Done', 'file', 'ghost')}
                    <Text style={{ color: c.textMuted, fontSize: font(11), textAlign: 'center' }}>
                      Archiving only moves this from your active list. It never records a payment.
                    </Text>
                  </>
                )}
                {x.state === 'filed' && act('Restore to Active', 'restore', 'ghost')}
              </>
            )}
          </View>
        </ScrollView>
      </View>
    );
  };

  const renderCard = ({ item: x }: { item: RequestItem }) => {
    const info = describe(x);
    const enrich = enrichmentById[x.id];
    const isActing = actingId === x.id;
    const isDone = tab === 'done';

    const amountColor =
      isDone
        ? c.textSecondary
        : x.kind === 'claim'
        ? c.success
        : 'outgoing' in x && x.outgoing
        ? c.success
        : alertColor;

    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setSelected(x.id)}
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: c.card,
            borderColor: c.border,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <View style={[styles.accentStripe, { backgroundColor: isDone ? c.border : info.color }]} />

        <View style={[styles.cardBody, { paddingHorizontal: isSmall ? 10 : 11 }]}>
          {renderAvatar(x, isSmall ? 34 : 38)}

          <View style={styles.cardMain}>
            {/* Line 1: Title + Amount / Metric */}
            <View style={styles.cardTopRow}>
              <Text
                numberOfLines={x.kind === 'poll' ? 2 : 1}
                style={[styles.cardTitle, { color: c.text, fontSize: font(13.5) }]}
              >
                {info.title}
              </Text>

              {'amount' in x ? (
                <Text
                  {...clamp}
                  style={[
                    styles.cardAmount,
                    { color: amountColor, fontSize: font(14) },
                  ]}
                >
                  {formatCurrencyAmount(x.amount, x.currency)}
                </Text>
              ) : x.kind === 'poll' ? (
                <View style={[styles.statPill, { backgroundColor: pollColor + '1A' }]}>
                  <Text {...clamp} style={{ color: pollColor, fontSize: font(10.5), fontWeight: '700' }}>
                    {x.votes}/{x.members}
                  </Text>
                </View>
              ) : (
                <View style={[styles.statPill, { backgroundColor: inviteColor + '1A' }]}>
                  <Text {...clamp} style={{ color: inviteColor, fontSize: font(10), fontWeight: '800' }}>
                    {x.group ? 'GROUP' : 'TRIP'}
                  </Text>
                </View>
              )}
            </View>

            {/* Line 2: Context + Age */}
            <View style={styles.cardMetaRow}>
              <Text
                numberOfLines={1}
                style={[styles.cardContext, { color: c.textSecondary, fontSize: font(11.5) }]}
              >
                {info.context}
              </Text>
              <Text
                {...clamp}
                style={[styles.cardAge, { color: c.textMuted, fontSize: font(11) }]}
              >
                {formatAge(x.at)}
              </Text>
            </View>

            {/* Line 3: Wrapping Micro-Tags + Inline Quick Actions */}
            <View style={styles.cardFooterRow}>
              <View style={styles.chipsWrap}>
                {renderMicroChip(
                  'kind',
                  tab === 'done' ? formatStateLabel(x.state) : info.tag,
                  tab === 'done' ? c.textSecondary : info.color,
                  tab === 'done' ? c.cardSecondary : info.color + '18'
                )}

                {x.state === 'filed' && tab === 'done'
                  ? null
                  : enrich?.paymentMode &&
                    renderMicroChip(
                      'mode',
                      enrich.paymentMode === 'upi' ? 'UPI' : enrich.paymentMode === 'cash' ? 'Cash' : 'Other',
                      c.primary,
                      c.primaryLight,
                      enrich.paymentMode === 'upi' ? 'phone-portrait-outline' : 'cash-outline'
                    )}

                {enrich?.screenshotUrl &&
                  renderMicroChip('proof', 'Proof', c.success, c.successBg, 'image-outline')}

                {x.kind === 'poll' && (
                  <View style={styles.pollMiniWrap}>
                    <View style={[styles.pollTrack, { backgroundColor: c.cardSecondary, width: 38 }]}>
                      <View
                        style={{
                          width: `${info.pct}%`,
                          height: '100%',
                          borderRadius: 2,
                          backgroundColor: pollColor,
                        }}
                      />
                    </View>
                    <Text style={{ color: c.textMuted, fontSize: font(10), fontWeight: '600' }}>
                      {info.pct}%
                    </Text>
                  </View>
                )}

                {enrich?.note ? (
                  <Text
                    numberOfLines={1}
                    style={[styles.noteSnippet, { color: c.textMuted, fontSize: font(11) }]}
                  >
                    “{enrich.note}”
                  </Text>
                ) : null}
              </View>

              <View style={styles.inlineActions}>
                {isActing ? (
                  <ActivityIndicator size="small" color={c.primary} />
                ) : tab === 'todo' ? (
                  x.kind === 'invite' ? (
                    <>
                      {renderInlineButton('Decline', () => void performItemAction('decline', x), 'neutral', Boolean(actingId))}
                      {renderInlineButton('Accept', () => void performItemAction('accept', x), 'success', Boolean(actingId))}
                    </>
                  ) : x.kind === 'poll' ? (
                    <>
                      {renderInlineButton('No', () => void performItemAction('no', x), 'neutral', Boolean(actingId))}
                      {renderInlineButton('Yes', () => void performItemAction('yes', x), 'primary', Boolean(actingId))}
                    </>
                  ) : x.kind === 'settlement' ? (
                    renderInlineButton('Settle', () => open(destination(x, true)), 'primary')
                  ) : x.kind === 'claim' ? (
                    renderInlineButton('Verify', () => setSelected(x.id), 'success')
                  ) : (
                    renderInlineButton('Pay', () => setSelected(x.id), 'primary')
                  )
                ) : (
                  <Ionicons name="chevron-forward" size={14} color={c.textMuted} />
                )}
              </View>
            </View>
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <FlatList
        data={hydrated || items.length > 0 ? visibleItems : []}
        keyExtractor={x => x.id}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={7}
        removeClippedSubviews={false}
        contentContainerStyle={{
          width: '100%',
          maxWidth: 840,
          alignSelf: 'center',
          paddingHorizontal: isSmall ? 10 : 12,
          paddingTop: 10,
          paddingBottom: 115,
        }}
        onRefresh={retry}
        refreshing={refreshing}
        ListHeaderComponent={
          <View style={styles.headerStack}>
            {/* 1. Compact Financial & Queue Summary Card */}
            <View
              style={[
                styles.summaryCard,
                { backgroundColor: c.card, borderColor: c.border },
              ]}
            >
              <View style={styles.summaryCol}>
                <Text style={[styles.summaryLabel, { color: c.textSecondary, fontSize: font(9.5) }]} numberOfLines={1}>
                  TO PAY
                </Text>
                <Text
                  {...clamp}
                  style={[
                    styles.summaryValue,
                    {
                      color: summary.toPayPaise > 0 ? alertColor : c.textMuted,
                      fontSize: font(14.5),
                    },
                  ]}
                >
                  {formatCurrencyAmount(summary.toPayPaise, summary.currency)}
                </Text>
                <Text numberOfLines={1} style={[styles.summarySub, { color: c.textMuted, fontSize: font(9.5) }]}>
                  {summary.payCount > 0 ? `${summary.payCount} due` : 'None due'}
                </Text>
              </View>

              <View style={[styles.summaryDivider, { backgroundColor: c.borderLight }]} />

              <View style={styles.summaryCol}>
                <Text style={[styles.summaryLabel, { color: c.textSecondary, fontSize: font(9.5) }]} numberOfLines={1}>
                  TO COLLECT
                </Text>
                <Text
                  {...clamp}
                  style={[
                    styles.summaryValue,
                    {
                      color: summary.toCollectPaise > 0 ? c.success : c.textMuted,
                      fontSize: font(14.5),
                    },
                  ]}
                >
                  {formatCurrencyAmount(summary.toCollectPaise, summary.currency)}
                </Text>
                <Text numberOfLines={1} style={[styles.summarySub, { color: c.textMuted, fontSize: font(9.5) }]}>
                  {summary.collectCount > 0 ? `${summary.collectCount} sent` : 'None sent'}
                </Text>
              </View>

              <View style={[styles.summaryDivider, { backgroundColor: c.borderLight }]} />

              <View style={styles.summaryCol}>
                <Text style={[styles.summaryLabel, { color: c.textSecondary, fontSize: font(9.5) }]} numberOfLines={1}>
                  QUEUE
                </Text>
                <View
                  style={[
                    styles.queuePill,
                    {
                      backgroundColor:
                        summary.todoCount > 0 ? c.warningBg : c.successBg,
                    },
                  ]}
                >
                  <Text
                    {...clamp}
                    style={[
                      styles.queuePillText,
                      {
                        fontSize: font(12),
                        color: summary.todoCount > 0 ? c.warning : c.success,
                      },
                    ]}
                  >
                    {summary.todoCount > 0 ? `${summary.todoCount} To do` : 'All clear'}
                  </Text>
                </View>
                <Text numberOfLines={1} style={[styles.summarySub, { color: c.textMuted, fontSize: font(9.5) }]}>
                  {queueSublabel}
                </Text>
              </View>
            </View>

            {summary.hasMixedCurrencies && (
              <Text
                numberOfLines={1}
                style={{
                  color: c.textMuted,
                  fontSize: font(10.5),
                  textAlign: 'center',
                  fontWeight: '500',
                }}
              >
                Summary shows {summary.currency} totals · Individual cards show each request’s currency
              </Text>
            )}

            {/* 2. Segmented Bucket Bar */}
            <View
              style={[
                styles.segmentedBar,
                { backgroundColor: c.card, borderColor: c.border },
              ]}
            >
              {(['todo', 'sent', 'done'] as Bucket[]).map(k => {
                const active = tab === k;
                const bucketCount = summary.bucketCounts[k];
                return (
                  <Pressable
                    key={k}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    onPress={() => setTab(k)}
                    style={[
                      styles.segmentedTab,
                      active && { backgroundColor: c.primary },
                    ]}
                  >
                    <Text
                      {...clamp}
                      style={[
                        styles.segmentedTabText,
                        {
                          color: active ? activePillFg : c.textSecondary,
                          fontSize: font(12),
                        },
                      ]}
                    >
                      {BUCKET_LABELS[k]} ({bucketCount})
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* 3. Compact Search + Refresh Row */}
            {(items.length > 0 || query.length > 0) && (
              <View style={styles.searchRow}>
                <View
                  style={[
                    styles.searchBox,
                    { backgroundColor: c.card, borderColor: c.border },
                  ]}
                >
                  <Ionicons name="search" size={14} color={c.textMuted} style={{ marginRight: 6 }} />
                  <TextInput
                    accessibilityLabel="Search requests"
                    placeholder="Search person, trip, note"
                    placeholderTextColor={c.textMuted}
                    value={query}
                    onChangeText={setQuery}
                    style={[styles.searchInput, { color: c.text, fontSize: font(13) }]}
                  />
                  {query.length > 0 && (
                    <Pressable accessibilityLabel="Clear search" onPress={() => setQuery('')} hitSlop={8}>
                      <Ionicons name="close-circle" size={15} color={c.textMuted} />
                    </Pressable>
                  )}
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Refresh requests"
                  disabled={syncing}
                  onPress={retry}
                  style={[
                    styles.syncBtn,
                    { backgroundColor: c.card, borderColor: c.border },
                  ]}
                >
                  {syncing ? (
                    <ActivityIndicator size="small" color={c.primary} />
                  ) : (
                    <Ionicons name="refresh-outline" size={17} color={c.primary} />
                  )}
                </Pressable>
              </View>
            )}

            {/* 4. Slim Kind Filter Chips */}
            {showKindStrip && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.filterStrip}
              >
                {activeKindFilters.map(meta => {
                  const active = kindFilter === meta.key;
                  const chipCount =
                    meta.key === 'all'
                      ? summary.bucketCounts[tab]
                      : summary.kindCountsByBucket[tab][meta.key as RequestKind];
                  return (
                    <Pressable
                      key={meta.key}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setKindFilter(meta.key)}
                      style={[
                        styles.filterChip,
                        {
                          backgroundColor: active ? c.primary : c.card,
                          borderColor: active ? c.primary : c.border,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.filterChipText,
                          {
                            color: active ? activePillFg : c.textSecondary,
                            fontSize: font(11),
                          },
                        ]}
                      >
                        {meta.label} · {chipCount}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}

            {warningBanner}
          </View>
        }
        ListEmptyComponent={
          loading && items.length === 0 ? (
            <RequestListSkeleton colors={c} isDark={isDark} count={5} />
          ) : error && items.length === 0 ? null : (
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: c.card, borderColor: c.border },
              ]}
            >
              <Ionicons
                name={
                  query || kindFilter !== 'all'
                    ? 'search-outline'
                    : tab === 'todo'
                    ? 'checkmark-done-circle-outline'
                    : tab === 'sent'
                    ? 'paper-plane-outline'
                    : 'archive-outline'
                }
                size={30}
                color={tab === 'todo' && !query ? c.success : c.textMuted}
              />
              <Text style={[styles.emptyTitle, { color: c.text, fontSize: font(14.5) }]}>
                {query || kindFilter !== 'all'
                  ? 'No matching requests'
                  : tab === 'todo'
                  ? 'You’re all caught up'
                  : tab === 'sent'
                  ? 'No outgoing requests'
                  : 'No completed requests yet'}
              </Text>
              <Text style={[styles.emptySub, { color: c.textSecondary, fontSize: font(12) }]}>
                {query || kindFilter !== 'all'
                  ? 'Try clearing your search or filter.'
                  : tab === 'todo'
                  ? 'Payment requests, claims, and trip invites needing your action appear here.'
                  : tab === 'sent'
                  ? 'Payment requests and settlements you started appear here.'
                  : 'Accepted, settled, and archived items appear here.'}
              </Text>
            </View>
          )
        }
        renderItem={renderCard}
      />

      <Modal visible={Boolean(current)} animationType="slide" onRequestClose={exit}>
        {current ? renderDetailModal(current) : null}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  headerStack: {
    gap: 7,
    marginBottom: 8,
  },
  summaryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  summaryCol: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  summaryDivider: {
    width: 1,
    height: 30,
  },
  summaryLabel: {
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  summaryValue: {
    fontWeight: '800',
    marginTop: 1,
  },
  summarySub: {
    fontWeight: '600',
    marginTop: 1,
  },
  queuePill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 7,
    marginTop: 2,
  },
  queuePillText: {
    fontWeight: '800',
  },
  segmentedBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    padding: 2,
    gap: 2,
  },
  segmentedTab: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedTabText: {
    fontWeight: '700',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    height: 36,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 0,
  },
  syncBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  filterChip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 4.5,
  },
  filterChipText: {
    fontWeight: '700',
  },
  warningBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  warningText: {
    flex: 1,
    fontWeight: '600',
  },
  retryPill: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  card: {
    flexDirection: 'row',
    borderRadius: 13,
    borderWidth: 1,
    marginBottom: 7,
    overflow: 'hidden',
  },
  accentStripe: {
    width: 3,
  },
  cardBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 9,
    gap: 9,
  },
  avatarMiniBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 15,
    height: 15,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: {
    flex: 1,
    minWidth: 0,
    fontWeight: '700',
  },
  cardAmount: {
    fontWeight: '800',
    flexShrink: 0,
  },
  statPill: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    flexShrink: 0,
  },
  cardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardContext: {
    flex: 1,
    minWidth: 0,
    fontWeight: '500',
  },
  cardAge: {
    flexShrink: 0,
    fontWeight: '600',
  },
  cardFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  chipsWrap: {
    flex: 1,
    minWidth: 110,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
  },
  microChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  microChipText: {
    fontWeight: '700',
  },
  pollMiniWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pollTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  noteSnippet: {
    flexShrink: 1,
    fontStyle: 'italic',
  },
  inlineActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 0,
  },
  inlineBtn: {
    minHeight: 28,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: 1,
  },
  inlineBtnText: {
    fontWeight: '700',
  },
  emptyCard: {
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 28,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
  },
  emptyTitle: {
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 2,
  },
  emptySub: {
    textAlign: 'center',
    lineHeight: 18,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalBackBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalTagPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  modalHeroCard: {
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 8,
  },
  modalHeroTitle: {
    fontWeight: '700',
  },
  modalHeroAmount: {
    fontWeight: '800',
  },
  detailCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  detailCardHeading: {
    fontWeight: '700',
  },
  detailLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  detailKey: {
    flex: 1,
    fontWeight: '500',
  },
  detailVal: {
    maxWidth: '62%',
    fontWeight: '600',
    textAlign: 'right',
  },
  dualBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  modalActionBtn: {
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  modalActionBtnText: {
    fontWeight: '700',
    textAlign: 'center',
  },
});
