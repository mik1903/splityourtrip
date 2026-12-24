import PrivateImage from '../../src/components/PrivateImage';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  TextInput,
  RefreshControl,
  ActivityIndicator,
  Modal,
  InteractionManager,
  Image,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../src/theme/useThemeStore';
import { useAuthStore } from '../../src/features/auth/useAuthStore';
import { useTripStore } from '../../src/features/trips/useTripStore';
import { useContactsStore, FriendContact, getEffectiveContactName, normalizeNameForMatch, normalizePhone, isSelfContact } from '../../src/features/contacts/useContactsStore';
import { formatCurrencyAmount, getUserCurrencyPreference } from '../../src/services/currency';
import { scaleFont, moderateScale, isSmallDevice } from '../../src/theme/responsive';
import { AppStorage } from '../../src/lib/storage';
import FriendsListSkeleton from '../../src/components/FriendsListSkeleton';

type FilterType = 'all' | 'owes_you' | 'you_owe';

const PAGE_SIZE = 10;

interface FriendRowItemProps {
  item: FriendContact;
  index: number;
  totalCount: number;
  userCurrency: string;
  isOpening: boolean;
  openingFriendId: string | null;
  colors: any;
  isDark: boolean;
  hasTopHeader?: boolean;
  currentUserId?: string;
  currentUserName?: string | null;
  userAvatarUrl?: string | null;
  onOpen: (item: FriendContact) => void;
  onAddExpense: (item: FriendContact) => void;
  onInvite: (name: string, phone?: string) => void;
}

const FriendRowItem = React.memo(function FriendRowItem({
  item,
  index,
  totalCount,
  userCurrency,
  isOpening,
  openingFriendId,
  colors,
  isDark,
  hasTopHeader,
  currentUserId,
  currentUserName,
  userAvatarUrl,
  onOpen,
  onAddExpense,
  onInvite,
}: FriendRowItemProps) {
  const isFirst = index === 0;
  const isLast = index === totalCount - 1;
  const isTop = isFirst && !hasTopHeader;
  const isBottom = isLast;

  const bal = item.netBalancePaise || 0;
  const toGet =
    item.owedToYouPaise !== undefined
      ? item.owedToYouPaise
      : (bal > 0 ? bal : 0);
  const toGive =
    item.youOwePaise !== undefined
      ? item.youOwePaise
      : (bal < 0 ? Math.abs(bal) : 0);
  const net =
    item.netBalancePaise !== undefined
      ? item.netBalancePaise
      : (toGet - toGive);
  const isSettled = toGet === 0 && toGive === 0 && net === 0;
  const isGuest = Boolean(item.isGuest && !item.isRegistered && !item.phoneNumber);

  const isOpeningThisFriend = isOpening;

  const displayName = getEffectiveContactName({
    phoneNumber: item.phoneNumber || item.cleanPhone,
    contactName: item.name,
    displayName: item.name,
    fallback: item.name,
    currentUserName,
  });

  return (
    <View
      style={[
        styles.friendRowContainer,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderTopLeftRadius: isTop ? 13 : 0,
          borderTopRightRadius: isTop ? 13 : 0,
          borderBottomLeftRadius: isBottom ? 13 : 0,
          borderBottomRightRadius: isBottom ? 13 : 0,
          borderTopWidth: isTop ? 1.1 : 0,
          borderBottomWidth: isBottom ? 1.1 : 0,
          borderLeftWidth: 1.1,
          borderRightWidth: 1.1,
        },
      ]}
    >
      <TouchableOpacity
        activeOpacity={0.7}
        disabled={Boolean(openingFriendId)}
        style={[
          styles.friendRow,
          {
            opacity: openingFriendId && !isOpeningThisFriend ? 0.6 : 1,
          },
        ]}
        onPress={() => onOpen(item)}
      >
        {/* Avatar with Status Indicator Dot */}
        <View style={styles.avatarWrapper}>
          <View
            style={[
              styles.avatar,
              {
                backgroundColor: item.isRegistered
                  ? colors.primaryLight
                  : colors.cardSecondary,
                overflow: 'hidden',
              },
            ]}
          >
            {item.avatarUrl || (item.profileId === currentUserId && userAvatarUrl) ? (
              <PrivateImage
                source={{ uri: (item.avatarUrl || userAvatarUrl) as string }}
                style={{ width: '100%', height: '100%' }}
                resizeMode="cover"
              />
            ) : (
              <Text
                style={[
                  styles.avatarText,
                  { color: item.isRegistered ? colors.primary : colors.text },
                ]}
              >
                {displayName ? displayName.charAt(0).toUpperCase() : '?'}
              </Text>
            )}
          </View>
          {Boolean(item.unseenMessagesCount && item.unseenMessagesCount > 0) ? (
            <View style={[styles.avatarStatusDot, { backgroundColor: colors.success, borderColor: colors.card }]} />
          ) : toGet > 0 && toGive === 0 ? (
            <View style={[styles.avatarStatusDot, { backgroundColor: colors.success, borderColor: colors.card }]} />
          ) : toGive > 0 && toGet === 0 ? (
            <View style={[styles.avatarStatusDot, { backgroundColor: colors.danger, borderColor: colors.card }]} />
          ) : toGet > 0 && toGive > 0 ? (
            <View style={[styles.avatarStatusDot, { backgroundColor: colors.primary, borderColor: colors.card }]} />
          ) : null}
        </View>

        {/* Friend Info */}
        <View style={styles.friendDetails}>
          <View style={styles.nameRow}>
            <Text style={[styles.friendName, { color: colors.text }]} numberOfLines={1}>
              {displayName}
            </Text>
            {Boolean(item.unseenMessagesCount && item.unseenMessagesCount > 0) && (
              <View style={[styles.unreadBadge, { backgroundColor: colors.primary }]}>
                <Text
                  style={[styles.unreadBadgeText, { color: colors.textOnSilver || '#B5504F' }]}
                  numberOfLines={1}
                >
                  {item.unseenMessagesCount} new
                </Text>
              </View>
            )}
            {isGuest ? (
              <View
                style={[
                  styles.appBadge,
                  { backgroundColor: colors.warningBg },
                ]}
              >
                <Text
                  style={[
                    styles.appBadgeText,
                    { color: colors.warning },
                  ]}
                  numberOfLines={1}
                >
                  Guest
                </Text>
              </View>
            ) : null}
          </View>

          <Text
            style={[
              styles.friendPhone,
              { color: item.phoneNumber ? colors.textSecondary : colors.textMuted },
            ]}
            numberOfLines={1}
          >
            {item.phoneNumber || 'Tap to split & chat'}
          </Text>
        </View>

        {/* Right Side: Clean Progressive Disclosure of Balances */}
        <View style={styles.rightActionCol}>
          {isOpeningThisFriend ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : (
            <View style={styles.balanceChevronRow}>
              <View style={styles.balancePillCol}>
                {isSettled ? (
                  <View style={styles.settledBadge}>
                    <Text style={[styles.balSettledText, { color: colors.textMuted }]}>
                      Settled
                    </Text>
                  </View>
                ) : toGet > 0 && toGive > 0 ? (
                  /* Dual split: prominent net with subtle breakdown */
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text
                      style={[
                        styles.heroAmountText,
                        { color: net >= 0 ? colors.success : colors.danger },
                      ]}
                      numberOfLines={1}
                      adjustsFontSizeToFit={true}
                      minimumFontScale={0.72}
                    >
                      {net >= 0 ? '+' : '-'} {formatCurrencyAmount(Math.abs(net), userCurrency)}
                    </Text>
                    <Text style={[styles.dualSubText, { color: colors.textMuted }]} numberOfLines={1}>
                      +{formatCurrencyAmount(toGet, userCurrency)} · -{formatCurrencyAmount(toGive, userCurrency)}
                    </Text>
                  </View>
                ) : (
                  /* Single directional balance */
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text
                      style={[
                        styles.heroAmountText,
                        { color: toGet > 0 ? colors.success : colors.danger },
                      ]}
                      numberOfLines={1}
                      adjustsFontSizeToFit={true}
                      minimumFontScale={0.72}
                    >
                      {toGet > 0
                        ? `+${formatCurrencyAmount(toGet, userCurrency)}`
                        : `-${formatCurrencyAmount(toGive, userCurrency)}`}
                    </Text>
                    <Text style={[styles.dualSubText, { color: colors.textSecondary }]}>
                      {toGet > 0 ? "owes you" : "you owe"}
                    </Text>
                  </View>
                )}
              </View>

              <TouchableOpacity
                style={[
                  styles.quickAddBtn,
                  {
                    backgroundColor: colors.primaryLight,
                    borderColor: isDark ? 'rgba(129, 140, 248, 0.3)' : 'rgba(99, 102, 241, 0.2)',
                    marginRight: moderateScale(6),
                  },
                ]}
                onPress={(e) => {
                  e.stopPropagation();
                  onAddExpense(item);
                }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                activeOpacity={0.7}
              >
                <Ionicons name="add" size={15} color={colors.primary} />
              </TouchableOpacity>

              <View style={styles.trailingActionSlot}>
                {!item.isRegistered && item.phoneNumber ? (
                  <TouchableOpacity
                    style={[styles.inviteMiniBtn, { backgroundColor: '#25D366' }]}
                    onPress={(e) => {
                      e.stopPropagation();
                      onInvite(item.name, item.phoneNumber);
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="logo-whatsapp" size={13} color="#FFFFFF" />
                  </TouchableOpacity>
                ) : (
                  <Ionicons name="chevron-forward" size={15} color={colors.textMuted} />
                )}
              </View>
            </View>
          )}
        </View>
      </TouchableOpacity>
      {!isLast && (
        <View style={[styles.rowDivider, { backgroundColor: colors.border }]} />
      )}
    </View>
  );
});

export default function FriendsScreen() {
  const router = useRouter();
  const { colors, isDark } = useTheme();
  const user = useAuthStore(s => s.user);
  const profile = useAuthStore(s => s.profile);
  const findOrCreateFriendSplitTrip = useTripStore(s => s.findOrCreateFriendSplitTrip);
  const getOrCreatePersonalTrip = useTripStore(s => s.getOrCreatePersonalTrip);
  const personalExpensesTotalPaise = useTripStore(s => s.personalExpensesTotalPaise);
  const personalExpensesCount = useTripStore(s => s.personalExpensesCount);
  const fetchPersonalExpensesTotal = useTripStore(s => s.fetchPersonalExpensesTotal);
  const getPersonalExpensesTotalPaise = useTripStore(s => s.getPersonalExpensesTotalPaise);
  const personalTotalSpent =
    personalExpensesTotalPaise > 0 ? personalExpensesTotalPaise : getPersonalExpensesTotalPaise();
  const contacts = useContactsStore(s => s.contacts);
  const friendsSummary = useContactsStore(s => s.friendsSummary);
  const fetchFriendsSummary = useContactsStore(s => s.fetchFriendsSummary);
  const subscribeFriendsRealtime = useContactsStore(s => s.subscribeFriendsRealtime);
  const isLoading = useContactsStore(s => s.isLoading);
  const inviteFriend = useContactsStore(s => s.inviteFriend);

  const [initialLoading, setInitialLoading] = useState(contacts.length === 0);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterType>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [userCurrency, setUserCurrency] = useState('INR');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openingFriendId, setOpeningFriendId] = useState<string | null>(null);
  const navLockRef = React.useRef(false);
  const lastFetchRef = React.useRef<number>(0);

  useEffect(() => {
    lastFetchRef.current = Date.now();
    getUserCurrencyPreference().then(c => setUserCurrency(c));
    if (contacts.length === 0) {
      setInitialLoading(true);
    }
    fetchFriendsSummary(user?.id).finally(() => {
      setInitialLoading(false);
    });
    fetchPersonalExpensesTotal(user?.id);

    const unsubscribe = subscribeFriendsRealtime(user?.id);
    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [user?.id, fetchFriendsSummary, fetchPersonalExpensesTotal, subscribeFriendsRealtime]);

  useFocusEffect(
    useCallback(() => {
      navLockRef.current = false;
      setOpeningFriendId(null);

      // Refresh personal spending total
      fetchPersonalExpensesTotal(user?.id);

      // Only refetch if more than 4 seconds elapsed since last fetch to eliminate rapid-fire flickering
      if (Date.now() - lastFetchRef.current > 4000) {
        lastFetchRef.current = Date.now();
        const task = InteractionManager.runAfterInteractions(() => {
          getUserCurrencyPreference().then(c => setUserCurrency(c));
          fetchFriendsSummary(user?.id);
        });
        return () => task.cancel();
      }
    }, [user?.id, fetchFriendsSummary, fetchPersonalExpensesTotal])
  );

  // Reset pagination to 10 whenever filter or search changes
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, activeFilter]);

  const onRefresh = async () => {
    setRefreshing(true);
    setVisibleCount(PAGE_SIZE);
    lastFetchRef.current = Date.now();
    await Promise.all([
      fetchFriendsSummary(user?.id),
      fetchPersonalExpensesTotal(user?.id),
    ]);
    setRefreshing(false);
  };

  const currentUserName = profile?.full_name || profile?.name || (user as any)?.user_metadata?.full_name || (user as any)?.user_metadata?.name;
  const currentUserPhone = profile?.phone_number || (user as any)?.phone || (user as any)?.user_metadata?.phone_number;

  // Friends list with unseen messages first, then highest pending amounts, then settled
  const activeFriends = useMemo(() => {
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const unseenList: FriendContact[] = [];
    const pendingList: FriendContact[] = [];
    const otherList: FriendContact[] = [];

    const currentUserId = user?.id;
    const normUserPhone = currentUserPhone ? normalizePhone(currentUserPhone) : '';

    for (const c of contacts) {
      // Strictly prevent user from ever seeing themself as a friend
      if (isSelfContact(c, { id: currentUserId, name: currentUserName, phone: currentUserPhone })) continue;

      const cleanName = c.name.trim().toLowerCase();
      if (seenIds.has(c.id) || seenNames.has(cleanName)) continue;
      seenIds.add(c.id);
      seenNames.add(cleanName);

      const toGet = c.owedToYouPaise || 0;
      const toGive = c.youOwePaise || 0;
      const hasUnseen = (c.unseenMessagesCount || 0) > 0;
      const isPending =
        toGet > 0 ||
        toGive > 0 ||
        (c.netBalancePaise !== undefined && c.netBalancePaise !== 0);

      if (hasUnseen) {
        unseenList.push(c);
      } else if (isPending) {
        pendingList.push(c);
      } else {
        otherList.push(c);
      }
    }

    // Sort unseen messages by newest message timestamp first
    unseenList.sort((a, b) => {
      return new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime();
    });

    // Sort pending settlements by highest pending amount first
    pendingList.sort((a, b) => {
      const aAmt = Math.abs(a.netBalancePaise || (a.owedToYouPaise || 0) - (a.youOwePaise || 0));
      const bAmt = Math.abs(b.netBalancePaise || (b.owedToYouPaise || 0) - (b.youOwePaise || 0));
      return bAmt - aAmt;
    });

    return [...unseenList, ...pendingList, ...otherList];
  }, [contacts, user?.id, currentUserPhone, currentUserName]);

  // Aggregate totals calculated accurately from entire database via dedicated API
  const totalOwedToYou = friendsSummary.totalOwedToYouPaise;
  const totalYouOwe = friendsSummary.totalYouOwePaise;
  const netOverall = friendsSummary.netOverallPaise;

  // Filter transacted friends for list display
  const filteredContacts = useMemo(() => {
    return activeFriends.filter(c => {
      const matchesSearch =
        c.name.toLowerCase().includes(searchQuery.toLowerCase().trim()) ||
        (c.phoneNumber && c.phoneNumber.includes(searchQuery.trim()));

      if (!matchesSearch) return false;

      const toGet =
        c.owedToYouPaise !== undefined
          ? c.owedToYouPaise
          : (c.netBalancePaise && c.netBalancePaise > 0 ? c.netBalancePaise : 0);
      const toGive =
        c.youOwePaise !== undefined
          ? c.youOwePaise
          : (c.netBalancePaise && c.netBalancePaise < 0 ? Math.abs(c.netBalancePaise) : 0);

      if (activeFilter === 'owes_you') return toGet > 0;
      if (activeFilter === 'you_owe') return toGive > 0;
      return true;
    });
  }, [activeFriends, searchQuery, activeFilter]);

  const paginatedContacts = useMemo(() => {
    return filteredContacts.slice(0, visibleCount);
  }, [filteredContacts, visibleCount]);

  const hasMore = visibleCount < filteredContacts.length;

  const handleLoadMore = useCallback(() => {
    if (!hasMore || loadingMore) return;
    setLoadingMore(true);
    setTimeout(() => {
      setVisibleCount(prev => prev + PAGE_SIZE);
      setLoadingMore(false);
    }, 250);
  }, [hasMore, loadingMore]);

  const handleOpenFriendChat = useCallback(async (friend: FriendContact) => {
    const directTripId = friend.defaultTripId || (friend as any).tripId;

    // Immediately mark unseen count as 0 for this contact so the badge clears instantaneously
    useContactsStore.setState(s => ({
      contacts: s.contacts.map(c =>
        c.id === friend.id || (directTripId && (c.defaultTripId === directTripId || (c as any).trips?.some((t: any) => t.id === directTripId)))
          ? { ...c, unseenMessagesCount: 0 }
          : c
      ),
    }));

    if (directTripId) {
      AppStorage.setItem(`@splityourtrip_last_read_${directTripId}`, String(Date.now())).catch(() => {});
      // Direct instant navigation, matching the exact speed of Trips screen! 0ms latency!
      router.push(`/trip/${directTripId}`);
      return;
    }

    if (navLockRef.current || openingFriendId) return;
    navLockRef.current = true;
    setOpeningFriendId(friend.id);

    try {
      const targetTrip = await findOrCreateFriendSplitTrip(friend);
      if (targetTrip) {
        AppStorage.setItem(`@splityourtrip_last_read_${targetTrip.id}`, String(Date.now())).catch(() => {});
        router.push(`/trip/${targetTrip.id}`);
      }
    } catch (e) {
      console.log('Error opening friend chat:', e);
    } finally {
      navLockRef.current = false;
      setOpeningFriendId(null);
    }
  }, [openingFriendId, findOrCreateFriendSplitTrip, router]);

  const handleAddFriendExpense = useCallback(async (friend: FriendContact) => {
    try {
      const targetTrip = await findOrCreateFriendSplitTrip(friend);
      if (targetTrip) {
        router.push({
          pathname: '/trip/[id]/add',
          params: { id: targetTrip.id },
        });
      }
    } catch (e) {
      console.log('Error opening friend add expense:', e);
    }
  }, [findOrCreateFriendSplitTrip, router]);

  const handleOpenPersonalChat = useCallback(async () => {
    try {
      const personalTrip = await getOrCreatePersonalTrip();
      if (personalTrip) {
        router.push(`/trip/${personalTrip.id}`);
      }
    } catch (e) {
      console.log('Error opening personal chat:', e);
    }
  }, [getOrCreatePersonalTrip, router]);

  const handleAddPersonalExpense = useCallback(async () => {
    try {
      const personalTrip = await getOrCreatePersonalTrip();
      if (personalTrip) {
        router.push({
          pathname: '/trip/[id]/add',
          params: { id: personalTrip.id },
        });
      }
    } catch (e) {
      console.log('Error adding personal expense:', e);
    }
  }, [getOrCreatePersonalTrip, router]);

  const renderItem = useCallback(
    ({ item, index }: { item: FriendContact; index: number }) => (
      <FriendRowItem
        item={item}
        index={index}
        totalCount={paginatedContacts.length}
        hasTopHeader={!searchQuery}
        userCurrency={userCurrency}
        isOpening={openingFriendId === item.id}
        openingFriendId={openingFriendId}
        colors={colors}
        isDark={isDark}
        currentUserId={user?.id}
        currentUserName={currentUserName}
        userAvatarUrl={profile?.avatar_url}
        onOpen={handleOpenFriendChat}
        onAddExpense={handleAddFriendExpense}
        onInvite={inviteFriend}
      />
    ),
    [
      paginatedContacts.length,
      searchQuery,
      userCurrency,
      openingFriendId,
      colors,
      isDark,
      user?.id,
      currentUserName,
      profile?.avatar_url,
      handleOpenFriendChat,
      handleAddFriendExpense,
      inviteFriend,
    ]
  );

  const keyExtractor = useCallback(
    (item: FriendContact) => item.id || `contact_${item.name}_${item.cleanPhone || ''}`,
    []
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {/* Top Balances Summary Header Card */}
      <View style={styles.summaryContainer}>
        <View
          style={[
            styles.summaryCard,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          <View style={styles.summaryRow}>
            <View style={styles.summaryCol}>
              <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
                YOU ARE OWED
              </Text>
              <Text
                style={[styles.summaryAmount, { color: colors.success }]}
                numberOfLines={1}
                adjustsFontSizeToFit={true}
                minimumFontScale={0.72}
              >
                {formatCurrencyAmount(totalOwedToYou, userCurrency)}
              </Text>
            </View>

            <View style={[styles.summaryDivider, { backgroundColor: colors.borderLight }]} />

            <View style={styles.summaryCol}>
              <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
                YOU OWE
              </Text>
              <Text
                style={[styles.summaryAmount, { color: colors.danger }]}
                numberOfLines={1}
                adjustsFontSizeToFit={true}
                minimumFontScale={0.72}
              >
                {formatCurrencyAmount(totalYouOwe, userCurrency)}
              </Text>
            </View>
          </View>

          <View style={[styles.netPill, { backgroundColor: netOverall >= 0 ? colors.successBg : colors.dangerBg }]}>
            <Ionicons
              name={netOverall >= 0 ? "trending-up-outline" : "trending-down-outline"}
              size={13}
              color={netOverall >= 0 ? colors.success : colors.danger}
              style={{ marginRight: 4 }}
            />
            <Text
              style={[
                styles.netPillText,
                { color: netOverall >= 0 ? colors.success : colors.danger },
              ]}
              numberOfLines={1}
            >
              Net: {netOverall >= 0 ? '+' : '-'} {formatCurrencyAmount(Math.abs(netOverall), userCurrency)}
            </Text>
          </View>
        </View>
      </View>

      {/* Search Input */}
      <View style={styles.searchSection}>
        <View
          style={[
            styles.searchBar,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          <Ionicons name="search" size={17} color={colors.textSecondary} style={{ marginRight: 8 }} />
          <TextInput
            style={[styles.searchInput, { color: colors.text }]}
            placeholder="Search friends or chats..."
            placeholderTextColor={colors.textMuted}
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Filter Tabs */}
      <View style={styles.filterRow}>
        <TouchableOpacity
          style={[
            styles.filterPill,
            activeFilter === 'all'
              ? [styles.filterPillActive, { backgroundColor: colors.primary }]
              : { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 },
          ]}
          onPress={() => setActiveFilter('all')}
        >
          <Text
            style={[
              styles.filterPillText,
              { color: activeFilter === 'all' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary },
            ]}
          >
            All ({activeFriends.length})
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.filterPill,
            activeFilter === 'owes_you'
              ? [styles.filterPillActive, { backgroundColor: colors.success }]
              : { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 },
          ]}
          onPress={() => setActiveFilter('owes_you')}
        >
          <Text
            style={[
              styles.filterPillText,
              { color: activeFilter === 'owes_you' ? '#FFFFFF' : colors.textSecondary },
            ]}
          >
            Owes You
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.filterPill,
            activeFilter === 'you_owe'
              ? [styles.filterPillActive, { backgroundColor: colors.danger }]
              : { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 },
          ]}
          onPress={() => setActiveFilter('you_owe')}
        >
          <Text
            style={[
              styles.filterPillText,
              { color: activeFilter === 'you_owe' ? '#FFFFFF' : colors.textSecondary },
            ]}
          >
            You Owe
          </Text>
        </TouchableOpacity>
      </View>

      {/* Friends List (Paginated 10 at a time, smooth un-flickering list) */}
      <FlatList
        data={paginatedContacts}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        onEndReached={handleLoadMore}
        onEndReachedThreshold={0.3}
        removeClippedSubviews={true}
        initialNumToRender={10}
        maxToRenderPerBatch={10}
        windowSize={5}
        ListHeaderComponent={
          !searchQuery ? (
            <View
              style={[
                styles.youCardContainer,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  borderTopLeftRadius: 13,
                  borderTopRightRadius: 13,
                  borderBottomLeftRadius: paginatedContacts.length > 0 ? 0 : 13,
                  borderBottomRightRadius: paginatedContacts.length > 0 ? 0 : 13,
                  borderTopWidth: 1.1,
                  borderLeftWidth: 1.1,
                  borderRightWidth: 1.1,
                  borderBottomWidth: paginatedContacts.length > 0 ? 0 : 1.1,
                  marginBottom: 0,
                },
              ]}
            >
              <TouchableOpacity
                style={styles.youCard}
                onPress={handleOpenPersonalChat}
                activeOpacity={0.7}
              >
                <View style={styles.youAvatarWrapper}>
                  <View
                    style={[
                      styles.youAvatar,
                      {
                        backgroundColor: colors.primaryLight,
                      },
                    ]}
                  >
                    {profile?.avatar_url ? (
                      <PrivateImage
                        source={{ uri: profile.avatar_url }}
                        style={{ width: '100%', height: '100%', borderRadius: 12 }}
                      />
                    ) : (
                      <Ionicons name="person" size={17} color={colors.primary} />
                    )}
                  </View>
                </View>

                <View style={styles.youInfo}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <Text style={[styles.youTitle, { color: colors.text, flexShrink: 1 }]} numberOfLines={1}>
                      Personal Expenses
                    </Text>
                    <View
                      style={{
                        backgroundColor: colors.successBg,
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 999,
                      }}
                    >
                      <Text style={{ fontSize: 10, fontWeight: '800', color: colors.success }}>
                        You
                      </Text>
                    </View>
                  </View>
                  <Text style={[styles.youSub, { color: colors.textSecondary }]} numberOfLines={1}>
                    {personalExpensesCount > 0
                      ? `${personalExpensesCount} personal expense${personalExpensesCount > 1 ? 's' : ''}`
                      : 'Personal log · Only you see this'}
                  </Text>
                </View>

                {/* Amount / Spent and Quick Action Column */}
                <View style={styles.rightActionCol}>
                  <View style={styles.balanceChevronRow}>
                    <View style={styles.balancePillCol}>
                      <Text
                        style={[
                          styles.heroAmountText,
                          { color: colors.text },
                        ]}
                        numberOfLines={1}
                        adjustsFontSizeToFit={true}
                        minimumFontScale={0.72}
                      >
                        {formatCurrencyAmount(personalTotalSpent, userCurrency)}
                      </Text>
                      <Text
                        style={[
                          styles.dualSubText,
                          { color: colors.textSecondary },
                        ]}
                        numberOfLines={1}
                      >
                        spent
                      </Text>
                    </View>

                    <TouchableOpacity
                      style={[
                        styles.quickAddBtn,
                        {
                          backgroundColor: colors.primaryLight,
                          borderColor: isDark ? 'rgba(129, 140, 248, 0.3)' : 'rgba(99, 102, 241, 0.2)',
                          marginRight: moderateScale(6),
                        },
                      ]}
                      onPress={(e) => {
                        e.stopPropagation();
                        handleAddPersonalExpense();
                      }}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="add" size={15} color={colors.primary} />
                    </TouchableOpacity>
                    <View style={styles.trailingActionSlot}>
                      <Ionicons
                        name="chevron-forward"
                        size={15}
                        color={colors.textMuted}
                      />
                    </View>
                  </View>
                </View>
              </TouchableOpacity>
              {paginatedContacts.length > 0 && (
                <View style={[styles.rowDivider, { backgroundColor: colors.border }]} />
              )}
            </View>
          ) : null
        }
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
        }
        ListEmptyComponent={
          initialLoading || (isLoading && contacts.length === 0) ? (
            <FriendsListSkeleton colors={colors} isDark={isDark} count={5} />
          ) : (
            <View style={styles.emptyView}>
              <View style={[styles.emptyIconCircle, { backgroundColor: colors.primaryLight }]}>
                <Ionicons name="people-outline" size={32} color={colors.primary} />
              </View>
              <Text style={[styles.emptyTitle, { color: colors.text }]}>No balances yet</Text>
              <Text style={[styles.emptySub, { color: colors.textSecondary }]}>
                Split an expense or chat with a friend to track 1-on-1 settlements.
              </Text>
            </View>
          )
        }
        ListFooterComponent={
          hasMore ? (
            <TouchableOpacity
              style={[styles.loadMoreBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
              onPress={handleLoadMore}
              disabled={loadingMore}
            >
              {loadingMore ? (
                <View style={styles.loadMoreSpinnerRow}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={[styles.loadMoreText, { color: colors.primary }]}>Loading more...</Text>
                </View>
              ) : (
                <Text style={[styles.loadMoreText, { color: colors.primary }]}>
                  Load More ({filteredContacts.length - visibleCount} remaining)
                </Text>
              )}
            </TouchableOpacity>
          ) : filteredContacts.length > 0 ? (
            <Text style={[styles.pageInfoFooter, { color: colors.textMuted }]}>
              Showing {paginatedContacts.length} of {filteredContacts.length} friends
            </Text>
          ) : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  summaryContainer: {
    paddingHorizontal: moderateScale(16),
    paddingTop: moderateScale(12),
    paddingBottom: moderateScale(2),
  },
  summaryCard: {
    borderRadius: 18,
    borderWidth: 1.2,
    padding: moderateScale(16),
  },
  summaryHeader: {
    padding: moderateScale(16),
    borderBottomWidth: 1,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: moderateScale(12),
  },
  summaryCol: {
    flex: 1,
    alignItems: 'center',
  },
  summaryDivider: {
    width: 1,
    height: moderateScale(36),
  },
  summaryLabel: {
    fontSize: scaleFont(10.5),
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  summaryAmount: {
    fontSize: scaleFont(22),
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  netPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    paddingHorizontal: moderateScale(12),
    paddingVertical: moderateScale(5),
    borderRadius: 20,
  },
  netPillText: {
    fontSize: scaleFont(12),
    fontWeight: '700',
  },
  searchSection: {
    paddingHorizontal: moderateScale(16),
    paddingTop: moderateScale(10),
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.2,
    borderRadius: 14,
    paddingHorizontal: moderateScale(14),
    paddingVertical: moderateScale(9),
  },
  searchInput: {
    flex: 1,
    fontSize: scaleFont(14),
  },
  filterRow: {
    flexDirection: 'row',
    paddingHorizontal: moderateScale(16),
    paddingVertical: moderateScale(8),
    gap: moderateScale(8),
  },
  filterPill: {
    paddingHorizontal: moderateScale(12),
    paddingVertical: moderateScale(6),
    borderRadius: 10,
  },
  filterPillActive: {
    backgroundColor: '#4A85B6',
  },
  filterPillText: {
    fontSize: scaleFont(12),
    fontWeight: '700',
  },
  inlineLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    gap: 8,
  },
  inlineLoadingText: {
    fontSize: scaleFont(12),
    fontWeight: '600',
  },
  listContent: {
    paddingHorizontal: moderateScale(16),
    paddingTop: 4,
    paddingBottom: moderateScale(100),
  },
  friendCardItem: {
    borderRadius: 13,
    borderWidth: 1.1,
    marginBottom: moderateScale(6),
    overflow: 'hidden',
  },
  friendRowContainer: {
    overflow: 'hidden',
  },
  friendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: moderateScale(8),
    paddingHorizontal: moderateScale(12),
  },
  avatarWrapper: {
    position: 'relative',
    marginRight: moderateScale(10),
  },
  avatar: {
    width: moderateScale(38),
    height: moderateScale(38),
    borderRadius: moderateScale(19),
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarStatusDot: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: moderateScale(10),
    height: moderateScale(10),
    borderRadius: moderateScale(5),
    borderWidth: 1.5,
  },
  avatarText: {
    fontSize: scaleFont(15.5),
    fontWeight: '700',
  },
  friendDetails: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
    marginRight: moderateScale(8),
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  friendName: {
    fontSize: scaleFont(14.5),
    fontWeight: '700',
    flexShrink: 1,
  },
  appBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
    flexShrink: 0,
  },
  appBadgeText: {
    fontSize: scaleFont(9.5),
    fontWeight: '700',
  },
  unreadBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
    flexShrink: 0,
  },
  unreadBadgeText: {
    color: '#B5504F',
    fontSize: scaleFont(9.5),
    fontWeight: '700',
  },
  friendPhone: {
    fontSize: scaleFont(11.5),
    marginTop: 1.5,
  },
  rightActionCol: {
    marginLeft: moderateScale(8),
    alignItems: 'flex-end',
    justifyContent: 'center',
    flexShrink: 0,
  },
  balanceChevronRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  balancePillCol: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    marginRight: moderateScale(6),
    minWidth: moderateScale(52),
  },
  dualBalanceWrapper: {
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  amountLineItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  amountTypeTag: {
    fontSize: scaleFont(10.5),
    fontWeight: '600',
  },
  amountValText: {
    fontSize: scaleFont(12.5),
    fontWeight: '700',
  },
  balZeroSub: {
    fontSize: scaleFont(10),
    marginTop: 1,
  },
  netMiniPill: {
    marginTop: 3,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 8,
  },
  netMiniPillText: {
    fontSize: scaleFont(10),
    fontWeight: '700',
  },
  balAmountText: {
    fontSize: scaleFont(14),
    fontWeight: '700',
  },
  balSubLabel: {
    fontSize: scaleFont(10),
    fontWeight: '600',
    marginTop: 1,
  },
  heroAmountText: {
    fontSize: scaleFont(14),
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  dualSubText: {
    fontSize: scaleFont(10),
    fontWeight: '600',
    marginTop: 1,
  },
  settledBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  balSettledText: {
    fontSize: scaleFont(11.5),
    fontWeight: '600',
  },
  inviteMiniBtn: {
    width: moderateScale(24),
    height: moderateScale(24),
    borderRadius: moderateScale(12),
    alignItems: 'center',
    justifyContent: 'center',
  },
  trailingActionSlot: {
    width: moderateScale(24),
    height: moderateScale(28),
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: moderateScale(60),
  },
  emptyView: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: moderateScale(48),
    paddingHorizontal: moderateScale(20),
  },
  emptyIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: scaleFont(17),
    fontWeight: '700',
  },
  emptySub: {
    fontSize: scaleFont(13),
    textAlign: 'center',
    marginTop: 6,
    lineHeight: scaleFont(18),
  },
  loadMoreBtn: {
    paddingVertical: moderateScale(12),
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
    marginBottom: moderateScale(16),
  },
  loadMoreSpinnerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loadMoreText: {
    fontSize: 13,
    fontWeight: '700',
  },
  pageInfoFooter: {
    fontSize: 12,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 16,
  },
  quickAddBtn: {
    width: moderateScale(28),
    height: moderateScale(28),
    borderRadius: moderateScale(14),
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  youCardContainer: {
    overflow: 'hidden',
  },
  youCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: moderateScale(8),
    paddingHorizontal: moderateScale(12),
  },
  youAvatarWrapper: {
    marginRight: moderateScale(10),
  },
  youAvatar: {
    width: moderateScale(38),
    height: moderateScale(38),
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  youInfo: {
    flex: 1,
  },
  youTitle: {
    fontSize: scaleFont(14.5),
    fontWeight: '700',
  },
  youSub: {
    fontSize: scaleFont(11.5),
    marginTop: 1.5,
  },
});
