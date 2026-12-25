import PrivateImage from './PrivateImage';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useContactsStore, FriendContact } from '../features/contacts/useContactsStore';
import { useTripStore } from '../features/trips/useTripStore';
import { useAuthStore } from '../features/auth/useAuthStore';
import { ledgerKind } from '../services/tripIdentity';
import { searchContacts } from '../services/contactSearch';
import { formatCurrencyAmount, getUserCurrencyPreference } from '../services/currency';
import {
  computeDirectorySummary,
  ExpenseSnapshot,
  readExpenseSnapshot,
} from '../services/expenseAggregator';
import { useResponsive } from '../theme/responsive';
import { useTheme } from '../theme/useThemeStore';

const filters = ['All', 'Groups', 'Trips', 'Friends'] as const;

type Row = {
  key: string;
  name: string;
  detail: string;
  icon: keyof typeof Ionicons.glyphMap;
  photo?: string | null;
  netPaise?: number;
  owedToYouPaise?: number;
  youOwePaise?: number;
  neutralRightAmount?: string;
  neutralRightLabel?: string;
  open: () => void;
};

function DirectoryAvatar({
  photo,
  icon,
  netPaise,
}: Pick<Row, 'photo' | 'icon' | 'netPaise'>) {
  const { colors: c } = useTheme();
  const { scaleFont } = useResponsive();
  const [failed, setFailed] = useState(false);
  const uri = photo?.trim();
  const emoji = uri?.startsWith('emoji:') ? uri.slice(6).trim() : '';
  const isPerson = icon === 'person-outline' || icon === 'wallet-outline';
  const radius = isPerson ? 17 : 10;

  return (
    <View style={styles.avatarWrap}>
      <View
        accessible={false}
        style={[
          styles.avatarBox,
          {
            borderRadius: radius,
            backgroundColor: c.cardSecondary,
          },
        ]}
      >
        {emoji ? (
          <Text numberOfLines={1} allowFontScaling={false} style={{ fontSize: scaleFont(18) }}>
            {emoji}
          </Text>
        ) : uri && !failed && !uri.startsWith('emoji:') ? (
          <PrivateImage
            accessible={false}
            source={{ uri }}
            resizeMode="cover"
            onError={() => setFailed(true)}
            style={{ width: 34, height: 34, borderRadius: radius }}
          />
        ) : (
          <Ionicons name={icon} size={17} color={c.primary} />
        )}
      </View>
      {Boolean(netPaise && netPaise !== 0) && (
        <View
          style={[
            styles.avatarDot,
            {
              backgroundColor: (netPaise || 0) > 0 ? c.success : c.danger,
              borderColor: c.card,
            },
          ]}
        />
      )}
    </View>
  );
}

export default function ExpenseDirectory({
  create,
  join,
}: {
  create: (kind: 'group' | 'trip') => void;
  join: () => void;
}) {
  const router = useRouter();
  const { colors: c, isDark } = useTheme();
  const { scaleFont, isSmall } = useResponsive();
  const { user, profile } = useAuthStore();
  const {
    trips,
    members,
    expenses,
    tripDetailsRevision,
    fetchTrips,
    prefetchAllTripDetails,
    findOrCreateFriendSplitTrip,
    getOrCreatePersonalTrip,
    setVoiceModalOpen,
    personalExpensesTotalPaise,
    fetchPersonalExpensesTotal,
    getPersonalExpensesTotalPaise,
  } = useTripStore();
  const {
    contacts,
    deviceContacts,
    friendsSummary,
    initContacts,
    hasPermission,
    fetchFriendsSummary,
    subscribeFriendsRealtime,
  } = useContactsStore();

  const [filter, setFilter] = useState<(typeof filters)[number]>('All');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [snapshotData, setSnapshotData] = useState<ExpenseSnapshot>({});
  const [currency, setCurrency] = useState(profile?.currency || 'INR');

  const busy = useRef(false);
  const snapshotReqId = useRef(0);

  const currentUserPhone =
    profile?.phone_number ||
    (user as any)?.phone ||
    (user as any)?.user_metadata?.phone_number ||
    undefined;

  const loadSnapshot = useCallback(async () => {
    const reqId = ++snapshotReqId.current;
    const result = await readExpenseSnapshot(useTripStore.getState().trips);
    if (reqId === snapshotReqId.current) {
      setSnapshotData(result.data);
    }
  }, []);

  useEffect(() => {
    loadSnapshot().catch(() => {});
  }, [trips, members, expenses, tripDetailsRevision, loadSnapshot]);

  useEffect(() => {
    if (profile?.currency) setCurrency(profile.currency);
  }, [profile?.currency]);

  useFocusEffect(
    useCallback(() => {
      void initContacts();
      getUserCurrencyPreference()
        .then(pref => {
          if (pref) setCurrency(pref);
        })
        .catch(() => {});

      if (!user?.id) return;
      void fetchFriendsSummary(user.id);
      void fetchPersonalExpensesTotal(user.id);

      const groupIds = useTripStore
        .getState()
        .trips.filter(t => {
          const k = ledgerKind(t);
          return k === 'group' || k === 'trip';
        })
        .map(t => t.id);
      if (groupIds.length > 0) {
        prefetchAllTripDetails(groupIds)
          .then(() => loadSnapshot())
          .catch(() => {});
      }

      return subscribeFriendsRealtime(user.id);
    }, [
      user?.id,
      initContacts,
      fetchFriendsSummary,
      fetchPersonalExpensesTotal,
      prefetchAllTripDetails,
      loadSnapshot,
      subscribeFriendsRealtime,
    ])
  );

  const openPerson = useCallback(
    async (contact?: FriendContact) => {
      if (busy.current) return;
      busy.current = true;
      try {
        const t = await (contact
          ? findOrCreateFriendSplitTrip(contact)
          : getOrCreatePersonalTrip());
        if (!t || ledgerKind(t) !== (contact ? 'friend_split' : 'personal')) {
          throw new Error();
        }
        router.push(`/trip/${t.id}`);
      } catch {
        Alert.alert('Could not open expenses', 'Try again after syncing.');
      } finally {
        busy.current = false;
      }
    },
    [router, findOrCreateFriendSplitTrip, getOrCreatePersonalTrip]
  );

  const directorySummary = useMemo(
    () =>
      computeDirectorySummary(
        trips,
        snapshotData,
        friendsSummary,
        user?.id,
        currentUserPhone
      ),
    [trips, snapshotData, friendsSummary, user?.id, currentUserPhone]
  );

  const personalTotalPaise =
    personalExpensesTotalPaise > 0
      ? personalExpensesTotalPaise
      : getPersonalExpensesTotalPaise();

  const rows = useMemo(() => {
    const list: Row[] = [];
    const q = query.trim().toLowerCase();

    if (filter === 'All' && 'personal expenses'.includes(q)) {
      list.push({
        key: 'personal',
        name: 'Personal expenses',
        detail: 'Only you',
        icon: 'wallet-outline',
        photo: profile?.avatar_url,
        neutralRightAmount:
          personalTotalPaise > 0
            ? formatCurrencyAmount(personalTotalPaise, currency)
            : undefined,
        neutralRightLabel: personalTotalPaise > 0 ? 'spent' : undefined,
        open: () => openPerson(),
      });
    }

    for (const t of trips) {
      const kind = ledgerKind(t);
      if (!['group', 'trip'].includes(kind) || !t.name.toLowerCase().includes(q)) continue;
      const group = kind === 'group';
      if (filter !== 'All' && filter !== (group ? 'Groups' : 'Trips')) continue;
      const parent = trips.find(g => g.id === t.parent_group_id);
      const netPaise = directorySummary.byTripNetPaise[t.id] || 0;

      list.push({
        key: t.id,
        name: t.name,
        icon: group ? 'people-outline' : 'airplane-outline',
        photo: t.image_url,
        detail: [group ? 'Group' : 'Trip', parent?.name, t.status !== 'active' ? t.status : null]
          .filter(Boolean)
          .join(' · '),
        netPaise,
        open: () => router.push(`/trip/${t.id}`),
      });
    }

    if (filter === 'All' || filter === 'Friends') {
      for (const f of searchContacts(contacts, deviceContacts, query)) {
        const bal = f.netBalancePaise || 0;
        const toGet =
          f.owedToYouPaise !== undefined ? f.owedToYouPaise : bal > 0 ? bal : 0;
        const toGive =
          f.youOwePaise !== undefined ? f.youOwePaise : bal < 0 ? Math.abs(bal) : 0;
        const net = f.netBalancePaise !== undefined ? f.netBalancePaise : toGet - toGive;

        list.push({
          key: 'person:' + f.id,
          name: f.name,
          photo: f.avatarUrl,
          detail: [f.defaultTripId ? 'Friend' : 'Contact', f.phoneNumber]
            .filter(Boolean)
            .join(' · '),
          icon: 'person-outline',
          netPaise: net,
          owedToYouPaise: toGet,
          youOwePaise: toGive,
          open: () => openPerson(f),
        });
      }
    }

    return list;
  }, [
    trips,
    contacts,
    deviceContacts,
    query,
    filter,
    openPerson,
    currency,
    profile?.avatar_url,
    router,
    directorySummary.byTripNetPaise,
    personalTotalPaise,
  ]);

  const activePillFg = isDark ? c.textOnSilver : '#FFFFFF';

  const quickChip = (
    label: string,
    action: () => void,
    iconName?: keyof typeof Ionicons.glyphMap
  ) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      onPress={action}
      style={[
        styles.actionChip,
        {
          backgroundColor: c.card,
          borderColor: c.border,
        },
      ]}
    >
      {iconName ? <Ionicons name={iconName} size={13} color={c.primary} /> : null}
      <Text style={[styles.actionChipText, { color: c.text, fontSize: scaleFont(11.5) }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );

  return (
    <FlatList
      data={rows}
      keyboardShouldPersistTaps="handled"
      keyExtractor={r => r.key}
      contentContainerStyle={{
        maxWidth: 840,
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: isSmall ? 10 : 12,
        paddingTop: 10,
        paddingBottom: 115,
      }}
      refreshing={refreshing}
      onRefresh={async () => {
        setRefreshing(true);
        try {
          await Promise.all([
            fetchTrips(user?.id, true),
            fetchFriendsSummary(user?.id),
            fetchPersonalExpensesTotal(user?.id),
            initContacts(),
          ]);
          const groupIds = useTripStore
            .getState()
            .trips.filter(t => {
              const k = ledgerKind(t);
              return k === 'group' || k === 'trip';
            })
            .map(t => t.id);
          if (groupIds.length > 0) {
            await prefetchAllTripDetails(groupIds, true);
          }
          await loadSnapshot();
        } finally {
          setRefreshing(false);
        }
      }}
      ListHeaderComponent={
        <View style={styles.headerStack}>
          {/* 1. Compact Top Balance Summary Container */}
          <View
            style={[
              styles.summaryCard,
              {
                backgroundColor: c.card,
                borderColor: c.border,
              },
            ]}
          >
            <View style={styles.summaryCol}>
              <Text style={[styles.summaryLabel, { color: c.textSecondary, fontSize: scaleFont(9.5) }]} numberOfLines={1}>
                TO GET
              </Text>
              <Text
                style={[styles.summaryValue, { color: c.success, fontSize: scaleFont(15) }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.72}
              >
                {formatCurrencyAmount(directorySummary.toGetPaise, currency)}
              </Text>
            </View>

            <View style={[styles.summaryDivider, { backgroundColor: c.borderLight }]} />

            <View style={styles.summaryCol}>
              <Text style={[styles.summaryLabel, { color: c.textSecondary, fontSize: scaleFont(9.5) }]} numberOfLines={1}>
                TO GIVE
              </Text>
              <Text
                style={[styles.summaryValue, { color: c.danger, fontSize: scaleFont(15) }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.72}
              >
                {formatCurrencyAmount(directorySummary.toGivePaise, currency)}
              </Text>
            </View>

            <View style={[styles.summaryDivider, { backgroundColor: c.borderLight }]} />

            <View style={styles.summaryCol}>
              <Text style={[styles.summaryLabel, { color: c.textSecondary, fontSize: scaleFont(9.5) }]} numberOfLines={1}>
                NET
              </Text>
              <View
                style={[
                  styles.netPill,
                  {
                    backgroundColor:
                      directorySummary.netPaise > 0
                        ? c.successBg
                        : directorySummary.netPaise < 0
                        ? c.dangerBg
                        : c.cardSecondary,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.netPillText,
                    {
                      fontSize: scaleFont(12.5),
                      color:
                        directorySummary.netPaise > 0
                          ? c.success
                          : directorySummary.netPaise < 0
                          ? c.danger
                          : c.textSecondary,
                    },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.72}
                >
                  {directorySummary.netPaise === 0
                    ? 'Settled'
                    : `${directorySummary.netPaise > 0 ? '+' : '-'}${formatCurrencyAmount(
                        Math.abs(directorySummary.netPaise),
                        currency
                      )}`}
                </Text>
              </View>
            </View>
          </View>

          {/* 2. Compact Search Bar + Voice Trigger */}
          <View style={styles.searchRow}>
            <View
              style={[
                styles.searchBox,
                {
                  backgroundColor: c.card,
                  borderColor: c.border,
                },
              ]}
            >
              <Ionicons name="search" size={15} color={c.textMuted} style={{ marginRight: 6 }} />
              <TextInput
                accessibilityLabel="Search expenses and contacts"
                placeholder="Search groups, trips, contacts"
                placeholderTextColor={c.textMuted}
                value={query}
                onChangeText={setQuery}
                style={[styles.searchInput, { color: c.text, fontSize: scaleFont(13.5) }]}
              />
              {query.length > 0 && (
                <Pressable
                  accessibilityLabel="Clear search"
                  onPress={() => setQuery('')}
                  hitSlop={8}
                >
                  <Ionicons name="close-circle" size={16} color={c.textMuted} />
                </Pressable>
              )}
            </View>

            <Pressable
              accessibilityLabel="Voice expense"
              onPress={() => setVoiceModalOpen(true)}
              style={[
                styles.micBtn,
                {
                  backgroundColor: c.card,
                  borderColor: c.border,
                },
              ]}
            >
              <Ionicons name="mic-outline" color={c.primary} size={19} />
            </Pressable>
          </View>

          {/* 3. Compact Segmented Quick Filter (Single non-wrapping row) */}
          <View
            style={[
              styles.segmentedBar,
              {
                backgroundColor: c.card,
                borderColor: c.border,
              },
            ]}
          >
            {filters.map(f => {
              const active = filter === f;
              return (
                <Pressable
                  key={f}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setFilter(f)}
                  style={[
                    styles.segmentedTab,
                    active && { backgroundColor: c.primary },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.78}
                    style={[
                      styles.segmentedTabText,
                      {
                        color: active ? activePillFg : c.textSecondary,
                        fontSize: scaleFont(12),
                      },
                    ]}
                  >
                    {f}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* 4. Compact Quick Actions Strip (Single horizontal row) */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.actionsStrip}
          >
            {filter === 'Friends' ? (
              quickChip('Manage & settle', () => router.push('/(tabs)/friends'), 'swap-horizontal-outline')
            ) : (
              <>
                {quickChip('Group', () => create('group'), 'add')}
                {quickChip('Trip', () => create('trip'), 'add')}
                {quickChip('Join code', join, 'key-outline')}
              </>
            )}
            {!hasPermission &&
              (filter === 'Friends' || !!query) &&
              quickChip('Allow contacts', () => void initContacts(true), 'people-outline')}
          </ScrollView>
        </View>
      }
      ListEmptyComponent={
        <Text style={{ color: c.textSecondary, padding: 18, textAlign: 'center', fontSize: scaleFont(13) }}>
          {query ? 'No matches' : 'Nothing here yet'}
        </Text>
      }
      renderItem={({ item, index }) => {
        const isFirst = index === 0;
        const isLast = index === rows.length - 1;
        const net = item.netPaise || 0;
        const toGet = item.owedToYouPaise || 0;
        const toGive = item.youOwePaise || 0;
        const hasDual = toGet > 0 && toGive > 0;
        const hasBalance = net !== 0 || hasDual;

        return (
          <View
            style={[
              styles.rowCard,
              {
                backgroundColor: c.card,
                borderColor: c.border,
                borderTopLeftRadius: isFirst ? 12 : 0,
                borderTopRightRadius: isFirst ? 12 : 0,
                borderBottomLeftRadius: isLast ? 12 : 0,
                borderBottomRightRadius: isLast ? 12 : 0,
                borderTopWidth: isFirst ? 1 : 0,
                borderBottomWidth: isLast ? 1 : 0,
              },
            ]}
          >
            <Pressable
              onPress={item.open}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.rowPressable,
                pressed && { opacity: 0.72 },
              ]}
            >
              <DirectoryAvatar
                key={refreshing ? 'refresh' : item.photo}
                photo={item.photo}
                icon={item.icon}
                netPaise={net}
              />

              <View style={styles.rowCenter}>
                <Text
                  numberOfLines={1}
                  style={[styles.rowTitle, { color: c.text, fontSize: scaleFont(14) }]}
                >
                  {item.name}
                </Text>
                {Boolean(item.detail) && (
                  <Text
                    numberOfLines={1}
                    style={[styles.rowDetail, { color: c.textSecondary, fontSize: scaleFont(11.5) }]}
                  >
                    {item.detail}
                  </Text>
                )}
              </View>

              <View style={styles.rowRight}>
                {hasDual ? (
                  <View style={styles.balanceCol}>
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.72}
                      style={[
                        styles.balanceAmount,
                        { color: net >= 0 ? c.success : c.danger, fontSize: scaleFont(13) },
                      ]}
                    >
                      {net >= 0 ? '+' : '-'}
                      {formatCurrencyAmount(Math.abs(net), currency)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[styles.balanceSub, { color: c.textMuted, fontSize: scaleFont(9.5) }]}
                    >
                      +{formatCurrencyAmount(toGet, currency)} · -{formatCurrencyAmount(toGive, currency)}
                    </Text>
                  </View>
                ) : hasBalance ? (
                  <View style={styles.balanceCol}>
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.72}
                      style={[
                        styles.balanceAmount,
                        { color: net > 0 ? c.success : c.danger, fontSize: scaleFont(13) },
                      ]}
                    >
                      {net > 0 ? '+' : '-'}
                      {formatCurrencyAmount(Math.abs(net), currency)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.balanceSub,
                        { color: net > 0 ? c.success : c.danger, fontSize: scaleFont(9.5) },
                      ]}
                    >
                      {net > 0 ? 'owes you' : 'you owe'}
                    </Text>
                  </View>
                ) : item.neutralRightAmount ? (
                  <View style={styles.balanceCol}>
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.72}
                      style={[
                        styles.balanceAmount,
                        { color: c.textSecondary, fontSize: scaleFont(12.5) },
                      ]}
                    >
                      {item.neutralRightAmount}
                    </Text>
                    {item.neutralRightLabel ? (
                      <Text
                        numberOfLines={1}
                        style={[styles.balanceSub, { color: c.textMuted, fontSize: scaleFont(9.5) }]}
                      >
                        {item.neutralRightLabel}
                      </Text>
                    ) : null}
                  </View>
                ) : null}

                <Ionicons name="chevron-forward" size={14} color={c.textMuted} />
              </View>
            </Pressable>

            {!isLast && (
              <View style={[styles.rowDivider, { backgroundColor: c.borderLight }]} />
            )}
          </View>
        );
      }}
    />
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
    height: 26,
  },
  summaryLabel: {
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  summaryValue: {
    fontWeight: '800',
    marginTop: 1,
  },
  netPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 7,
    marginTop: 1,
  },
  netPillText: {
    fontWeight: '800',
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
    borderRadius: 11,
    paddingHorizontal: 10,
    height: 38,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 0,
  },
  micBtn: {
    width: 38,
    height: 38,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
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
    paddingVertical: 5,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedTabText: {
    fontWeight: '700',
  },
  actionsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  actionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 4.5,
  },
  actionChipText: {
    fontWeight: '600',
  },
  avatarWrap: {
    position: 'relative',
  },
  avatarBox: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarDot: {
    position: 'absolute',
    bottom: -1,
    right: -1,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
  },
  rowCard: {
    borderLeftWidth: 1,
    borderRightWidth: 1,
    overflow: 'hidden',
  },
  rowPressable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 11,
  },
  rowCenter: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  rowTitle: {
    fontWeight: '600',
  },
  rowDetail: {
    fontWeight: '400',
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  balanceCol: {
    alignItems: 'flex-end',
  },
  balanceAmount: {
    fontWeight: '700',
  },
  balanceSub: {
    fontWeight: '600',
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 55,
  },
});
