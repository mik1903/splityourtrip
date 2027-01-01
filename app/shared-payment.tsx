import PrivateImage from '../src/components/PrivateImage';
import { editAmount, reviewAmount, routedAmount, scannedAmount } from '../src/services/receiptAmountReview';
import { ReceiptAmountChoices } from '../src/components/ReceiptAmountChoices';
import type { ParsedPayment } from '../src/services/upiParser';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Image,
  Alert,
  BackHandler,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useTripStore, findMyMember } from '../src/features/trips/useTripStore';
import { useContactsStore, FriendContact } from '../src/features/contacts/useContactsStore';
import { useAuthStore } from '../src/features/auth/useAuthStore';
import { formatCurrencyAmount } from '../src/services/currency';
import { requestCloudProcessingConsent } from '../src/lib/cloudProcessingConsent';
import { extractPaymentFromScreenshot, extractPaymentFromText, getNativeSharedData, clearNativeSharedData, subscribeToSharedData, NativeSharedData } from '../src/services/receiptOcr';
import {
  computeRecentActivityMaps,
  filterGroupTrips,
  lookupFriendLastExpenseMs,
  pickTopRecentFriends,
  pickTopRecentTrips,
  syncAndroidShareShortcuts,
  getShareAvatarColor,
} from '../src/services/shareShortcutsService';
import { theme } from '../src/theme/colors';
import { useTheme } from '../src/theme/useThemeStore';
import { useResponsive } from '../src/theme/responsive';
import BillScannerModal, { ScannedBillResult } from '../src/components/BillScannerModal';

type FilterTab = 'all' | 'chats' | 'trips';
type ShareMode = 'instant_split' | 'manual_review';

interface DirectShortcutTarget {
  kind: 'friend' | 'trip';
  targetId: string;
  targetName: string;
  tripId?: string;
  phone?: string;
  profileId?: string;
}

export default function SharedPaymentScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const { scaleFont } = useResponsive();
  const primaryBtnFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';
  const {
    trips,
    expenses: storeExpenses,
    fetchTrips,
    loadTripDetails,
    addExpense,
    findOrCreateFriendSplitTrip,
    getOrCreatePersonalTrip,
  } = useTripStore();
  const { contacts, initContacts, isLoading: contactsLoading } = useContactsStore();
  const { user, profile } = useAuthStore();

  const params = useLocalSearchParams<{
    imageUri?: string;
    sharedText?: string;
    shareMode?: string;
    shortcutId?: string;
    targetKind?: string;
    targetId?: string;
    targetName?: string;
    targetTripId?: string;
    targetPhone?: string;
    targetProfileId?: string;
    amount?: string;
    amountChoices?: string;
    title?: string;
    description?: string;
    category?: string;
    receiverName?: string;
    detectedApp?: string;
    upiTxnId?: string;
    ocrAttempted?: string;
  }>();
  const [imageUri, setImageUri] = useState<string | null>(params.imageUri || null);
  const [sharedText, setSharedText] = useState<string | null>(params.sharedText || null);

  // Scanning & OCR state
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Extracted values
  const [detectedApp, setDetectedApp] = useState<ParsedPayment['app']>('unknown');
  const [draft, setDraft] = useState(() => routedAmount(params.amount, params.amountChoices));
  const scanRevision = useRef(0);
  const { amountPaise, needsChoice, canAutoSend } = reviewAmount(draft);
  const hasAmount = amountPaise !== undefined;
  const changeAmount = (text: string) => setDraft(previous => editAmount(previous, text));
  const [expenseTitle, setExpenseTitle] = useState(params.title || '');
  const [receiverName, setReceiverName] = useState(params.receiverName || '');
  const [description, setDescription] = useState(
    params.description || (params.receiverName ? `Paid to ${params.receiverName}` : '')
  );
  const [upiTxnId, setUpiTxnId] = useState(params.upiTxnId || '');
  const [suggestedCategory, setSuggestedCategory] = useState<string>(params.category || 'General');

  // UI state
  const [shareMode, setShareMode] = useState<ShareMode>(
    params.shareMode === 'manual_review' ? 'manual_review' : 'instant_split'
  );
  const [directShortcutTarget, setDirectShortcutTarget] = useState<DirectShortcutTarget | null>(() => {
    if ((params.targetKind === 'friend' || params.targetKind === 'trip') && params.targetId) {
      return {
        kind: params.targetKind,
        targetId: params.targetId,
        targetName: params.targetName || 'Quick Split',
        tripId: params.targetTripId || undefined,
        phone: params.targetPhone || undefined,
        profileId: params.targetProfileId || undefined,
      };
    }
    return null;
  });
  const autoDispatchedShortcutRef = useRef(false);
  const [showEditFields, setShowEditFields] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [isNavigating, setIsNavigating] = useState(false);
  const destinationDisabled = isNavigating || isScanning || needsChoice ||
    (!hasAmount && (shareMode === 'instant_split' || !!draft.amount));
  const [selectedDestinationId, setSelectedDestinationId] = useState<string | null>(null);
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [tripLastExpenseAt, setTripLastExpenseAt] = useState<Record<string, number>>({});
  const [friendLastExpenseAt, setFriendLastExpenseAt] = useState<Record<string, number>>({});

  // Initialize contacts, trips, and recent expense activity
  useEffect(() => {
    initContacts();
    const currentId = user?.id || profile?.id;
    if (currentId) {
      useContactsStore.getState().fetchFriendsSummary(currentId);
      if (trips.length === 0) {
        fetchTrips(currentId);
      }
    }
  }, [user?.id, profile?.id]);

  // Compute recent splits maps & refresh Android Direct Share shortcuts
  useEffect(() => {
    let cancelled = false;
    async function loadRecentMaps() {
      const currentId = user?.id || profile?.id;
      const maps = await computeRecentActivityMaps({
        trips,
        storeExpenses,
        userId: currentId,
        includeRemote: true,
      });
      if (!cancelled) {
        setTripLastExpenseAt(maps.tripLastExpenseAt);
        setFriendLastExpenseAt(maps.friendLastExpenseAt);
      }
      if (trips.length > 0 && currentId) {
        syncAndroidShareShortcuts({
          trips,
          contacts,
          storeExpenses,
          userId: currentId,
        }).catch(() => {});
      }
    }
    loadRecentMaps();
    return () => {
      cancelled = true;
    };
  }, [trips, contacts, storeExpenses, user?.id, profile?.id]);

  // Handle hardware back press gracefully
  useEffect(() => {
    const handleBackPress = () => {
      if (router.canGoBack()) {
        router.back();
        return true;
      }
      router.replace('/(tabs)');
      return true;
    };

    const sub = BackHandler.addEventListener('hardwareBackPress', handleBackPress);
    return () => sub.remove();
  }, [router]);

  const applyIncomingNativeMeta = useCallback((data: Partial<NativeSharedData>) => {
    autoDispatchedShortcutRef.current = false;
    if (data.shareMode === 'manual_review' || data.shareMode === 'instant_split') {
      setShareMode(data.shareMode);
    }
    if ((data.targetKind === 'friend' || data.targetKind === 'trip') && data.targetId) {
      setShareMode('instant_split');
      setDirectShortcutTarget({
        kind: data.targetKind,
        targetId: data.targetId,
        targetName: data.targetName || 'Quick Split',
        tripId: data.targetTripId || undefined,
        phone: data.targetPhone || undefined,
        profileId: data.targetProfileId || undefined,
      });
    } else setDirectShortcutTarget(null);
  }, []);

  // Subscribe to shared data events if another image is shared while this screen is open
  useEffect(() => {
    const unsub = subscribeToSharedData(data => {
      applyIncomingNativeMeta(data);
      if (data.imageUri) {
        setImageUri(data.imageUri);
        runOcrOnUri(data.imageUri, data.sharedText);
      } else if (data.sharedText) {
        setImageUri(null);
        setSharedText(data.sharedText);
        runParsingOnText(data.sharedText);
      }
    });
    return () => unsub();
  }, [applyIncomingNativeMeta]);

  // Check for shared image or text from Android SEND Intent or route params
  useEffect(() => {
    const revision = ++scanRevision.current;
    setDraft(routedAmount(params.amount, params.amountChoices));
    setIsScanning(false);
    async function checkIncoming() {
      let currentUri = params.imageUri || null;
      let currentText = params.sharedText || null;

      applyIncomingNativeMeta({
        shareMode:
          params.shareMode === 'manual_review' || params.shareMode === 'instant_split'
            ? params.shareMode
            : undefined,
        targetKind:
          params.targetKind === 'friend' || params.targetKind === 'trip'
            ? params.targetKind
            : undefined,
        targetId: params.targetId || undefined,
        targetName: params.targetName || undefined,
        targetTripId: params.targetTripId || undefined,
        targetPhone: params.targetPhone || undefined,
        targetProfileId: params.targetProfileId || undefined,
      });

      if (!currentUri && !currentText) {
        const nativeData = await getNativeSharedData();
        if (revision !== scanRevision.current) return;
        applyIncomingNativeMeta(nativeData);
        if (nativeData.imageUri) currentUri = nativeData.imageUri;
        if (nativeData.sharedText) currentText = nativeData.sharedText;
        await clearNativeSharedData();
      } else {
        await clearNativeSharedData();
      }

      if (revision !== scanRevision.current) return;
      setImageUri(currentUri);
      setSharedText(currentText);

      // If already scanned in BillScannerModal (with or without a detected amount), don't re-run OCR!
      if (params.amount || params.amountChoices || params.ocrAttempted === '1') {
        setShowEditFields(!params.amount || !!params.amountChoices);
        if (params.title) setExpenseTitle(params.title);
        if (params.description) {
          setDescription(params.description);
        } else if (params.receiverName) {
          setDescription(`Paid to ${params.receiverName}`);
        }
        if (params.category) setSuggestedCategory(params.category);
        if (params.receiverName) setReceiverName(params.receiverName);
        if (params.upiTxnId) setUpiTxnId(params.upiTxnId);
        if (params.detectedApp) setDetectedApp(params.detectedApp as any);
        return;
      }

      if (currentUri) {
        runOcrOnUri(currentUri, currentText);
      } else if (currentText) {
        runParsingOnText(currentText);
      }
    }
    checkIncoming();
    return () => { ++scanRevision.current; };
  }, [params.imageUri, params.sharedText, params.amount, params.amountChoices, params.ocrAttempted, params.detectedApp, params.targetId]);

  const applyParsedPayment = (parsed: ParsedPayment) => {
    setDetectedApp(parsed.app || 'unknown');
    setReceiverName(parsed.receiverName || '');
    setUpiTxnId(parsed.upiTxnId || '');
    setShowEditFields(!parsed.amountPaise);
    setDraft(scannedAmount(parsed));
    if (parsed.receiverName) {
      setDescription(`Paid to ${parsed.receiverName}`);
    } else if (parsed.billNumber) {
      setDescription(`Bill #${parsed.billNumber}`);
    } else if (parsed.app === 'super.money') {
      setDescription('Payment via super.money');
    } else if (parsed.app && parsed.app !== 'unknown') {
      setDescription(`Payment via ${parsed.app.toUpperCase()}`);
    } else {
      setDescription('UPI Payment');
    }
    if (parsed.suggestedCategory) {
      setSuggestedCategory(parsed.suggestedCategory);
    }
  };

  // Run OCR on the selected/shared image (combined with sharedText if available)
  const runOcrOnUri = async (uri: string, extraText?: string | null) => {
    const revision = ++scanRevision.current;
    try {
      setIsScanning(true);
      setScanError(null);
      setDraft({ amount: '' });
      setDetectedApp('unknown');
      setReceiverName('');
      setUpiTxnId('');
      setSharedText(extraText || null);
      const allowCloud = await requestCloudProcessingConsent('receipt');
      if (revision !== scanRevision.current) return;
      const result = await extractPaymentFromScreenshot(uri, extraText, { allowCloud });
      if (revision === scanRevision.current) applyParsedPayment(result.parsed);
    } catch (e: any) {
      if (revision !== scanRevision.current) return;
      console.log('Error scanning receipt:', e);
      setShowEditFields(true);
      setScanError('Could not auto-read receipt text. You can still fill in the details.');
    } finally {
      if (revision === scanRevision.current) setIsScanning(false);
    }
  };

  // Run parser on plain text message/link
  const runParsingOnText = (text: string) => {
    ++scanRevision.current;
    setDraft({ amount: '' });
    try {
      setIsScanning(true);
      setScanError(null);
      const parsed = extractPaymentFromText(text);
      applyParsedPayment(parsed);
    } catch (e: any) {
      console.log('Error parsing text:', e);
    } finally {
      setIsScanning(false);
    }
  };

  // Pick or scan another bill/screenshot
  const handlePickScreenshot = () => {
    setShowScannerModal(true);
  };

  // Deduplicated group trips (excluding 1-on-1 friend splits & personal space)
  const groupTrips = useMemo(() => filterGroupTrips(trips), [trips]);

  // Helper to resolve latest expense timestamp (ms) for a friend
  const getFriendLastExpenseMs = useCallback(
    (contact: FriendContact) => lookupFriendLastExpenseMs(contact, friendLastExpenseAt),
    [friendLastExpenseAt]
  );

  // Top 2 latest group trips (prioritizing trips with most recent expense, fallback updated/created date)
  const recentGroupTrips = useMemo(
    () => pickTopRecentTrips(groupTrips, tripLastExpenseAt, 2),
    [groupTrips, tripLastExpenseAt]
  );

  // Top 2 friends who most recently shared an expense (fallback recent chat activity)
  const recentSharedFriends = useMemo(
    () => pickTopRecentFriends(contacts, friendLastExpenseAt, 2),
    [contacts, friendLastExpenseAt]
  );

  // Filtered lists based on search
  const filteredContacts = useMemo(() => {
    if (!searchQuery.trim()) return contacts;
    const q = searchQuery.toLowerCase().trim();
    return contacts.filter(
      c =>
        c.name.toLowerCase().includes(q) ||
        (c.phoneNumber && c.phoneNumber.includes(q))
    );
  }, [contacts, searchQuery]);

  const filteredTrips = useMemo(() => {
    if (!searchQuery.trim()) return groupTrips;
    const q = searchQuery.toLowerCase().trim();
    return groupTrips.filter(t => t.name.toLowerCase().includes(q));
  }, [groupTrips, searchQuery]);

  const currentUserPhone =
    profile?.phone_number ||
    (user as any)?.phone ||
    (user as any)?.user_metadata?.phone_number ||
    null;

  const openManualExpenseForm = (opts: {
    tripId: string;
    paymentDesc: string;
    prefillReceiver: string;
  }) => {
    if (isScanning || needsChoice) return;
    const cleanTitle = expenseTitle.trim();
    const cleanNotes = opts.paymentDesc.trim();
    router.push({
      pathname: '/trip/[id]/add',
      params: {
        id: opts.tripId,
        prefillAmount: draft.amount,
        prefillTitle: cleanTitle,
        prefillNotes: cleanNotes,
        prefillDescription: cleanTitle || cleanNotes,
        prefillReceiver: opts.prefillReceiver,
        prefillCategory: suggestedCategory,
        upiTxnId: upiTxnId,
        paymentApp: detectedApp,
        attachmentUri: imageUri || '',
        fromShare: 'true',
      },
    });
  };

  const navigateAfterDirectSave = (opts: {
    tripId: string;
    isFriendSplit: boolean;
    friend?: FriendContact;
  }) => {
    if (opts.isFriendSplit) {
      const storeMembers = useTripStore.getState().members.filter(m => m.trip_id === opts.tripId);
      const myMem = findMyMember(storeMembers, user?.id, currentUserPhone);
      const otherMember = myMem
        ? storeMembers.find(m => m.id !== myMem.id)
        : storeMembers.find(m => user?.id && m.profile_id !== user.id && m.user_id !== user.id) ||
          storeMembers.find(m => m.role !== 'admin');

      const friendDisplayName =
        opts.friend?.name?.trim() ||
        (otherMember?.display_name && otherMember.display_name.trim().toLowerCase() !== 'you'
          ? otherMember.display_name
          : null) ||
        'Friend';

      router.replace({
        pathname: '/chat/[id]',
        params: {
          id: opts.tripId,
          friendName: friendDisplayName,
          friendPhone: otherMember?.phone_number || opts.friend?.phoneNumber || '',
          friendId: otherMember?.id || opts.friend?.profileId || opts.friend?.id || '',
        },
      });
    } else {
      router.replace(`/trip/${opts.tripId}`);
    }
  };

  const saveDirectEqualSplit = async (opts: {
    tripId: string;
    paymentDesc: string;
    prefillReceiver: string;
    isFriendSplit: boolean;
    friend?: FriendContact;
  }) => {
    if (isScanning || !amountPaise) {
      setShowEditFields(true);
      Alert.alert(
        'Enter Amount',
        'Please enter a valid payment amount above for a direct 50/50 entry, or switch to Review & Submit.'
      );
      return;
    }

    await loadTripDetails(opts.tripId);
    const tripMembers = useTripStore.getState().members.filter(m => m.trip_id === opts.tripId);
    const activeUserId = user?.id || profile?.id || 'local_user';
    const myMember = findMyMember(tripMembers, user?.id || profile?.id, currentUserPhone);
    const participantMemberIds = Array.from(new Set(tripMembers.map(m => m.id).filter(Boolean)));

    if (!myMember || participantMemberIds.length === 0) {
      openManualExpenseForm({
        tripId: opts.tripId,
        paymentDesc: opts.paymentDesc,
        prefillReceiver: opts.prefillReceiver,
      });
      return;
    }

    const resolvedTitle = expenseTitle.trim() || opts.paymentDesc.trim() || 'Shared Payment';
    const resolvedNotes =
      expenseTitle.trim() && opts.paymentDesc.trim() && opts.paymentDesc.trim() !== expenseTitle.trim()
        ? opts.paymentDesc.trim()
        : null;

    const saved = await addExpense({
      tripId: opts.tripId,
      paidByMemberId: myMember.id,
      amountPaise,
      description: resolvedTitle,
      notes: resolvedNotes,
      paidTo: receiverName.trim() || null,
      category: suggestedCategory || 'General',
      paymentMode: 'upi',
      splitType: 'equal',
      participantMemberIds,
      upiTxnId: upiTxnId || undefined,
      attachmentUrl: imageUri || null,
      attachmentName: imageUri ? 'Payment Receipt' : null,
      attachmentType: imageUri ? 'image' : null,
      userId: activeUserId,
    });

    if (!saved) {
      Alert.alert('Save Failed', 'Could not create direct split entry. Opening review form instead.');
      openManualExpenseForm({
        tripId: opts.tripId,
        paymentDesc: opts.paymentDesc,
        prefillReceiver: opts.prefillReceiver,
      });
      return;
    }

    syncAndroidShareShortcuts({
      trips: useTripStore.getState().trips,
      contacts: useContactsStore.getState().contacts,
      storeExpenses: useTripStore.getState().expenses,
      userId: activeUserId,
    }).catch(() => {});

    navigateAfterDirectSave({
      tripId: opts.tripId,
      isFriendSplit: opts.isFriendSplit,
      friend: opts.friend,
    });
  };

  // Handle selecting a friend (50/50 instant chat entry OR review form)
  const handleSelectFriend = async (friend: FriendContact) => {
    if (destinationDisabled) return;
    setIsNavigating(true);
    setSelectedDestinationId(friend.id);

    try {
      const targetTrip = await findOrCreateFriendSplitTrip(friend);
      if (targetTrip) {
        const paymentDesc =
          description.trim() ||
          (receiverName ? `Paid to ${receiverName}` : `Payment with ${friend.name}`);
        if (shareMode === 'instant_split') {
          await saveDirectEqualSplit({
            tripId: targetTrip.id,
            paymentDesc,
            prefillReceiver: receiverName.trim() || friend.name.trim(),
            isFriendSplit: true,
            friend,
          });
        } else {
          openManualExpenseForm({
            tripId: targetTrip.id,
            paymentDesc,
            prefillReceiver: receiverName.trim() || friend.name.trim(),
          });
        }
      }
    } catch (e) {
      console.log('Error routing to friend trip:', e);
      Alert.alert('Error', 'Could not process expense for this friend.');
    } finally {
      setIsNavigating(false);
      setSelectedDestinationId(null);
    }
  };

  // Handle selecting Personal Expense (You)
  const handleSelectPersonal = async () => {
    if (destinationDisabled) return;
    setIsNavigating(true);
    setSelectedDestinationId('__personal__');

    try {
      const personalTrip = await getOrCreatePersonalTrip();
      if (personalTrip) {
        const paymentDesc =
          description.trim() ||
          (receiverName ? `Paid to ${receiverName}` : 'Personal Expense');
        openManualExpenseForm({
          tripId: personalTrip.id,
          paymentDesc,
          prefillReceiver: receiverName || 'You',
        });
      }
    } catch (e) {
      console.log('Error routing to personal trip:', e);
      Alert.alert('Error', 'Could not open personal expense.');
    } finally {
      setIsNavigating(false);
      setSelectedDestinationId(null);
    }
  };

  // Handle selecting a group trip (50/50 equal split entry OR review form)
  const handleSelectTrip = async (tripId: string) => {
    if (destinationDisabled) return;
    setIsNavigating(true);
    setSelectedDestinationId(tripId);

    try {
      const paymentDesc =
        description.trim() ||
        (receiverName ? `Paid to ${receiverName}` : 'UPI Payment');
      if (shareMode === 'instant_split') {
        await saveDirectEqualSplit({
          tripId,
          paymentDesc,
          prefillReceiver: receiverName,
          isFriendSplit: false,
        });
      } else {
        openManualExpenseForm({
          tripId,
          paymentDesc,
          prefillReceiver: receiverName,
        });
      }
    } catch (e) {
      console.log('Error routing to group trip:', e);
      Alert.alert('Error', 'Could not process expense for this trip.');
    } finally {
      setIsNavigating(false);
      setSelectedDestinationId(null);
    }
  };

  // Execute 50/50 split directly for a friend or trip chosen via Android's Direct Share row
  const dispatchDirectShortcutTarget = async (target: DirectShortcutTarget) => {
      if (isNavigating || isScanning || !amountPaise) return;
      setIsNavigating(true);
      setSelectedDestinationId(target.targetId);

      try {
        if (target.kind === 'trip') {
          const tripId = target.tripId || target.targetId;
          const paymentDesc =
            description.trim() ||
            (receiverName ? `Paid to ${receiverName}` : 'UPI Payment');
          await saveDirectEqualSplit({
            tripId,
            paymentDesc,
            prefillReceiver: receiverName,
            isFriendSplit: false,
          });
        } else {
          const matchedContact =
            contacts.find(c => c.id === target.targetId) || {
              id: target.targetId,
              name: target.targetName,
              phoneNumber: target.phone,
              profileId: target.profileId,
              isRegistered: Boolean(target.profileId),
              defaultTripId: target.tripId,
            };

          const resolvedTrip = target.tripId
            ? trips.find(t => t.id === target.tripId) || (await findOrCreateFriendSplitTrip(matchedContact))
            : await findOrCreateFriendSplitTrip(matchedContact);

          if (resolvedTrip) {
            const paymentDesc =
              description.trim() ||
              (receiverName ? `Paid to ${receiverName}` : `Payment with ${matchedContact.name}`);
            await saveDirectEqualSplit({
              tripId: resolvedTrip.id,
              paymentDesc,
              prefillReceiver: receiverName.trim() || matchedContact.name.trim(),
              isFriendSplit: true,
              friend: matchedContact,
            });
          }
        }
      } catch (e) {
        console.log('Error dispatching direct share target:', e);
        Alert.alert('Error', 'Could not post direct split for this shortcut.');
      } finally {
        setIsNavigating(false);
        setSelectedDestinationId(null);
      }
  };

  // Auto-submit once OCR completes when launched via a Direct Share contact/trip shortcut
  useEffect(() => {
    if (!directShortcutTarget || isScanning || isNavigating || autoDispatchedShortcutRef.current) {
      return;
    }
    if (canAutoSend && shareMode === 'instant_split') {
      autoDispatchedShortcutRef.current = true;
      dispatchDirectShortcutTarget(directShortcutTarget);
    }
  }, [directShortcutTarget, isScanning, isNavigating, canAutoSend, shareMode, dispatchDirectShortcutTarget]);

  const renderFriendRow = (
    contact: FriendContact,
    idx: number,
    options?: { keyPrefix?: string; badgeLabel?: string; subtitle?: string }
  ) => {
    const isSelected = selectedDestinationId === contact.id;
    const initials = (contact.name || '?')
      .split(' ')
      .map(w => w[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
    const badgeLabel =
      options?.badgeLabel || (shareMode === 'instant_split' ? '50/50 Instant' : 'Single Split');
    const subtitle =
      options?.subtitle ||
      contact.phoneNumber ||
      (shareMode === 'instant_split' ? 'Tap for instant 50/50 chat entry' : 'Tap to review and submit');

    return (
      <TouchableOpacity
        key={`${options?.keyPrefix || ''}${contact.id}`}
        style={[
          styles.itemRow,
          idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
          isSelected && { backgroundColor: colors.primaryLight },
        ]}
        onPress={() => handleSelectFriend(contact)}
        disabled={destinationDisabled}
        activeOpacity={0.7}
      >
        <View style={[styles.avatarCircle, { backgroundColor: getShareAvatarColor(contact.name) }]}>
          <Text style={styles.avatarInitials}>{initials}</Text>
        </View>

        <View style={styles.itemDetails}>
          <View style={styles.itemNameRow}>
            <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={1}>
              {contact.name}
            </Text>
            <View style={[styles.chatBadge, { backgroundColor: isDark ? '#1E293B' : '#F1F5F9' }]}>
              <Text style={[styles.chatBadgeText, { color: colors.textSecondary }]}>
                {badgeLabel}
              </Text>
            </View>
          </View>
          <Text style={[styles.itemSub, { color: colors.textSecondary }]} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>

        {isSelected ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <View style={[styles.sendCircle, { backgroundColor: colors.primaryLight }]}>
            <Ionicons
              name={shareMode === 'instant_split' ? 'flash' : 'arrow-forward'}
              size={16}
              color={colors.primary}
            />
          </View>
        )}
      </TouchableOpacity>
    );
  };

  const renderTripRow = (
    trip: (typeof groupTrips)[number],
    idx: number,
    options?: { keyPrefix?: string; badgeLabel?: string; subtitle?: string }
  ) => {
    const isSelected = selectedDestinationId === trip.id;
    const badgeLabel =
      options?.badgeLabel || (shareMode === 'instant_split' ? '50/50 Equal' : 'Group Trip');
    const subtitle =
      options?.subtitle ||
      `${trip.description ? `${trip.description} • ` : ''}${
        shareMode === 'instant_split' ? 'Direct equal split to trip chat' : 'Split among trip members'
      }`;

    return (
      <TouchableOpacity
        key={`${options?.keyPrefix || ''}${trip.id}`}
        style={[
          styles.itemRow,
          idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
          isSelected && { backgroundColor: colors.primaryLight },
        ]}
        onPress={() => handleSelectTrip(trip.id)}
        disabled={destinationDisabled}
        activeOpacity={0.7}
      >
        <View style={[styles.tripIconCircle, { backgroundColor: colors.primaryLight }]}>
          <Ionicons name="airplane" size={20} color={colors.primary} />
        </View>

        <View style={styles.itemDetails}>
          <View style={styles.itemNameRow}>
            <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={1}>
              {trip.name}
            </Text>
            <View style={[styles.tripBadge, { backgroundColor: isDark ? '#1E293B' : '#EFF6FF' }]}>
              <Text style={[styles.tripBadgeText, { color: colors.primary }]}>
                {badgeLabel}
              </Text>
            </View>
          </View>
          <Text style={[styles.itemSub, { color: colors.textSecondary }]} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>

        {isSelected ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <View style={[styles.sendCircle, { backgroundColor: colors.primaryLight }]}>
            <Ionicons
              name={shareMode === 'instant_split' ? 'flash' : 'arrow-forward'}
              size={16}
              color={colors.primary}
            />
          </View>
        )}
      </TouchableOpacity>
    );
  };

  const getAppBadgeColor = (app: string) => {
    switch (app) {
      case 'super.money':
        return { bg: '#ECFDF5', text: '#059669', border: '#10B981', label: 'super.money' };
      case 'gpay':
        return { bg: '#E8F0FE', text: '#1A73E8', border: '#4285F4', label: 'Google Pay' };
      case 'phonepe':
        return { bg: '#F3E8FF', text: '#6739B7', border: '#9C27B0', label: 'PhonePe' };
      case 'paytm':
        return { bg: '#E0F7FA', text: '#0082CA', border: '#00BAF2', label: 'Paytm' };
      case 'cred':
        return { bg: '#FEE2E2', text: '#B91C1C', border: '#EF4444', label: 'CRED' };
      case 'bhim':
        return { bg: '#FEF3C7', text: '#B45309', border: '#F59E0B', label: 'BHIM UPI' };
      case 'navi':
        return { bg: '#FFF7ED', text: '#C2410C', border: '#FB923C', label: 'Navi UPI' };
      case 'amazon_pay':
        return { bg: '#FFFBEB', text: '#D97706', border: '#F59E0B', label: 'Amazon Pay' };
      case 'whatsapp':
        return { bg: '#F0FDF4', text: '#15803D', border: '#22C55E', label: 'WhatsApp Pay' };
      default:
        return { bg: colors.primaryLight, text: colors.primaryDark, border: colors.primary, label: 'Bill / Receipt' };
    }
  };

  const badge = getAppBadgeColor(detectedApp);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen
        options={{
          title: 'Link Payment Expense',
          headerStyle: { backgroundColor: colors.card },
          headerTintColor: colors.text,
          headerShadowVisible: false,
          headerLeft: () => (
            <TouchableOpacity
              onPress={() => {
                if (router.canGoBack()) {
                  router.back();
                } else {
                  router.replace('/(tabs)');
                }
              }}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              style={{ paddingRight: 10, paddingVertical: 4 }}
            >
              <Ionicons
                name={router.canGoBack() ? (Platform.OS === 'ios' ? 'chevron-back' : 'arrow-back') : 'close'}
                size={24}
                color={colors.text}
              />
            </TouchableOpacity>
          ),
        }}
      />

      <ScrollView
        style={[styles.container, { backgroundColor: colors.background }]}
        contentContainerStyle={[
          styles.content,
          {
            maxWidth: 840,
            width: '100%',
            alignSelf: 'center',
            paddingBottom: Math.max(insets.bottom, 24) + 60,
          },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {/* TOP RECEIPT SUMMARY CARD */}
        <View
          style={[
            styles.receiptCard,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          {isScanning ? (
            <View style={styles.scanningBox}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={[styles.scanningTitle, { color: colors.text }]}>
                Scanning Receipt with AI OCR...
              </Text>
              <Text style={[styles.scanningSub, { color: colors.textSecondary }]}>
                Auto-detecting amount, receiver, and UPI transaction ID
              </Text>
            </View>
          ) : (
            <View>
              {/* Top Row: Thumbnail + App Badge + Amount */}
              <View style={styles.receiptTopRow}>
                {imageUri ? (
                  <PrivateImage source={{ uri: imageUri }} style={styles.thumbnail} />
                ) : (
                  <View style={[styles.thumbnailPlaceholder, { backgroundColor: colors.inputBackground }]}>
                    <Ionicons name="receipt-outline" size={32} color={colors.textSecondary} />
                  </View>
                )}

                <View style={styles.receiptDetails}>
                  <View style={styles.badgeRow}>
                    <View
                      style={[
                        styles.appBadge,
                        { backgroundColor: badge.bg, borderColor: badge.border },
                      ]}
                    >
                      <Ionicons name="sparkles" size={12} color={badge.text} />
                      <Text style={[styles.appBadgeText, { color: badge.text }]}>
                        {badge.label}
                      </Text>
                    </View>

                    <TouchableOpacity
                      onPress={handlePickScreenshot}
                      style={[styles.changeBtn, { backgroundColor: colors.inputBackground }]}
                    >
                      <Ionicons name="image-outline" size={14} color={colors.primary} />
                      <Text style={[styles.changeBtnText, { color: colors.primary }]}>Change</Text>
                    </TouchableOpacity>
                  </View>

                  <Text
                    style={[styles.detectedAmount, { color: colors.text, fontSize: scaleFont(28) }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    {hasAmount
                      ? formatCurrencyAmount(amountPaise, 'INR')
                      : '₹ --'}
                  </Text>


                  {expenseTitle.trim() ? (
                    <Text style={[styles.detectedReceiver, { color: colors.text, fontWeight: '700' }]} numberOfLines={1}>
                      {expenseTitle.trim()}
                    </Text>
                  ) : null}

                  {receiverName && hasAmount ? (
                    <Text style={[styles.detectedReceiver, { color: colors.textSecondary }]} numberOfLines={1}>
                      Paid to <Text style={{ fontWeight: '700', color: colors.text }}>{receiverName}</Text>
                    </Text>
                  ) : description ? (
                    <Text style={[styles.detectedReceiver, { color: colors.textSecondary }]} numberOfLines={1}>
                      {description}
                    </Text>
                  ) : (
                    <Text style={[styles.detectedReceiver, { color: colors.textSecondary }]}>
                      {detectedApp === 'unknown' ? 'Bill / Receipt' : 'UPI Payment'}
                    </Text>
                  )}

                  {upiTxnId ? (
                    <Text style={[styles.detectedUpi, { color: colors.textMuted }]} numberOfLines={1}>
                      UPI Ref: {upiTxnId}
                    </Text>
                  ) : null}
                </View>
              </View>

              {sharedText ? (
                <View
                  style={{
                    marginTop: 10,
                    padding: 8,
                    borderRadius: 8,
                    backgroundColor: colors.inputBackground,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Ionicons name="chatbox-ellipses-outline" size={14} color={colors.textSecondary} />
                  <Text
                    style={{ fontSize: 12, color: colors.textSecondary, flex: 1 }}
                    numberOfLines={2}
                  >
                    {sharedText}
                  </Text>
                </View>
              ) : null}

              <ReceiptAmountChoices draft={draft} currency="INR" onChange={changeAmount} />
              {/* Action row: Toggle edit fields */}
              <View style={[styles.cardDivider, { backgroundColor: colors.border }]} />
              <View style={styles.cardActionRow}>
                <View style={styles.detectedTag}>
                  <Ionicons name={hasAmount ? 'checkmark-circle' : 'alert-circle'} size={16} color={hasAmount ? colors.success : colors.danger} />
                  <Text style={[styles.detectedTagText, { color: hasAmount ? colors.success : colors.danger }]}>
                    {hasAmount ? 'Review amount before linking' : needsChoice ? 'Choose or enter an amount' : 'Enter a valid amount'}
                  </Text>
                </View>

                <TouchableOpacity
                  onPress={() => setShowEditFields(!showEditFields)}
                  style={styles.editToggleBtn}
                >
                  <Ionicons
                    name={showEditFields ? 'chevron-up' : 'create-outline'}
                    size={16}
                    color={colors.primary}
                  />
                  <Text style={[styles.editToggleText, { color: colors.primary }]}>
                    {showEditFields ? 'Hide Details' : 'Edit Fields'}
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Expandable Manual Edit Inputs */}
              {showEditFields && (
                <View style={styles.editInputsContainer}>
                  <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>Amount (₹)</Text>
                  <TextInput
                    style={[
                      styles.input,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.text },
                    ]}
                    value={draft.amount}
                    onChangeText={changeAmount}
                    keyboardType="decimal-pad"
                  />


                  <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>Title</Text>
                  <TextInput
                    style={[
                      styles.input,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.text },
                    ]}
                    value={expenseTitle}
                    onChangeText={setExpenseTitle}
                    placeholder="e.g. Dinner, Cab, Groceries"
                    placeholderTextColor={colors.textMuted}
                  />

                  <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>Description</Text>
                  <TextInput
                    style={[
                      styles.input,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.text },
                    ]}
                    value={description}
                    onChangeText={setDescription}
                    placeholder="e.g. Paid to merchant"
                    placeholderTextColor={colors.textMuted}
                  />

                  <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>Paid To / Receiver</Text>
                  <TextInput
                    style={[
                      styles.input,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.text },
                    ]}
                    value={receiverName}
                    onChangeText={text => {
                      setReceiverName(text);
                      if (!description.trim() || /^Paid\s*to\s+/i.test(description.trim())) {
                        setDescription(text.trim() ? `Paid to ${text.trim()}` : '');
                      }
                    }}
                  />

                  <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>UPI Transaction ID</Text>
                  <TextInput
                    style={[
                      styles.input,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.text },
                    ]}
                    value={upiTxnId}
                    onChangeText={setUpiTxnId}
                  />
                </View>
              )}
            </View>
          )}
        </View>

        {/* DIRECT SHARE TARGET QUICK CONFIRM BANNER (shown if launched from OS Share Shortcut and awaiting amount) */}
        {directShortcutTarget && (
          <View
            style={[
              styles.directBannerCard,
              { backgroundColor: colors.card, borderColor: colors.primary },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.directBannerTitle, { color: colors.text }]} numberOfLines={1}>
                Quick 50/50 to {directShortcutTarget.targetName}
              </Text>
              <Text style={[styles.directBannerSub, { color: colors.textSecondary }]}>
                {isScanning
                  ? 'Reading amount from screenshot...'
                  : 'Enter or confirm the amount above, then tap Send'}
              </Text>
            </View>
            <TouchableOpacity
              style={[styles.directBannerBtn, { backgroundColor: colors.primary, opacity: hasAmount ? 1 : 0.5 }]}
              onPress={() => dispatchDirectShortcutTarget(directShortcutTarget)}
              disabled={isNavigating || isScanning || !hasAmount}
              activeOpacity={0.85}
            >
              {isNavigating ? (
                <ActivityIndicator size="small" color={primaryBtnFg} />
              ) : (
                <Text style={[styles.directBannerBtnText, { color: primaryBtnFg }]}>
                  Send 50/50
                </Text>
              )}
            </TouchableOpacity>
          </View>
        )}

        {/* SHARE OPTION SELECTOR (50/50 DIRECT ENTRY vs MANUAL REVIEW) */}
        <View
          style={[
            styles.shareModeCard,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={styles.shareModeHeader}>
            <Ionicons name="options-outline" size={16} color={colors.primary} />
            <Text style={[styles.shareModeHeading, { color: colors.text }]}>
              Choose How to Split
            </Text>
          </View>

          <View style={styles.shareModeRow}>
            <TouchableOpacity
              style={[
                styles.shareModeOption,
                {
                  backgroundColor:
                    shareMode === 'instant_split' ? colors.primary : colors.inputBackground,
                  borderColor:
                    shareMode === 'instant_split' ? colors.primary : colors.border,
                },
              ]}
              onPress={() => setShareMode('instant_split')}
              activeOpacity={0.8}
            >
              <View style={styles.shareModeOptionTop}>
                <Ionicons
                  name="flash"
                  size={16}
                  color={shareMode === 'instant_split' ? primaryBtnFg : colors.primary}
                />
                <Text
                  style={[
                    styles.shareModeTitle,
                    { color: shareMode === 'instant_split' ? primaryBtnFg : colors.text },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.76}
                >
                  50/50 Direct
                </Text>
              </View>
              <Text
                style={[
                  styles.shareModeDesc,
                  {
                    color:
                      shareMode === 'instant_split'
                        ? primaryBtnFg
                        : colors.textSecondary,
                    opacity: shareMode === 'instant_split' ? 0.9 : 1,
                  },
                ]}
              >
                Tap a friend or trip to post equal split straight to chat
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.shareModeOption,
                {
                  backgroundColor:
                    shareMode === 'manual_review' ? colors.primary : colors.inputBackground,
                  borderColor:
                    shareMode === 'manual_review' ? colors.primary : colors.border,
                },
              ]}
              onPress={() => setShareMode('manual_review')}
              activeOpacity={0.8}
            >
              <View style={styles.shareModeOptionTop}>
                <Ionicons
                  name="create-outline"
                  size={16}
                  color={shareMode === 'manual_review' ? primaryBtnFg : colors.primary}
                />
                <Text
                  style={[
                    styles.shareModeTitle,
                    { color: shareMode === 'manual_review' ? primaryBtnFg : colors.text },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.76}
                >
                  Review & Submit
                </Text>
              </View>
              <Text
                style={[
                  styles.shareModeDesc,
                  {
                    color:
                      shareMode === 'manual_review'
                        ? primaryBtnFg
                        : colors.textSecondary,
                    opacity: shareMode === 'manual_review' ? 0.9 : 1,
                  },
                ]}
              >
                Open full expense form to edit details and submit manually
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* SECTION HEADER: DESTINATION PICKER */}
        <View style={styles.destinationHeader}>
          <Text style={[styles.destinationTitle, { color: colors.text }]}>
            Send / Link Expense To
          </Text>
          <Text style={[styles.destinationSubtitle, { color: colors.textSecondary }]}>
            {shareMode === 'instant_split'
              ? 'Tap any friend or trip to create a 50/50 split entry directly in chat'
              : 'Select a contact or group trip to review details & submit manually'}
          </Text>
        </View>

        {/* SEARCH BAR */}
        <View
          style={[
            styles.searchBar,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <Ionicons name="search" size={20} color={colors.textSecondary} />
          <TextInput
            style={[styles.searchInput, { color: colors.text }]}
            placeholder="Search contacts or trips..."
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

        {/* FILTER CHIPS (All / Chats / Trips) */}
        <View style={styles.filterChipsRow}>
          <TouchableOpacity
            style={[
              styles.filterChip,
              {
                backgroundColor: activeTab === 'all' ? colors.primary : colors.card,
                borderColor: activeTab === 'all' ? colors.primary : colors.border,
              },
            ]}
            onPress={() => setActiveTab('all')}
          >
            <Text
              style={[
                styles.filterChipText,
                { color: activeTab === 'all' ? primaryBtnFg : colors.text },
              ]}
            >
              All Destinations
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.filterChip,
              {
                backgroundColor: activeTab === 'chats' ? colors.primary : colors.card,
                borderColor: activeTab === 'chats' ? colors.primary : colors.border,
              },
            ]}
            onPress={() => setActiveTab('chats')}
          >
            <Ionicons
              name="chatbubble-ellipses"
              size={14}
              color={activeTab === 'chats' ? primaryBtnFg : colors.primary}
            />
            <Text
              style={[
                styles.filterChipText,
                { color: activeTab === 'chats' ? primaryBtnFg : colors.text },
              ]}
            >
              Recent Chats ({filteredContacts.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.filterChip,
              {
                backgroundColor: activeTab === 'trips' ? colors.primary : colors.card,
                borderColor: activeTab === 'trips' ? colors.primary : colors.border,
              },
            ]}
            onPress={() => setActiveTab('trips')}
          >
            <Ionicons
              name="people"
              size={14}
              color={activeTab === 'trips' ? primaryBtnFg : colors.primary}
            />
            <Text
              style={[
                styles.filterChipText,
                { color: activeTab === 'trips' ? primaryBtnFg : colors.text },
              ]}
            >
              Trips ({filteredTrips.length})
            </Text>
          </TouchableOpacity>
        </View>

        {/* PINNED TOP OPTION: PERSONAL EXPENSE (YOU) */}
        <View style={[styles.listSection, { marginBottom: 16 }]}>
          <TouchableOpacity
            style={[
              styles.cardGroup,
              styles.itemRow,
              {
                backgroundColor: colors.card,
                borderColor: colors.primary,
                borderWidth: 1.2,
              },
              selectedDestinationId === '__personal__' && { backgroundColor: colors.primaryLight },
            ]}
            onPress={handleSelectPersonal}
            disabled={destinationDisabled}
            activeOpacity={0.75}
          >
            <View style={[styles.tripIconCircle, { backgroundColor: colors.primaryLight }]}>
              <Ionicons name="person" size={20} color={colors.primary} />
            </View>
            <View style={styles.itemDetails}>
              <View style={styles.itemNameRow}>
                <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={1}>
                  Personal Expense (You)
                </Text>
                <View style={[styles.tripBadge, { backgroundColor: colors.primaryLight }]}>
                  <Text style={[styles.tripBadgeText, { color: colors.primary }]}>PRIVATE</Text>
                </View>
              </View>
              <Text style={[styles.itemSub, { color: colors.textSecondary }]} numberOfLines={1}>
                Log privately for yourself (not split with others)
              </Text>
            </View>
            {selectedDestinationId === '__personal__' ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <View style={[styles.sendCircle, { backgroundColor: colors.primaryLight }]}>
                <Ionicons name="arrow-forward" size={16} color={colors.primary} />
              </View>
            )}
          </TouchableOpacity>
        </View>

        {/* QUICK PICKS: RECENT SPLITS (2 LATEST TRIPS + 2 LAST EXPENSE FRIENDS) */}
        {!searchQuery.trim() &&
          ((activeTab !== 'trips' && recentSharedFriends.length > 0) ||
            (activeTab !== 'chats' && recentGroupTrips.length > 0)) && (
            <View style={[styles.listSection, { marginBottom: 18 }]}>
              <View style={styles.sectionTitleRow}>
                <Ionicons name="time-outline" size={18} color={colors.primary} />
                <Text style={[styles.sectionTitleText, { color: colors.text }]}>
                  Recent Splits
                </Text>
              </View>

              {activeTab !== 'trips' && recentSharedFriends.length > 0 && (
                <View style={{ marginBottom: activeTab !== 'chats' && recentGroupTrips.length > 0 ? 12 : 0 }}>
                  <Text style={[styles.recentSubLabel, { color: colors.textSecondary }]}>
                    Last Expense Shared Friends
                  </Text>
                  <View style={[styles.cardGroup, { backgroundColor: colors.card, borderColor: colors.border }]}>
                    {recentSharedFriends.map((contact, idx) =>
                      renderFriendRow(contact, idx, {
                        keyPrefix: 'recent_friend_',
                        badgeLabel: shareMode === 'instant_split' ? '50/50 Instant' : 'Review',
                        subtitle:
                          getFriendLastExpenseMs(contact) > 0
                            ? 'Recently shared expense'
                            : contact.phoneNumber || 'Recent contact',
                      })
                    )}
                  </View>
                </View>
              )}

              {activeTab !== 'chats' && recentGroupTrips.length > 0 && (
                <View>
                  <Text style={[styles.recentSubLabel, { color: colors.textSecondary }]}>
                    Latest Trips
                  </Text>
                  <View style={[styles.cardGroup, { backgroundColor: colors.card, borderColor: colors.border }]}>
                    {recentGroupTrips.map((trip, idx) =>
                      renderTripRow(trip, idx, {
                        keyPrefix: 'recent_trip_',
                        badgeLabel: shareMode === 'instant_split' ? 'Equal Split' : 'Review',
                        subtitle: `${trip.description ? `${trip.description} • ` : ''}Latest group trip`,
                      })
                    )}
                  </View>
                </View>
              )}
            </View>
          )}

        {/* SECTION 1: RECENT INDIVIDUAL SPLITS / CHATS */}
        {(activeTab === 'all' || activeTab === 'chats') && (
          <View style={styles.listSection}>
            <View style={styles.sectionTitleRow}>
              <Ionicons name="chatbubble-ellipses-outline" size={18} color={colors.primary} />
              <Text style={[styles.sectionTitleText, { color: colors.text }]}>
                Recent Chats (1-on-1 Splits)
              </Text>
            </View>

            {filteredContacts.length === 0 ? (
              <View style={[styles.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Ionicons name="person-outline" size={28} color={colors.textMuted} />
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                  {searchQuery ? 'No contacts match your search' : 'No recent chats yet'}
                </Text>
              </View>
            ) : (
              <View style={[styles.cardGroup, { backgroundColor: colors.card, borderColor: colors.border }]}>
                {filteredContacts.map((contact, idx) => renderFriendRow(contact, idx))}
              </View>
            )}
          </View>
        )}

        {/* SECTION 2: GROUP TRIPS */}
        {(activeTab === 'all' || activeTab === 'trips') && (
          <View style={[styles.listSection, { marginTop: 24 }]}>
            <View style={styles.sectionTitleRow}>
              <Ionicons name="people-outline" size={18} color={colors.primary} />
              <Text style={[styles.sectionTitleText, { color: colors.text }]}>
                Trips & Groups
              </Text>
            </View>

            {filteredTrips.length === 0 ? (
              <View style={[styles.emptyBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Ionicons name="airplane-outline" size={28} color={colors.textMuted} />
                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                  {searchQuery ? 'No trips match your search' : 'No active trips found'}
                </Text>
              </View>
            ) : (
              <View style={[styles.cardGroup, { backgroundColor: colors.card, borderColor: colors.border }]}>
                {filteredTrips.map((trip, idx) => renderTripRow(trip, idx))}
              </View>
            )}
          </View>
        )}
      </ScrollView>

      <BillScannerModal
        visible={showScannerModal}
        onClose={() => setShowScannerModal(false)}
        onScanComplete={(result: ScannedBillResult) => {
          if (result.imageUri) {
            setImageUri(result.imageUri);
          }
          ++scanRevision.current;
          setIsScanning(false);
          setDraft({ amount: result.amount, amountChoicesPaise: result.amountChoicesPaise });
          setReceiverName(result.receiverName || '');
          setUpiTxnId(result.upiTxnId || '');
          setSharedText(null);
          setShowEditFields(!result.amount);
          if (result.description) {
            setDescription(result.description);
          }
          if (result.category) {
            setSuggestedCategory(result.category);
          }
          if (result.detectedApp) {
            setDetectedApp(result.detectedApp as any);
          }
        }}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 16,
  },
  receiptCard: {
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    marginBottom: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  scanningBox: {
    paddingVertical: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanningTitle: {
    fontSize: 16,
    fontWeight: '700',
    marginTop: 12,
  },
  scanningSub: {
    fontSize: 13,
    marginTop: 4,
    textAlign: 'center',
  },
  receiptTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  thumbnail: {
    width: 76,
    height: 96,
    borderRadius: 10,
    backgroundColor: '#E2E8F0',
  },
  thumbnailPlaceholder: {
    width: 76,
    height: 96,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  receiptDetails: {
    flex: 1,
    marginLeft: 14,
    justifyContent: 'center',
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 4,
  },
  appBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
  },
  appBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  changeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
  },
  changeBtnText: {
    fontSize: 11,
    fontWeight: '600',
  },
  detectedAmount: {
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  detectedReceiver: {
    fontSize: 13,
    marginTop: 2,
  },
  detectedUpi: {
    fontSize: 11,
    marginTop: 2,
  },
  cardDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 12,
  },
  cardActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  detectedTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  detectedTagText: {
    fontSize: 12,
    fontWeight: '600',
  },
  editToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  editToggleText: {
    fontSize: 12,
    fontWeight: '600',
  },
  editInputsContainer: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#CBD5E1',
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
    marginTop: 8,
  },
  input: {
    height: 42,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  directBannerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 14,
    padding: 12,
    borderWidth: 1.5,
    marginBottom: 14,
  },
  directBannerTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  directBannerSub: {
    fontSize: 12,
    marginTop: 2,
  },
  directBannerBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  directBannerBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  shareModeCard: {
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    marginBottom: 18,
  },
  shareModeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 10,
  },
  shareModeHeading: {
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  shareModeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  shareModeOption: {
    flex: 1,
    minWidth: 135,
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
  },
  shareModeOptionTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 4,
  },
  shareModeTitle: {
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  shareModeDesc: {
    fontSize: 11,
    lineHeight: 15,
  },
  recentSubLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
    marginLeft: 2,
  },
  destinationHeader: {
    marginBottom: 12,
  },
  destinationTitle: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  destinationSubtitle: {
    fontSize: 13,
    marginTop: 2,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  searchInput: {
    flex: 1,
    marginLeft: 8,
    fontSize: 14,
  },
  filterChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 16,
  },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  listSection: {
    marginBottom: 8,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  sectionTitleText: {
    fontSize: 14,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  cardGroup: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  avatarCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitials: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  tripIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemDetails: {
    flex: 1,
    marginLeft: 12,
  },
  itemNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginRight: 8,
  },
  itemName: {
    fontSize: 15,
    fontWeight: '600',
    flex: 1,
  },
  chatBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    marginLeft: 6,
  },
  chatBadgeText: {
    fontSize: 10,
    fontWeight: '600',
  },
  tripBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    marginLeft: 6,
  },
  tripBadgeText: {
    fontSize: 10,
    fontWeight: '600',
  },
  itemSub: {
    fontSize: 12,
    marginTop: 2,
  },
  sendCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  emptyText: {
    fontSize: 13,
  },
});
