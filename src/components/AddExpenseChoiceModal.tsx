import { searchContacts } from '../services/contactSearch';
import { ledgerKind } from '../services/tripIdentity';
import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  FlatList,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useTheme } from '../theme/useThemeStore';
import { useTripStore } from '../features/trips/useTripStore';
import { useContactsStore, FriendContact } from '../features/contacts/useContactsStore';
import { useAuthStore } from '../features/auth/useAuthStore';
import { scaleFont, moderateScale } from '../theme/responsive';
import BillScannerModal from './BillScannerModal';
import { DraggableBottomSheet } from './DraggableBottomSheet';

const PAGE_SIZE = 10;

interface AddExpenseChoiceModalProps {
  visible: boolean;
  onClose: () => void;
  onOpenSettleUp?: () => void;
}

type StepMode = 'choose_type' | 'select_trip' | 'select_friend';

export default function AddExpenseChoiceModal({ visible, onClose, onOpenSettleUp }: AddExpenseChoiceModalProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const { trips, createTrip, addMember, findOrCreateFriendSplitTrip, getOrCreatePersonalTrip, isLoading: tripsLoading } = useTripStore();
  const { contacts, deviceContacts, hasPermission, isLoading: contactsLoading, initContacts, addManualFriend } = useContactsStore();
  const { user, profile } = useAuthStore();

  const [step, setStep] = useState<StepMode>('choose_type');
  const [searchQuery, setSearchQuery] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [showBillScanner, setShowBillScanner] = useState(false);
  const [isScannerTransitioning, setIsScannerTransitioning] = useState(false);
  const scannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Inline Add Contact State
  const [showInlineAddContact, setShowInlineAddContact] = useState(false);
  const [newContactName, setNewContactName] = useState('');
  const [newContactPhone, setNewContactPhone] = useState('');
  const [isSavingContact, setIsSavingContact] = useState(false);

  // Pagination state (10 per page)
  const [tripsVisibleCount, setTripsVisibleCount] = useState(PAGE_SIZE);
  const [loadingMoreTrips, setLoadingMoreTrips] = useState(false);

  const [friendsVisibleCount, setFriendsVisibleCount] = useState(PAGE_SIZE);
  const [loadingMoreFriends, setLoadingMoreFriends] = useState(false);

  useEffect(() => {
    return () => {
      if (scannerTimerRef.current) {
        clearTimeout(scannerTimerRef.current);
        scannerTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setTripsVisibleCount(PAGE_SIZE);
    setFriendsVisibleCount(PAGE_SIZE);
    if (step === 'select_friend' && (!deviceContacts || deviceContacts.length === 0)) {
      initContacts();
    }
  }, [searchQuery, step]);

  // Reset state when closing or opening
  const handleClose = () => {
    setStep('choose_type');
    setSearchQuery('');
    setIsProcessing(false);
    setSelectedItemId(null);
    setTripsVisibleCount(PAGE_SIZE);
    setFriendsVisibleCount(PAGE_SIZE);
    setShowInlineAddContact(false);
    setNewContactName('');
    setNewContactPhone('');
    onClose();
  };

  // Filtered trips for picker (ONLY deduplicated group trips, not friend splits)
  const groupTripsOnly = useMemo(() => {
    const seenIds = new Set<string>();
    return trips.filter(t => {
      if (!['group','trip'].includes(ledgerKind(t)) || (t.status && t.status !== 'active')) return false;
      if (seenIds.has(t.id)) return false;
      seenIds.add(t.id);
      return true;
    });
  }, [trips]);

  const filteredTrips = useMemo(() => {
    if (!searchQuery.trim()) return groupTripsOnly;
    return groupTripsOnly.filter(t =>
      t.name.toLowerCase().includes(searchQuery.toLowerCase().trim())
    );
  }, [groupTripsOnly, searchQuery]);

  const paginatedTrips = useMemo(
    () => filteredTrips.slice(0, tripsVisibleCount),
    [filteredTrips, tripsVisibleCount]
  );

  const handleLoadMoreTrips = useCallback(() => {
    if (loadingMoreTrips || tripsVisibleCount >= filteredTrips.length) return;
    setLoadingMoreTrips(true);
    setTimeout(() => {
      setTripsVisibleCount(prev => Math.min(prev + PAGE_SIZE, filteredTrips.length));
      setLoadingMoreTrips(false);
    }, 250);
  }, [loadingMoreTrips, tripsVisibleCount, filteredTrips.length]);

  // Filtered friends for picker
  const filteredFriends = useMemo(()=>searchContacts(contacts,deviceContacts,searchQuery),[contacts,deviceContacts,searchQuery]);

  const paginatedFriends = useMemo(
    () => filteredFriends.slice(0, friendsVisibleCount),
    [filteredFriends, friendsVisibleCount]
  );

  const handleLoadMoreFriends = useCallback(() => {
    if (loadingMoreFriends || friendsVisibleCount >= filteredFriends.length) return;
    setLoadingMoreFriends(true);
    setTimeout(() => {
      setFriendsVisibleCount(prev => Math.min(prev + PAGE_SIZE, filteredFriends.length));
      setLoadingMoreFriends(false);
    }, 250);
  }, [loadingMoreFriends, friendsVisibleCount, filteredFriends.length]);

  // Handle selecting an existing trip
  const handleSelectTrip = (tripId: string) => {
    if (isProcessing || selectedItemId) return;
    setSelectedItemId(tripId);
    setIsProcessing(true);
    setTimeout(() => {
      handleClose();
      setTimeout(() => {
        router.push({
          pathname: '/trip/[id]/add',
          params: { id: tripId },
        });
      }, 100);
    }, 60);
  };

  // Handle selecting a single friend / contact
  const handleSelectFriend = async (friend: FriendContact) => {
    if (isProcessing || selectedItemId) return;
    setSelectedItemId(friend.id);
    setIsProcessing(true);
    try {
      await new Promise(resolve => setTimeout(resolve, 40));
      // Use canonical friend split trip finder (guarantees both users share the SAME trip!)
      const targetTrip = await findOrCreateFriendSplitTrip(friend);

      handleClose();

      if (targetTrip) {
        const destTripId = targetTrip.id;
        setTimeout(() => {
          router.push({
            pathname: '/trip/[id]/add',
            params: { id: destTripId },
          });
        }, 100);
      }
    } catch (e) {
      console.log('Error creating/opening friend trip:', e);
    } finally {
      setIsProcessing(false);
      setSelectedItemId(null);
    }
  };

  const handleInlineCreateContact = async () => {
    if (!newContactName.trim() || isSavingContact) return;
    setIsSavingContact(true);
    try {
      const friend = await addManualFriend(
        newContactName.trim(),
        newContactPhone.trim() || undefined
      );
      setShowInlineAddContact(false);
      setNewContactName('');
      setNewContactPhone('');
      await handleSelectFriend(friend);
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not save contact.');
    } finally {
      setIsSavingContact(false);
    }
  };

  const handleScanBill = () => {
    if (scannerTimerRef.current) clearTimeout(scannerTimerRef.current);
    setIsScannerTransitioning(true);
    handleClose();
    scannerTimerRef.current = setTimeout(() => {
      scannerTimerRef.current = null;
      setShowBillScanner(true);
      setIsScannerTransitioning(false);
    }, 150);
  };

  const handleCloseBillScanner = () => {
    if (scannerTimerRef.current) clearTimeout(scannerTimerRef.current);
    setIsScannerTransitioning(true);
    setShowBillScanner(false);
    scannerTimerRef.current = setTimeout(() => {
      scannerTimerRef.current = null;
      setIsScannerTransitioning(false);
    }, 340);
  };

  const handleOpenVoiceExpense = () => {
    handleClose();
    setTimeout(() => {
      useTripStore.getState().setVoiceModalOpen(true);
    }, 120);
  };

  if (!visible && !showBillScanner && !isScannerTransitioning) return null;

  return (
    <>
      <DraggableBottomSheet
        visible={visible}
        onClose={handleClose}
        height="88%"
        maxHeight="92%"
        sheetStyle={{
          maxWidth: 640,
          alignSelf: 'center',
          width: '100%',
          paddingHorizontal: moderateScale(20),
        }}
      >
        {({ isExpanded, snapOffset }) => (
          <View style={{ flex: 1 }}>
            {/* Header Bar */}
            <View style={styles.headerRow}>
            {step !== 'choose_type' ? (
              <TouchableOpacity
                style={styles.backButton}
                onPress={() => {
                  setStep('choose_type');
                  setSearchQuery('');
                }}
              >
                <Ionicons name="arrow-back" size={22} color={colors.text} />
              </TouchableOpacity>
            ) : (
              <View style={{ width: 22 }} />
            )}

            <Text style={[styles.headerTitle, { color: colors.text }]}>
              {step === 'choose_type'
                ? 'Add Expense'
                : step === 'select_trip'
                ? 'Select a Trip'
                : 'Split with a Friend'}
            </Text>

            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close expense menu" style={styles.closeButton} onPress={handleClose}>
              <Ionicons name="close" size={24} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          {/* STEP 1: Two Options (Add to Trip OR Split with a Single Friend) */}
          {step === 'choose_type' && (
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={[
                styles.optionsContainer,
                { paddingBottom: Math.max(insets.bottom, 24) + 16 },
              ]}
              showsVerticalScrollIndicator={false}
              bounces={true}
              nestedScrollEnabled={true}
              alwaysBounceVertical={false}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
                Choose how you want to split this expense:
              </Text>

              {/* Option 1: Personal Expense (You) — Always on top */}
              <TouchableOpacity
                style={[
                  styles.choiceCard,
                  {
                    backgroundColor: isDark ? colors.card : '#FFFFFF',
                    borderColor: colors.border,
                  },
                ]}
                onPress={async () => {
                  try {
                    handleClose();
                    const personalTrip = await getOrCreatePersonalTrip();
                    if (personalTrip) {
                      router.push({
                        pathname: '/trip/[id]/add',
                        params: { id: personalTrip.id },
                      });
                    }
                  } catch (e) {
                    console.log('Error opening personal expense:', e);
                  }
                }}
                activeOpacity={0.75}
              >
                <View
                  style={[
                    styles.iconCircle,
                    {
                      backgroundColor: isDark
                        ? 'rgba(160, 167, 181, 0.15)'
                        : 'rgba(100, 116, 139, 0.12)',
                    },
                  ]}
                >
                  <Ionicons name="person" size={22} color={isDark ? '#E8ECF2' : '#2B2F36'} />
                </View>
                <View style={styles.choiceTextContainer}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <Text style={[styles.choiceTitle, { color: colors.text }]}>
                      Personal Expense (You)
                    </Text>
                    <View
                      style={[
                        styles.badgePill,
                        {
                          backgroundColor: isDark
                            ? 'rgba(232, 236, 242, 0.12)'
                            : 'rgba(43, 47, 54, 0.08)',
                        },
                      ]}
                    >
                      <Text style={[styles.badgePillText, { color: colors.textSecondary }]}>
                        PRIVATE
                      </Text>
                    </View>
                  </View>
                  <Text style={[styles.choiceDesc, { color: colors.textSecondary }]}>
                    Track an expense spent on yourself (not split)
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>

              {/* Option 2: In a Trip */}
              <TouchableOpacity
                style={[
                  styles.choiceCard,
                  {
                    backgroundColor: isDark ? colors.card : '#FFFFFF',
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => setStep('select_trip')}
                activeOpacity={0.75}
              >
                <View
                  style={[
                    styles.iconCircle,
                    {
                      backgroundColor: isDark
                        ? 'rgba(232, 236, 242, 0.14)'
                        : 'rgba(43, 47, 54, 0.08)',
                    },
                  ]}
                >
                  <Ionicons name="airplane" size={22} color={colors.primary} />
                </View>
                <View style={styles.choiceTextContainer}>
                  <Text style={[styles.choiceTitle, { color: colors.text }]}>
                    Add to a Group or Trip
                  </Text>
                  <Text style={[styles.choiceDesc, { color: colors.textSecondary }]}>
                    Split with members of a group or trip
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>

              {/* Option 3: Single User / Friend */}
              <TouchableOpacity
                style={[
                  styles.choiceCard,
                  {
                    backgroundColor: isDark ? colors.card : '#FFFFFF',
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => {
                  setStep('select_friend');
                  if (contacts.length === 0) {
                    initContacts();
                  }
                }}
                activeOpacity={0.75}
              >
                <View style={[styles.iconCircle, { backgroundColor: colors.successBg }]}>
                  <Ionicons name="person-add" size={22} color={colors.success} />
                </View>
                <View style={styles.choiceTextContainer}>
                  <Text style={[styles.choiceTitle, { color: colors.text }]}>
                    Split with a Friend / Single User
                  </Text>
                  <Text style={[styles.choiceDesc, { color: colors.textSecondary }]}>
                    Direct 1-on-1 split with a contact or friend
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>

              {/* Option 3: Scan Bill or Payment (AI Auto-detect) */}
              <TouchableOpacity
                style={[
                  styles.choiceCard,
                  {
                    backgroundColor: isDark ? colors.card : '#FFFFFF',
                    borderColor: colors.border,
                  },
                ]}
                onPress={handleScanBill}
                activeOpacity={0.75}
              >
                <View style={[styles.iconCircle, { backgroundColor: colors.warningBg }]}>
                  <Ionicons name="scan" size={22} color={colors.warning} />
                </View>
                <View style={styles.choiceTextContainer}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={[styles.choiceTitle, { color: colors.text }]}>
                      Scan Bill or Payment
                    </Text>
                    <View style={[styles.badgePill, { backgroundColor: colors.warningBg }]}>
                      <Text style={[styles.badgePillText, { color: colors.warning }]}>
                        AI SCANNER
                      </Text>
                    </View>
                  </View>
                  <Text style={[styles.choiceDesc, { color: colors.textSecondary }]}>
                    Auto-scan bills, restaurant receipts & UPI from camera or gallery
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>

              {/* Option 4: Add Expense with Voice (AI Voice Assistant) */}
              <TouchableOpacity
                style={[
                  styles.choiceCard,
                  {
                    backgroundColor: isDark ? colors.card : '#FFFFFF',
                    borderColor: colors.border,
                  },
                ]}
                onPress={handleOpenVoiceExpense}
                activeOpacity={0.75}
              >
                <View style={[styles.iconCircle, { backgroundColor: colors.dangerBg }]}>
                  <Ionicons name="mic" size={22} color={colors.danger} />
                </View>
                <View style={styles.choiceTextContainer}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={[styles.choiceTitle, { color: colors.text }]}>
                      Add Expense with Voice
                    </Text>
                    <View style={[styles.badgePill, { backgroundColor: colors.dangerBg }]}>
                      <Text style={[styles.badgePillText, { color: colors.danger }]}>
                        AI VOICE
                      </Text>
                    </View>
                  </View>
                  <Text style={[styles.choiceDesc, { color: colors.textSecondary }]}>
                    Speak bill details to auto-split across all or specific members
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>

              {/* Option 5: Settle Up / Pay (Cash or UPI) */}
              <TouchableOpacity
                style={[
                  styles.choiceCard,
                  {
                    backgroundColor: isDark ? colors.card : '#FFFFFF',
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => {
                  if (onOpenSettleUp) {
                    onOpenSettleUp();
                  } else {
                    handleClose();
                  }
                }}
                activeOpacity={0.75}
              >
                <View style={[styles.iconCircle, { backgroundColor: colors.successBg }]}>
                  <Ionicons name="wallet" size={22} color={colors.success} />
                </View>
                <View style={styles.choiceTextContainer}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={[styles.choiceTitle, { color: colors.text }]}>
                      Settle Up / Pay
                    </Text>
                    <View style={[styles.badgePill, { backgroundColor: colors.successBg }]}>
                      <Text style={[styles.badgePillText, { color: colors.success }]}>
                        CASH & UPI
                      </Text>
                    </View>
                  </View>
                  <Text style={[styles.choiceDesc, { color: colors.textSecondary }]}>
                    Pay someone via Cash or UPI & record settlement
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>
            </ScrollView>
          )}

          {/* STEP 2A: Trip Selector (Paginated by 10) */}
          {step === 'select_trip' && (
            <View style={styles.listSection}>
              {/* Direct "+ Create New Trip" Action Button */}
              <TouchableOpacity
                style={[
                  styles.directCreateTripBtn,
                  {
                    backgroundColor: colors.cardSecondary,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => {
                  handleClose();
                  router.push('/(tabs)?openCreate=true');
                }}
                activeOpacity={0.8}
              >
                <View style={[styles.directCreateIcon, { backgroundColor: colors.primary }]}>
                  <Ionicons name="add" size={18} color={colors.textOnSilver || '#B5504F'} />
                </View>
                <View style={{ flex: 1, marginLeft: 10 }}>
                  <Text style={[styles.directCreateTitle, { color: colors.text }]}>
                    + Create New Trip
                  </Text>
                  <Text style={[styles.directCreateSub, { color: colors.textSecondary }]}>
                    Plan a new group trip and add members
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </TouchableOpacity>

              {/* Search trips */}
              <View
                style={[
                  styles.searchBox,
                  {
                    backgroundColor: colors.inputBackground,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Ionicons name="search" size={18} color={colors.textMuted} />
                <TextInput
                  style={[styles.searchInput, { color: colors.text }]}
                  placeholder="Search your trips..."
                  placeholderTextColor={colors.textMuted}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                />
              </View>

              {tripsLoading && paginatedTrips.length === 0 ? (
                <View style={styles.emptyContainer}>
                  <ActivityIndicator size="large" color={colors.primary} />
                  <Text style={[styles.emptyText, { color: colors.textSecondary, marginTop: 12 }]}>
                    Loading trips...
                  </Text>
                </View>
              ) : (
                <FlatList
                  data={paginatedTrips}
                  keyExtractor={item => item.id}
                  style={styles.scrollList}
                  contentContainerStyle={{
                    paddingBottom: Math.max(insets.bottom, 24) + 20,
                  }}
                  showsVerticalScrollIndicator={false}
                  onEndReached={handleLoadMoreTrips}
                  onEndReachedThreshold={0.3}
                  ListEmptyComponent={
                    <View style={styles.emptyContainer}>
                      <Ionicons name="airplane-outline" size={40} color={colors.textMuted} />
                      <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                        No trips found.
                      </Text>
                      <TouchableOpacity
                        style={[styles.createNewBtn, { backgroundColor: colors.primary }]}
                        onPress={() => {
                          handleClose();
                          router.push('/(tabs)?openCreate=true');
                        }}
                      >
                        <Ionicons name="add" size={16} color={colors.textOnSilver || '#B5504F'} />
                        <Text style={[styles.createNewBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Create New Trip</Text>
                      </TouchableOpacity>
                    </View>
                  }
                  ListFooterComponent={
                    tripsVisibleCount < filteredTrips.length ? (
                      <View style={styles.paginationFooter}>
                        {loadingMoreTrips ? (
                          <View style={styles.footerLoadingRow}>
                            <ActivityIndicator size="small" color={colors.primary} />
                            <Text style={[styles.footerLoadingText, { color: colors.textSecondary }]}>
                              Loading more trips...
                            </Text>
                          </View>
                        ) : (
                          <TouchableOpacity
                            style={[
                              styles.loadMoreBtn,
                              { backgroundColor: colors.inputBackground, borderColor: colors.border },
                            ]}
                            onPress={handleLoadMoreTrips}
                          >
                            <Text style={[styles.loadMoreBtnText, { color: colors.primary }]}>
                              Load More Trips ({paginatedTrips.length} of {filteredTrips.length})
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ) : null
                  }
                  renderItem={({ item: trip }) => (
                    <TouchableOpacity
                      disabled={Boolean(selectedItemId)}
                      style={[
                        styles.listItemRow,
                        { borderBottomColor: colors.borderLight },
                      ]}
                      onPress={() => handleSelectTrip(trip.id)}
                    >
                      <View
                        style={[
                          styles.listAvatar,
                          { backgroundColor: colors.primaryLight },
                        ]}
                      >
                        <Ionicons name="airplane" size={18} color={colors.primary} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.itemTitle, { color: colors.text }]}>
                          {ledgerKind(trip)==='group' ? 'Group' : 'Trip'} · {trip.name}
                        </Text>
                        <Text style={[styles.itemSubtitle, { color: colors.textSecondary }]}>
                          {trip.currency || 'INR'} • {new Date(trip.created_at).toLocaleDateString()}
                        </Text>
                      </View>
                      {selectedItemId === trip.id ? (
                        <ActivityIndicator size="small" color={colors.primary} />
                      ) : (
                        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                      )}
                    </TouchableOpacity>
                  )}
                />
              )}
            </View>
          )}

          {/* STEP 2B: Friend / Single User Selector (Paginated by 10) */}
          {step === 'select_friend' && (
            <View style={styles.listSection}>
              {/* Direct "+ Add New Contact" Action Button */}
              <TouchableOpacity
                style={[
                  styles.directCreateTripBtn,
                  {
                    backgroundColor: colors.cardSecondary,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => setShowInlineAddContact(!showInlineAddContact)}
                activeOpacity={0.8}
              >
                <View style={[styles.directCreateIcon, { backgroundColor: colors.success }]}>
                  <Ionicons name="person-add" size={16} color="#FFFFFF" />
                </View>
                <View style={{ flex: 1, marginLeft: 10 }}>
                  <Text style={[styles.directCreateTitle, { color: colors.text }]}>
                    + Add New Contact
                  </Text>
                  <Text style={[styles.directCreateSub, { color: colors.textSecondary }]}>
                    Enter friend's name and split an expense 1-on-1
                  </Text>
                </View>
                <Ionicons
                  name={showInlineAddContact ? 'chevron-up' : 'chevron-down'}
                  size={18}
                  color={colors.textSecondary}
                />
              </TouchableOpacity>

              {/* Inline Add Contact Form when expanded */}
              {showInlineAddContact && (
                <View
                  style={{
                    backgroundColor: colors.cardSecondary,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 14,
                    padding: 12,
                    marginBottom: 12,
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '700', color: colors.textSecondary, marginBottom: 4, textTransform: 'uppercase' }}>
                    Friend Name *
                  </Text>
                  <TextInput
                    style={{
                      height: 40,
                      backgroundColor: colors.inputBackground,
                      borderWidth: 1,
                      borderColor: colors.border,
                      borderRadius: 10,
                      paddingHorizontal: 10,
                      color: colors.text,
                      fontSize: 14,
                      marginBottom: 8,
                    }}
                    placeholder="e.g. Rahul Sharma"
                    placeholderTextColor={colors.textMuted}
                    value={newContactName}
                    onChangeText={setNewContactName}
                    autoFocus
                  />
                  <Text style={{ fontSize: 11, fontWeight: '700', color: colors.textSecondary, marginBottom: 4, textTransform: 'uppercase' }}>
                    Phone (Optional)
                  </Text>
                  <TextInput
                    style={{
                      height: 40,
                      backgroundColor: colors.inputBackground,
                      borderWidth: 1,
                      borderColor: colors.border,
                      borderRadius: 10,
                      paddingHorizontal: 10,
                      color: colors.text,
                      fontSize: 14,
                      marginBottom: 10,
                    }}
                    placeholder="e.g. 9876543210"
                    placeholderTextColor={colors.textMuted}
                    value={newContactPhone}
                    onChangeText={setNewContactPhone}
                    keyboardType="phone-pad"
                  />
                  <TouchableOpacity
                    style={{
                      height: 40,
                      backgroundColor: colors.primary,
                      borderRadius: 10,
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexDirection: 'row',
                      gap: 6,
                      opacity: newContactName.trim() && !isSavingContact ? 1 : 0.6,
                    }}
                    onPress={handleInlineCreateContact}
                    disabled={!newContactName.trim() || isSavingContact}
                  >
                    {isSavingContact ? (
                      <ActivityIndicator size="small" color={colors.textOnSilver || '#B5504F'} />
                    ) : (
                      <>
                        <Ionicons name="arrow-forward" size={16} color={colors.textOnSilver || '#B5504F'} />
                        <Text style={{ color: colors.textOnSilver || '#B5504F', fontWeight: '700', fontSize: 13 }}>
                          Save &amp; Start Split
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              )}

              {/* Search friends */}
              <View
                style={[
                  styles.searchBox,
                  {
                    backgroundColor: colors.inputBackground,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Ionicons name="search" size={18} color={colors.textMuted} />
                <TextInput
                  style={[styles.searchInput, { color: colors.text }]}
                  placeholder="Search contacts by name or phone..."
                  placeholderTextColor={colors.textMuted}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                />
              </View>

              {!hasPermission && <Text style={{color:colors.primary,padding:10}} onPress={()=>initContacts(true)}>Allow phone contacts</Text>}
              {isProcessing || (contactsLoading && paginatedFriends.length === 0) ? (
                <View style={styles.emptyContainer}>
                  <ActivityIndicator size="large" color={colors.primary} />
                  <Text style={[styles.emptyText, { color: colors.textSecondary, marginTop: 12 }]}>
                    {isProcessing ? 'Preparing 1-on-1 split window...' : 'Loading contacts...'}
                  </Text>
                </View>
              ) : (
                <FlatList
                  data={paginatedFriends}
                  keyExtractor={item => item.id}
                  style={styles.scrollList}
                  contentContainerStyle={{
                    paddingBottom: Math.max(insets.bottom, 24) + 20,
                  }}
                  showsVerticalScrollIndicator={false}
                  onEndReached={handleLoadMoreFriends}
                  onEndReachedThreshold={0.3}
                  ListEmptyComponent={
                    <View style={styles.emptyContainer}>
                      <Ionicons name="people-outline" size={40} color={colors.textMuted} />
                      <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                        No contacts found matching "{searchQuery}"
                      </Text>
                    </View>
                  }
                  ListFooterComponent={
                    friendsVisibleCount < filteredFriends.length ? (
                      <View style={styles.paginationFooter}>
                        {loadingMoreFriends ? (
                          <View style={styles.footerLoadingRow}>
                            <ActivityIndicator size="small" color={colors.primary} />
                            <Text style={[styles.footerLoadingText, { color: colors.textSecondary }]}>
                              Loading more contacts...
                            </Text>
                          </View>
                        ) : (
                          <TouchableOpacity
                            style={[
                              styles.loadMoreBtn,
                              { backgroundColor: colors.inputBackground, borderColor: colors.border },
                            ]}
                            onPress={handleLoadMoreFriends}
                          >
                            <Text style={[styles.loadMoreBtnText, { color: colors.primary }]}>
                              Load More Contacts ({paginatedFriends.length} of {filteredFriends.length})
                            </Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ) : null
                  }
                  renderItem={({ item: friend }) => (
                    <TouchableOpacity
                      style={[
                        styles.listItemRow,
                        { borderBottomColor: colors.borderLight },
                      ]}
                      onPress={() => handleSelectFriend(friend)}
                    >
                      <View
                        style={[
                          styles.listAvatar,
                          {
                            backgroundColor: friend.isRegistered
                              ? colors.primaryLight
                              : colors.cardSecondary,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.listAvatarText,
                            {
                              color: friend.isRegistered
                                ? colors.primary
                                : colors.textSecondary,
                            },
                          ]}
                        >
                          {friend.name.charAt(0).toUpperCase()}
                        </Text>
                      </View>

                      <View style={{ flex: 1 }}>
                        <View style={styles.nameRow}>
                          <Text style={[styles.itemTitle, { color: colors.text }]}>
                            {friend.name}
                          </Text>
                          {friend.isRegistered && (
                            <View
                              style={[
                                styles.onAppBadge,
                                { backgroundColor: colors.successBg },
                              ]}
                            >
                              <Text
                                style={[styles.onAppBadgeText, { color: colors.success }]}
                              >
                                ✨ On App
                              </Text>
                            </View>
                          )}
                        </View>
                        <Text style={[styles.itemSubtitle, { color: colors.textSecondary }]}>
                          {friend.phoneNumber || 'Contact'}
                        </Text>
                      </View>

                      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                    </TouchableOpacity>
                  )}
                />
              )}
            </View>
          )}
          </View>
        )}
      </DraggableBottomSheet>
    <BillScannerModal
      visible={showBillScanner}
      onClose={handleCloseBillScanner}
    />
    </>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    justifyContent: 'flex-end',
  },
  backdropTouch: {
    flex: 1,
  },
  sheetContainer: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: moderateScale(16),
    paddingBottom: moderateScale(36),
    paddingHorizontal: moderateScale(20),
    maxHeight: '80%',
    borderTopWidth: 1,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: moderateScale(14),
  },
  backButton: {
    padding: 4,
  },
  headerTitle: {
    fontSize: scaleFont(18),
    fontWeight: '700',
  },
  closeButton: {
    padding: 4,
  },
  optionsContainer: {
    paddingVertical: moderateScale(6),
  },
  sectionSubtitle: {
    fontSize: scaleFont(13.5),
    marginBottom: moderateScale(12),
  },
  choiceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: moderateScale(12),
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: moderateScale(9),
  },
  iconCircle: {
    width: moderateScale(44),
    height: moderateScale(44),
    borderRadius: moderateScale(22),
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: moderateScale(13),
  },
  choiceTextContainer: {
    flex: 1,
  },
  choiceTitle: {
    fontSize: scaleFont(15),
    fontWeight: '700',
    marginBottom: 3,
  },
  choiceDesc: {
    fontSize: scaleFont(12.5),
    lineHeight: scaleFont(16),
  },
  listSection: {
    flex: 1,
    paddingVertical: moderateScale(6),
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: moderateScale(12),
    height: moderateScale(44),
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: moderateScale(12),
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: scaleFont(14),
  },
  scrollList: {
    flex: 1,
  },
  listItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: moderateScale(12),
    borderBottomWidth: 1,
    gap: moderateScale(12),
  },
  listAvatar: {
    width: moderateScale(42),
    height: moderateScale(42),
    borderRadius: moderateScale(21),
    alignItems: 'center',
    justifyContent: 'center',
  },
  listAvatarText: {
    fontSize: scaleFont(16),
    fontWeight: '700',
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  itemTitle: {
    fontSize: scaleFont(15),
    fontWeight: '600',
  },
  itemSubtitle: {
    fontSize: scaleFont(12),
    marginTop: 2,
  },
  onAppBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  onAppBadgeText: {
    fontSize: scaleFont(10),
    fontWeight: '700',
  },
  paginationFooter: {
    paddingVertical: moderateScale(12),
    alignItems: 'center',
  },
  footerLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  footerLoadingText: {
    fontSize: scaleFont(12),
    fontWeight: '600',
  },
  loadMoreBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  loadMoreBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: 36,
  },
  emptyText: {
    fontSize: 14,
    marginTop: 8,
    marginBottom: 16,
    textAlign: 'center',
  },
  createNewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 10,
    gap: 6,
  },
  createNewBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 14,
  },
  directCreateTripBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 12,
  },
  directCreateIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  directCreateTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  directCreateSub: {
    fontSize: 12,
    marginTop: 1,
  },
  badgePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  badgePillText: {
    fontSize: scaleFont(10),
    fontWeight: '800',
    letterSpacing: 0.4,
  },
});
