import PrivateImage, {openPrivateMedia} from '../../../../src/components/PrivateImage';
import { ledgerKind } from '../../../../src/services/tripIdentity';
import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Alert,
  Keyboard,
  Platform,
  Linking,
  Image,
  Modal,
  StatusBar,
  KeyboardAvoidingView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { isChangeWaiting } from '../../../../src/services/expenseChanges';
import {
  useTripStore,
  normalizeExpensesForTrip,
  findMyMember,
} from '../../../../src/features/trips/useTripStore';
import { moveIncompleteMessage } from '../../../../src/services/expenseMove';
import { useAuthStore } from '../../../../src/features/auth/useAuthStore';
import { showAlert } from '../../../../src/lib/showAlert';
import { useTheme } from '../../../../src/theme/useThemeStore';
import ExpenseFormError from '../../../../src/components/ExpenseFormError';
import { useResponsive } from '../../../../src/theme/responsive';
import { AppStorage } from '../../../../src/lib/storage';
import { equalInputs, inputPaise, splitExact } from '../../../../src/services/split';
import { formatCurrencyAmount, getCurrencyInfo } from '../../../../src/services/currency';
import { PaymentMode, SplitType, TripMember } from '../../../../src/types/database';
import { ChangeEntityModal, SelectedEntity } from '../../../../src/components/ChangeEntityModal';
import { useNotificationStore } from '../../../../src/features/notifications/useNotificationStore';
import ExpenseLocationPicker from '../../../../src/components/ExpenseLocationPicker';
import LocationMapView from '../../../../src/components/LocationMapView';
import { DraggableBottomSheet } from '../../../../src/components/DraggableBottomSheet';
import { LocationSelection, saveRecentLocation } from '../../../../src/services/locationService';
import { PICKER_MAP_ZOOM } from '../../../../src/services/mapTiles';

const PAGE_SIZE = 10;
const CATEGORIES = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];

const CATEGORY_META: Record<string, { emoji: string; color: string; bg: string }> = {
  Food: { emoji: '🍕', color: '#F59E0B', bg: '#FEF3C7' },
  Stay: { emoji: '🏨', color: '#6366F1', bg: '#EEF2FF' },
  Fuel: { emoji: '⛽', color: '#EF4444', bg: '#FEE2E2' },
  Tickets: { emoji: '🎟️', color: '#8B5CF6', bg: '#F3E8FF' },
  Groceries: { emoji: '🛒', color: '#10B981', bg: '#ECFDF5' },
  General: { emoji: '🧾', color: '#3B82F6', bg: '#EFF6FF' },
};

export default function BillDetailScreen() {
  const { id: tripId, expenseId } = useLocalSearchParams<{ id: string; expenseId: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const { isSmall } = useResponsive();
  const primaryBtnFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';
  const { user, profile } = useAuthStore();
  const currentUserPhone =
    profile?.phone_number || (user as any)?.phone || (user as any)?.user_metadata?.phone_number;
  const {
    trips,
    members: storeMembers,
    expenses: storeExpenses,
    loadTripDetails,
    updateExpense,
    deleteExpense,
    moveExpenseToTrip,
    findOrCreateFriendSplitTrip,
    getOrCreatePersonalTrip,
    disputeExpense,
    resolveExpenseDispute,
  } = useTripStore();

  const [localMembers, setLocalMembers] = useState<TripMember[]>([]);
  const [localExpenses, setLocalExpenses] = useState<any[]>([]);
  const [loadingBill, setLoadingBill] = useState(true);
  const [showChangeEntityModal, setShowChangeEntityModal] = useState(false);

  // Dispute & Pause state
  const [disputeModalOpen, setDisputeModalOpen] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [selectedDisputeChip, setSelectedDisputeChip] = useState('Incorrect amount');
  const [isDisputing, setIsDisputing] = useState(false);
  const [isResolving, setIsResolving] = useState(false);

  // Edit mode state (only available to creator of the expense)
  const [isEditing, setIsEditing] = useState(false);
  const [editDescription, setEditDescription] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editPaidTo, setEditPaidTo] = useState('');
  const [editAmountRupees, setEditAmountRupees] = useState('');
  const [editCategory, setEditCategory] = useState('General');
  const [editPaymentMode, setEditPaymentMode] = useState<PaymentMode>('upi');
  const [editPaidBy, setEditPaidBy] = useState('');
  const [editSplitType, setEditSplitType] = useState<SplitType>('equal');
  const [editParticipants, setEditParticipants] = useState<string[]>([]);
  const [editCustomAmounts, setEditCustomAmounts] = useState<Record<string, string>>({});
  const [editUseLocation, setEditUseLocation] = useState(false);
  const [editLocationName, setEditLocationName] = useState<string | null>(null);
  const [editCoords, setEditCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [editLocationMeta, setEditLocationMeta] = useState<LocationSelection | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Attachment state for editing
  const [editAttachmentUrl, setEditAttachmentUrl] = useState<string | null>(null);
  const [editAttachmentName, setEditAttachmentName] = useState<string | null>(null);
  const [editAttachmentType, setEditAttachmentType] = useState<'image' | 'pdf' | 'doc' | null>(null);
  const [selectedImagePreview, setSelectedImagePreview] = useState<string | null>(null);

  const handlePickImage = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.8,
        allowsMultipleSelection: false,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        const asset = result.assets[0];
        setEditAttachmentUrl(asset.uri);
        setEditAttachmentName(asset.fileName || 'Receipt Photo.jpg');
        setEditAttachmentType('image');
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not pick photo');
    }
  };

  const handlePickDocument = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        const file = result.assets[0];
        setEditAttachmentUrl(file.uri);
        setEditAttachmentName(file.name || 'Document.pdf');
        const isPdf = file.name?.toLowerCase().endsWith('.pdf') || file.mimeType?.includes('pdf');
        setEditAttachmentType(isPdf ? 'pdf' : file.mimeType?.startsWith('image') ? 'image' : 'doc');
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not pick document');
    }
  };

  const handleRemoveAttachment = () => {
    setEditAttachmentUrl(null);
    setEditAttachmentName(null);
    setEditAttachmentType(null);
  };

  const handleOpenAttachment = (url: string) => {
    if (
      !url.toLowerCase().endsWith('.pdf') &&
      !url.toLowerCase().endsWith('.doc') &&
      !url.toLowerCase().endsWith('.docx')
    ) {
      setSelectedImagePreview(url);
      return;
    }
    openPrivateMedia(url).catch(() => {
      Alert.alert('File', 'Unable to open file preview on this device.');
    });
  };

  // Pagination for split breakdown list (page size 10)
  const [splitsVisibleCount, setSplitsVisibleCount] = useState(PAGE_SIZE);
  const [loadingMoreSplits, setLoadingMoreSplits] = useState(false);

  // In-app interactive map preview sheet
  const [showExpenseMapSheet, setShowExpenseMapSheet] = useState(false);
  const [expenseMapZoom, setExpenseMapZoom] = useState(PICKER_MAP_ZOOM);
  const [expenseMapResetKey, setExpenseMapResetKey] = useState(0);

  const currentTrip = trips.find(t => t.id === tripId);
  const currencyCode = currentTrip?.currency || 'INR';
  const currencyInfo = getCurrencyInfo(currencyCode);

  const loadBillFromStorageAndStore = useCallback(async () => {
    if (!tripId) {
      setLoadingBill(false);
      return;
    }
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        const mList: TripMember[] = Array.isArray(parsed.members) ? parsed.members : [];
        const eList: any[] = Array.isArray(parsed.expenses)
          ? normalizeExpensesForTrip(parsed.expenses, mList)
          : [];
        setLocalMembers(mList);
        setLocalExpenses(eList);
      }
    } catch {}
    setLoadingBill(false);
  }, [tripId]);

  useEffect(() => {
    loadBillFromStorageAndStore();
    if (tripId) {
      loadTripDetails(tripId);
    }
  }, [tripId, loadBillFromStorageAndStore]);

  // Combine store and local storage members & expenses for this trip
  const tripMembers = useMemo(() => {
    const fromStore = storeMembers.filter(m => m.trip_id === tripId);
    return fromStore.length >= localMembers.length ? fromStore : localMembers;
  }, [storeMembers, localMembers, tripId]);

  const tripExpenses = useMemo(() => {
    const fromStore = storeExpenses.filter(e => e.trip_id === tripId);
    const base = fromStore.length >= localExpenses.length ? fromStore : localExpenses;
    return normalizeExpensesForTrip(base, tripMembers);
  }, [storeExpenses, localExpenses, tripId, tripMembers]);

  const expense = useMemo(() => {
    return (
      tripExpenses.find(e => e.id === expenseId) ||
      storeExpenses.find(e => e.id === expenseId) ||
      localExpenses.find(e => e.id === expenseId)
    );
  }, [tripExpenses, storeExpenses, localExpenses, expenseId]);

  // Identify current user's member in this trip
  const myMember = useMemo(() => {
    return findMyMember(tripMembers, user?.id, currentUserPhone);
  }, [tripMembers, user?.id, currentUserPhone]);

  const orderedTripMembers = useMemo(() => {
    if (!myMember) return tripMembers;
    return [myMember, ...tripMembers.filter(m => m.id !== myMember.id)];
  }, [tripMembers, myMember]);

  // Determine if current user created this expense (only creator can edit; others view only)
  const canEdit = useMemo(() => {
    if (!expense) return false;
    if (!myMember) return false; // User is not a member of this trip! Cannot edit!
    const currentUserId = user?.id || 'local_user';
    if (myMember.role === 'admin') return true;

    // If created_by is explicitly stored on the expense
    if (expense.created_by) {
      if (expense.created_by === currentUserId) return true;
      if (myMember && (expense.created_by === myMember.id || expense.created_by === myMember.profile_id)) {
        return true;
      }
    }

    // Fallback: check if paid_by matches current user's member
    if (myMember && (expense.paid_by === myMember.id || expense.paid_by === myMember.profile_id)) {
      return true;
    }
    if (user?.id && expense.paid_by === user.id) {
      return true;
    }
    return false;
  }, [expense, user?.id, myMember]);

  // Populate edit form fields when expense loads, but NEVER overwrite user's active inputs while editing
  useEffect(() => {
    if (expense && !isEditing) {
      setEditDescription(expense.description || '');
      setEditNotes(expense.notes || (expense.paid_to ? `Paid to ${expense.paid_to}` : ''));
      setEditPaidTo(expense.paid_to || '');
      setEditAmountRupees(((Number(expense.amount) || 0) / 100).toString());
      setEditCategory(expense.category || 'General');
      setEditPaymentMode((expense.payment_mode as PaymentMode) || 'upi');

      const initialPayer = tripMembers.find(
        m => m.id === expense.paid_by || (m.profile_id && m.profile_id === expense.paid_by)
      );
      setEditPaidBy(initialPayer?.id || '');
      setEditSplitType((expense.split_type as SplitType) || 'equal');

      const splits = Array.isArray(expense.splits) ? expense.splits : [];
      if (splits.length > 0) {
        setEditParticipants(splits.map((s: any) => s.member_id).filter(Boolean));
        const customMap: Record<string, string> = {};
        splits.forEach((s: any) => {
          if (s.member_id) {
            customMap[s.member_id] = ((Number(s.amount) || 0) / 100).toFixed(2);
          }
        });
        setEditCustomAmounts(customMap);
      } else {
        setEditParticipants(expense.allocationIssue ? [] : tripMembers.map(m => m.id));
      }

      const effectiveAttachment =
        expense.attachment_url ||
        expense.screenshot_path ||
        (expense as any).attachmentUrl ||
        (expense as any).media_url;

      if (effectiveAttachment) {
        setEditAttachmentUrl(effectiveAttachment);
        setEditAttachmentName(expense.attachment_name || 'Receipt Photo');
        setEditAttachmentType((expense.attachment_type as any) || 'image');
      } else {
        setEditAttachmentUrl(null);
        setEditAttachmentName(null);
        setEditAttachmentType(null);
      }

      if (expense.location) {
        setEditUseLocation(true);
        setEditLocationName(expense.location);
        if (expense.latitude && expense.longitude) {
          setEditCoords({
            latitude: Number(expense.latitude),
            longitude: Number(expense.longitude),
          });
        }
      } else {
        setEditUseLocation(false);
        setEditLocationName(null);
        setEditCoords(null);
      }
    }
  }, [expense?.id, expense?.paid_by, expense?.amount, myMember?.id, tripMembers, isEditing]);

  const payerMember = useMemo(() => {
    if (!expense) return null;
    if (expense.allocationIssue === 'payer') return null;
    // 2. Direct ID match
    const byId = tripMembers.find(m => m.id === expense.paid_by);
    if (byId) return byId;
    // 3. Profile ID match
    return tripMembers.find(m => m.profile_id && m.profile_id === expense.paid_by) || null;
  }, [expense, tripMembers]);

  const creatorName = useMemo(() => {
    if (!expense) return 'Member';
    if (expense.created_by_name) return expense.created_by_name;
    const creatorMember = tripMembers.find(
      m =>
        expense.created_by &&
        (m.id === expense.created_by ||
          m.profile_id === expense.created_by ||
          m.user_id === expense.created_by)
    );
    if (creatorMember?.display_name) return creatorMember.display_name;
    return 'Creator';
  }, [expense, tripMembers]);

  const expenseSplits = useMemo(() => {
    if (!expense) return [];
    const rawSplits = Array.isArray(expense.splits) ? expense.splits : [];
    return rawSplits.map((s: any) => {
      const m = tripMembers.find(
        mem => mem.id === s.member_id || (mem.profile_id && mem.profile_id === s.member_id)
      );
      const isSelf =
        Boolean(myMember && (m?.id === myMember.id || (myMember.profile_id && m?.profile_id === myMember.profile_id))) ||
        Boolean(user?.id && (m?.profile_id === user.id || m?.user_id === user.id)) ||
        m?.display_name?.trim().toLowerCase() === 'you';
      return {
        ...s,
        memberName: m?.display_name || 'Member',
        isGuest: Boolean(m?.is_guest && !m?.phone_number && !m?.profile_id),
        isPayer: m?.id === payerMember?.id,
        isSelf,
      };
    });
  }, [expense, tripMembers, payerMember, myMember, user?.id]);

  const paginatedSplits = useMemo(
    () => expenseSplits.slice(0, splitsVisibleCount),
    [expenseSplits, splitsVisibleCount]
  );

  const handleLoadMoreSplits = () => {
    if (loadingMoreSplits || splitsVisibleCount >= expenseSplits.length) return;
    setLoadingMoreSplits(true);
    setTimeout(() => {
      setSplitsVisibleCount(prev => Math.min(prev + PAGE_SIZE, expenseSplits.length));
      setLoadingMoreSplits(false);
    }, 200);
  };

  const toggleEditParticipant = (memberId: string) => {
    if (editParticipants.includes(memberId)) {
      if (editParticipants.length === 1) {
        setErrorMsg('At least one participant must be included in the split.');
        return;
      }
      setEditParticipants(editParticipants.filter(id => id !== memberId));
    } else {
      setEditParticipants([...editParticipants, memberId]);
    }
  };

  const editEqualAmounts = equalInputs(inputPaise(editAmountRupees) || 0, editParticipants);
  const handleSaveChanges = async () => {
    if (!canEdit || !expense || !tripId) return;
    Keyboard.dismiss();

    const amountPaise = inputPaise(editAmountRupees);
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      setErrorMsg('Please enter a valid amount greater than 0.');
      return;
    }
    const finalTitle = editDescription.trim() || editNotes.trim();
    const finalNotes =
      editDescription.trim() && editNotes.trim() && editNotes.trim() !== editDescription.trim()
        ? editNotes.trim()
        : null;
    if (!finalTitle) {
      setErrorMsg('Please enter a title or description.');
      return;
    }
    if (!tripMembers.some(m => m.id === editPaidBy)) {
      setErrorMsg('Select the member who paid before saving.');
      return;
    }
    if (editParticipants.some(id => !tripMembers.some(m => m.id === id))) {
      setErrorMsg('Confirm the split participants before saving.');
      return;
    }
    if (editParticipants.length === 0) {
      setErrorMsg('Please select at least one participant.');
      return;
    }


    let customSplitsPayload: Array<{ memberId: string; shareAmount: number }> | undefined;

    if (editSplitType !== 'equal') {
      customSplitsPayload = editParticipants.map(memberId => ({
        memberId, shareAmount: inputPaise(editCustomAmounts[memberId] ?? ''),
      }));
      if (!splitExact(customSplitsPayload, amountPaise).valid) {
        setErrorMsg(`Enter non-negative shares with up to two decimals totaling ${formatCurrencyAmount(amountPaise, currencyCode)}.`);
        return;
      }
    }

    setSaving(true);
    setErrorMsg(null);

    const editorName =
      profile?.full_name || profile?.name || user?.email?.split('@')[0] || 'You';

    const ok = await updateExpense({
      tripId,
      expenseId: expense.id,
      amountPaise,
      description: finalTitle,
      notes: finalNotes,
      paidTo: editPaidTo.trim() || null,
      category: editCategory,
      paidByMemberId: editPaidBy || expense.paid_by,
      paymentMode: editPaymentMode,
      splitType: editSplitType,
      participantMemberIds: editParticipants,
      customSplits: customSplitsPayload,
      location: editUseLocation ? editLocationName : null,
      latitude: editUseLocation ? editCoords?.latitude : null,
      longitude: editUseLocation ? editCoords?.longitude : null,
      attachmentUrl: editAttachmentUrl,
      attachmentName: editAttachmentName,
      attachmentType: editAttachmentType,
      userId: user?.id || 'local_user',
      editorName,
    });

    await loadBillFromStorageAndStore();
    setSaving(false);

    if (ok) {
      if (editUseLocation && editLocationName) {
        const parts = editLocationName.split(',').map(p => p.trim()).filter(Boolean);
        saveRecentLocation(
          editLocationMeta || {
            label: editLocationName,
            title: parts[0] || editLocationName,
            subtitle: parts.slice(1).join(', '),
            latitude: editCoords?.latitude ?? null,
            longitude: editCoords?.longitude ?? null,
            source: 'manual',
          }
        ).catch(() => {});
      }
      setIsEditing(false);
      if (await isChangeWaiting(expense.id)) {
        showAlert('Saved on this phone', 'Other members will see this change after your phone reconnects.');
      } else {
        showAlert('Bill Updated', 'The bill details and member balances have been updated.');
      }
    } else {
      setErrorMsg('Could not update bill. Please try again.');
    }
  };

  const handleDeleteExpense = () => {
    if (!canEdit || !expense || !tripId || deleting) return;

    showAlert(
      'Delete Bill',
      `Are you sure you want to delete "${expense.description}"? This will recalculate all member balances and remove this bill from the chat.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            setDeleting(true);
            try {
              const currentUserName = profile?.full_name || profile?.name || 'Member';
              const deleted = await deleteExpense(tripId, expense.id, currentUserName);
              if (deleted) {
                if (await isChangeWaiting(expense.id)) {
                  showAlert('Deleted on this phone', 'The bill will be removed for other members after your phone reconnects.');
                } else {
                  showAlert('Bill Deleted', 'The bill has been deleted.');
                }
                router.back();
              } else {
                showAlert('Bill not deleted', 'The bill is still in this trip. Refresh and try again.');
                setDeleting(false);
              }
            } catch (e: any) {
              showAlert('Error', e?.message || 'Could not delete bill.');
              setDeleting(false);
            }
          },
        },
      ]
    );
  };

  const handleMoveExpenseToNewEntity = async (entity: SelectedEntity) => {
    setShowChangeEntityModal(false);
    if (!expense || !tripId) return;

    let targetTripId = entity.type === 'trip' ? entity.id : '';
    let targetName = entity.name;

    if (entity.type === 'personal') {
      const personalTrip = await getOrCreatePersonalTrip();
      if (personalTrip) {
        targetTripId = personalTrip.id;
        targetName = 'Personal (You)';
      }
    } else if (entity.type === 'friend' && entity.friend) {
      const friendTrip = await findOrCreateFriendSplitTrip(entity.friend);
      if (friendTrip) {
        targetTripId = friendTrip.id;
        targetName = friendTrip.name.replace(/^split with\s+/i, '');
      }
    }

    if (!targetTripId || targetTripId === tripId) {
      if (targetTripId === tripId) {
        Alert.alert('Notice', `This bill is already in ${targetName}.`);
      }
      return;
    }

    Alert.alert(
      'Move Bill / Change Person',
      `Move this ${formatCurrencyAmount(expense.amount, currencyCode)} bill to split with ${targetName}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Move Bill',
          style: 'default',
          onPress: async () => {
            setSaving(true);
            const ok = await moveExpenseToTrip({
              fromTripId: tripId as string,
              toTripId: targetTripId,
              expenseId: expense.id,
              userId: user?.id,
            });
            setSaving(false);
            if (ok) {
              try {
                useNotificationStore.getState().showToast({
                  id: `toast_move_${expense.id}`,
                  type: 'expense',
                  title: 'Bill Moved!',
                  message: `Moved to split with ${targetName}.`,
                  timestamp: new Date().toISOString(),
                  read: true,
                  tripId: targetTripId,
                });
              } catch {}
              router.replace({
                pathname: '/trip/[id]',
                params: { id: targetTripId },
              });
            } else {
              Alert.alert('Move incomplete', moveIncompleteMessage);
            }
          },
        },
      ]
    );
  };

  if (loadingBill && !expense) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <View
          style={[
            styles.headerBar,
            {
              backgroundColor: colors.card,
              borderBottomColor: colors.border,
              borderBottomWidth: 1,
              paddingTop: Math.max(insets.top, Platform.OS === 'android' ? (StatusBar.currentHeight || 24) : 44) + 6,
            },
          ]}
        >
          <TouchableOpacity style={styles.headerBackBtn} onPress={() => router.back()}>
            <Ionicons name="arrow-back" size={24} color={colors.text} />
          </TouchableOpacity>
          <View style={styles.headerTitleCol}>
            <Text style={[styles.headerTitleText, { color: colors.text }]}>Bill Details</Text>
          </View>
        </View>
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
            Loading bill details...
          </Text>
        </View>
      </View>
    );
  }

  if (!expense) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <View
          style={[
            styles.headerBar,
            {
              backgroundColor: colors.card,
              borderBottomColor: colors.border,
              borderBottomWidth: 1,
              paddingTop: Math.max(insets.top, Platform.OS === 'android' ? (StatusBar.currentHeight || 24) : 44) + 6,
            },
          ]}
        >
          <TouchableOpacity style={styles.headerBackBtn} onPress={() => router.back()}>
            <Ionicons name="arrow-back" size={24} color={colors.text} />
          </TouchableOpacity>
          <View style={styles.headerTitleCol}>
            <Text style={[styles.headerTitleText, { color: colors.text }]}>Bill Details</Text>
          </View>
        </View>
        <View style={styles.centerContainer}>
          <Ionicons name="receipt-outline" size={48} color={colors.textMuted} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Bill Not Found</Text>
          <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
            This bill may have been removed or belongs to another trip.
          </Text>
          <TouchableOpacity
            style={[styles.backBtn, { backgroundColor: colors.primary }]}
            onPress={() => router.back()}
          >
            <Text style={[styles.backBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Go Back</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const catMeta = CATEGORY_META[expense.category || 'General'] || CATEGORY_META.General;
  const formattedDate = expense.created_at || expense.date
    ? new Date(expense.created_at || expense.date).toLocaleString([], {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Recent';

  const isFriendSplitTrip =
    ledgerKind(currentTrip) === 'friend_split';

  const isPaused = Boolean(expense.is_paused || expense.status === 'paused' || expense.is_disputed);

  const currentUserId = user?.id || 'local_user';
  const isCreatedByMe = Boolean(
    expense.created_by &&
      (expense.created_by === currentUserId ||
        (myMember &&
          (expense.created_by === myMember.id ||
            (myMember.profile_id && expense.created_by === myMember.profile_id) ||
            (myMember.user_id && expense.created_by === myMember.user_id))))
  );
  const isPaidByMe = Boolean(
    myMember &&
      (expense.paid_by === myMember.id ||
        (myMember.profile_id && expense.paid_by === myMember.profile_id))
  );
  const canDispute = !isCreatedByMe && !(!expense.created_by && isPaidByMe);

  const handleConfirmDispute = async () => {
    if (!expense) return;
    const finalReason = disputeReason.trim() || selectedDisputeChip;
    setIsDisputing(true);
    try {
      const ok = await disputeExpense({
        tripId: (expense.trip_id || tripId) as string,
        expenseId: expense.id,
        reason: finalReason,
        reporterId: myMember?.id || user?.id || 'anonymous',
        reporterName: myMember?.display_name || profile?.full_name || (user as any)?.user_metadata?.full_name || 'Member',
      });
      if (ok) {
        setDisputeModalOpen(false);
        setDisputeReason('');
        Alert.alert('Payment Paused', 'This expense has been paused and removed from current trip balances.');
      } else {
        Alert.alert('Error', 'Could not dispute this expense.');
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Failed to dispute expense');
    } finally {
      setIsDisputing(false);
    }
  };

  const handleResumePayment = () => {
    if (!expense) return;
    Alert.alert(
      'Resume Payment?',
      'Are you sure you want to resolve the dispute and resume this bill? It will be re-included in trip balances.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Resume',
          style: 'default',
          onPress: async () => {
            setIsResolving(true);
            try {
              const ok = await resolveExpenseDispute({
                tripId: (expense.trip_id || tripId) as string,
                expenseId: expense.id,
                resolverName: myMember?.display_name || profile?.full_name || (user as any)?.user_metadata?.full_name || 'Member',
              });
              if (ok) {
                Alert.alert('Success', 'The expense is no longer paused and is active in trip balances.');
              }
            } catch (e: any) {
              Alert.alert('Error', e?.message || 'Failed to resume payment');
            } finally {
              setIsResolving(false);
            }
          },
        },
      ]
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Top Header Bar matching ChatView & Info headers */}
      <View
        style={[
          styles.headerBar,
          {
            backgroundColor: colors.card,
            borderBottomColor: colors.border,
            borderBottomWidth: 1,
            paddingTop: Math.max(insets.top, Platform.OS === 'android' ? (StatusBar.currentHeight || 24) : 44) + 6,
          },
        ]}
      >
        <TouchableOpacity
          style={styles.headerBackBtn}
          onPress={() => router.back()}
        >
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </TouchableOpacity>

        <View style={styles.headerTitleCol}>
          <Text style={[styles.headerTitleText, { color: colors.text }]} numberOfLines={1}>
            {isEditing ? 'Edit Bill' : 'Bill Details'}
          </Text>
          <Text style={[styles.headerSubtitleText, { color: colors.textSecondary }]} numberOfLines={1}>
            {isFriendSplitTrip ? 'Direct Split' : currentTrip?.name || 'Trip Expense'} • {expense.category || 'General'}
          </Text>
        </View>

        {canEdit && (
          <View style={styles.headerActionsRow}>
            <TouchableOpacity
              style={[
                styles.headerDeleteBtn,
                { backgroundColor: colors.dangerBg },
              ]}
              onPress={handleDeleteExpense}
              disabled={deleting}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="trash-outline" size={17} color={colors.danger} />
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.headerEditBtn,
                { backgroundColor: isEditing ? (isDark ? '#334155' : '#E2E8F0') : colors.primaryLight },
              ]}
              onPress={() => {
                setErrorMsg(null);
                setIsEditing(!isEditing);
              }}
            >
              <Ionicons
                name={isEditing ? 'close' : 'pencil'}
                size={15}
                color={isEditing ? colors.text : colors.primary}
              />
              <Text
                style={[
                  styles.headerEditBtnText,
                  { color: isEditing ? colors.text : colors.primary },
                ]}
              >
                {isEditing ? 'Cancel' : 'Edit'}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ExpenseFormError message={errorMsg} />
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[
            styles.content,
            { maxWidth: 840, width: '100%', alignSelf: 'center', paddingBottom: 140 },
          ]}
          automaticallyAdjustKeyboardInsets={true}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >

      {/* Top Ownership & Permission Banner */}
      <View
        style={[
          styles.permissionBanner,
          {
            backgroundColor: canEdit
              ? isDark
                ? colors.primaryLight
                : '#EEF2FF'
              : isDark
              ? '#1E293B'
              : '#F1F5F9',
            borderColor: canEdit ? colors.primary : colors.border,
          },
        ]}
      >
        <View style={styles.permissionBannerLeft}>
          <Ionicons
            name={canEdit ? 'create-outline' : 'eye-outline'}
            size={18}
            color={canEdit ? colors.primary : colors.textSecondary}
          />
          <Text
            style={[
              styles.permissionBannerText,
              { color: canEdit ? colors.primary : colors.textSecondary },
            ]}
          >
            {canEdit
              ? 'Created by you • You can edit this bill'
              : `Created by ${creatorName} • View Only`}
          </Text>
        </View>
      </View>

      {/* VIEW MODE */}
      {!isEditing ? (
        <>
          {/* Paused / Disputed Banner */}
          {isPaused && (
            <View
              style={[
                styles.disputeBannerContainer,
                { backgroundColor: '#FEF3C7', borderColor: '#F59E0B' },
              ]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                <Ionicons name="pause-circle" size={26} color="#D97706" />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: '#92400E' }}>
                    Payment Paused (Disputed)
                  </Text>
                  <Text style={{ fontSize: 12, color: '#B45309', marginTop: 2 }}>
                    {expense.dispute_reason
                      ? `Reason: "${expense.dispute_reason}"`
                      : 'This payment is disputed and excluded from balances.'}
                  </Text>
                  {expense.disputed_by_name && (
                    <Text style={{ fontSize: 11, color: '#B45309', marginTop: 1 }}>
                      Disputed by {expense.disputed_by_name}
                    </Text>
                  )}
                </View>
              </View>

              <TouchableOpacity
                style={[styles.resumePaymentBtn, { backgroundColor: '#D97706' }]}
                onPress={handleResumePayment}
                disabled={isResolving}
              >
                {isResolving ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Ionicons name="play" size={14} color="#FFFFFF" />
                    <Text style={styles.resumePaymentBtnText}>Resume</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}

          {/* Hero Bill Summary Card */}
          <View
            style={[
              styles.heroCard,
              {
                backgroundColor: colors.card,
                borderColor: isPaused ? '#F59E0B' : colors.border,
                padding: isSmall ? 15 : 20,
              },
            ]}
          >
            <View style={styles.heroTopRow}>
              <View style={[styles.categoryIconCircle, { backgroundColor: catMeta.bg }]}>
                <Text style={styles.categoryEmoji}>{catMeta.emoji}</Text>
              </View>
              <View style={[styles.badgesRow, { flexWrap: 'wrap' }]}>
                {isPaused && (
                  <View
                    style={[
                      styles.pillBadge,
                      { backgroundColor: '#FEF3C7', borderColor: '#F59E0B', borderWidth: 1 },
                    ]}
                  >
                    <Text style={[styles.pillBadgeText, { color: '#D97706', fontWeight: '800' }]}>
                      PAUSED
                    </Text>
                  </View>
                )}
                <View style={[styles.pillBadge, { backgroundColor: catMeta.bg }]}>
                  <Text style={[styles.pillBadgeText, { color: catMeta.color }]}>
                    {expense.category || 'General'}
                  </Text>
                </View>
                <View
                  style={[
                    styles.pillBadge,
                    { backgroundColor: isDark ? '#334155' : '#F1F5F9' },
                  ]}
                >
                  <Text style={[styles.pillBadgeText, { color: colors.textSecondary }]}>
                    {(expense.payment_mode || 'upi').toUpperCase()}
                  </Text>
                </View>
              </View>
            </View>

            <Text style={[styles.billTitle, { color: colors.text }]}>
              {expense.description}
            </Text>

            {(() => {
              const detailDesc =
                expense.notes?.trim() ||
                (expense.paid_to ? `Paid to ${expense.paid_to}` : '');
              if (!detailDesc || detailDesc === expense.description?.trim()) return null;
              return (
                <View style={styles.billDescriptionRow}>
                  <Ionicons name="document-text-outline" size={14} color={colors.textSecondary} />
                  <Text style={[styles.billDescriptionText, { color: colors.textSecondary }]}>
                    {detailDesc}
                  </Text>
                </View>
              );
            })()}

            <Text
              style={[
                styles.billAmount,
                { color: isPaused ? '#D97706' : colors.primary },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit={true}
              minimumFontScale={0.72}
            >
              {formatCurrencyAmount(expense.amount, currencyCode)}
            </Text>

            <View style={[styles.metaDivider, { backgroundColor: colors.borderLight }]} />

            <View style={styles.metaGrid}>
              <View style={styles.metaItem}>
                <Ionicons name="calendar-outline" size={15} color={colors.textMuted} />
                <Text style={[styles.metaItemText, { color: colors.textSecondary }]}>
                  {formattedDate}
                </Text>
              </View>

              <View style={styles.metaItem}>
                <Ionicons
                  name={isFriendSplitTrip ? 'people-outline' : 'airplane-outline'}
                  size={15}
                  color={colors.textMuted}
                />
                <Text style={[styles.metaItemText, { color: colors.textSecondary }]}>
                  {isFriendSplitTrip ? 'Direct Split' : currentTrip?.name || 'Trip Expense'}
                </Text>
              </View>
            </View>

            {/* Entity Split Banner with Change Person button */}
            <View
              style={[
                styles.entityBannerCard,
                {
                  backgroundColor: isDark ? 'rgba(99, 102, 241, 0.12)' : '#EEF2FF',
                  borderColor: isDark ? 'rgba(129, 140, 248, 0.35)' : '#C7D2FE',
                },
              ]}
            >
              <View style={styles.entityBannerLeftCol}>
                <View style={styles.entityBannerLabelRow}>
                  <Ionicons name="people-outline" size={15} color={colors.primary} />
                  <Text style={[styles.entityBannerLabel, { color: colors.textSecondary }]} numberOfLines={1}>
                    Splitting with
                  </Text>
                </View>
                <Text style={[styles.entityBannerTarget, { color: colors.text }]} numberOfLines={1}>
                  {currentTrip?.name
                    ? currentTrip.name.replace(/^split with\s+/i, '')
                    : 'Current Trip'}
                </Text>
              </View>
              {canEdit && (
                <TouchableOpacity
                  onPress={() => setShowChangeEntityModal(true)}
                  style={[styles.entityChangeBtn, { backgroundColor: colors.primary }]}
                  activeOpacity={0.8}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Ionicons name="swap-horizontal" size={14} color={primaryBtnFg} style={{ marginRight: 5 }} />
                  <Text style={[styles.entityChangeBtnText, { color: primaryBtnFg }]} numberOfLines={1}>
                    Change Person / Move
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>

          {/* Expense Location Card if attached */}
          {Boolean(expense.location || (expense.latitude && expense.longitude)) && (
            <>
              <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
                EXPENSE LOCATION
              </Text>
              <View
                style={[
                  styles.infoCard,
                  styles.locationCompactCard,
                  { backgroundColor: colors.card, borderColor: colors.border },
                ]}
              >
                <View style={styles.locationViewRow}>
                  <View style={[styles.locationDetailIconBox, { backgroundColor: colors.primaryLight }]}>
                    <Ionicons name="location" size={16} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <Text
                      style={[styles.locationDetailTitle, { color: colors.text }]}
                      numberOfLines={1}
                    >
                      {expense.location || 'Tagged Location'}
                    </Text>
                    {expense.latitude != null && expense.longitude != null && (
                      <Text
                        style={[styles.locationDetailCoords, { color: colors.textMuted }]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.72}
                      >
                        GPS: {Number(expense.latitude).toFixed(4)}, {Number(expense.longitude).toFixed(4)}
                      </Text>
                    )}
                  </View>
                  {(expense.latitude != null && expense.longitude != null) || expense.location ? (
                    <TouchableOpacity
                      style={[styles.mapOpenBtn, { backgroundColor: colors.primary }]}
                      onPress={() => {
                        if (expense.latitude != null && expense.longitude != null) {
                          const lat = expense.latitude;
                          const lng = expense.longitude;
                          const label = encodeURIComponent(expense.location || expense.description || 'Expense Location');
                          const url = Platform.select({
                            ios: `maps:0,0?q=${label}@${lat},${lng}`,
                            android: `geo:0,0?q=${lat},${lng}(${label})`,
                            default: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
                          });
                          if (url) openPrivateMedia(url).catch(() => {});
                        } else if (expense.location) {
                          const query = encodeURIComponent(expense.location);
                          openPrivateMedia(`https://www.google.com/maps/search/?api=1&query=${query}`).catch(() => {});
                        }
                      }}
                    >
                      <Ionicons name="map-outline" size={13} color={colors.textOnSilver || '#B5504F'} />
                      <Text style={[styles.mapOpenBtnText, { color: colors.textOnSilver || '#B5504F' }]}>View Map</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>

                {expense.latitude != null &&
                  expense.longitude != null &&
                  Number.isFinite(Number(expense.latitude)) &&
                  Number.isFinite(Number(expense.longitude)) && (
                    <View style={styles.detailMapPreviewWrap}>
                      <LocationMapView
                        latitude={Number(expense.latitude)}
                        longitude={Number(expense.longitude)}
                        zoom={PICKER_MAP_ZOOM}
                        height={88}
                        borderRadius={9}
                        interactive={false}
                        showPin
                        showAttribution
                        onPress={() => {
                          setExpenseMapZoom(PICKER_MAP_ZOOM);
                          setExpenseMapResetKey(k => k + 1);
                          setShowExpenseMapSheet(true);
                        }}
                      >
                        <View
                          style={[
                            styles.detailMapExpandPill,
                            {
                              backgroundColor: isDark
                                ? 'rgba(15, 23, 42, 0.80)'
                                : 'rgba(255, 255, 255, 0.90)',
                            },
                          ]}
                          pointerEvents="none"
                        >
                          <Ionicons name="expand-outline" size={11} color={colors.text} />
                          <Text style={[styles.detailMapExpandText, { color: colors.text }]}>
                            Tap to expand
                          </Text>
                        </View>
                      </LocationMapView>
                    </View>
                  )}
              </View>
            </>
          )}

          {/* Attached Bill / Ticket / Document / Screenshot */}
          {(() => {
            const effectiveAttachmentUri =
              expense.attachment_url ||
              expense.screenshot_path ||
              (expense as any).attachmentUrl ||
              (expense as any).media_url ||
              null;

            if (!effectiveAttachmentUri) return null;

            const isExplicitDoc = Boolean(
              expense.attachment_type === 'pdf' ||
              expense.attachment_type === 'doc' ||
              effectiveAttachmentUri.toLowerCase().endsWith('.pdf') ||
              effectiveAttachmentUri.toLowerCase().endsWith('.doc') ||
              effectiveAttachmentUri.toLowerCase().endsWith('.docx')
            );
            const isAttachmentImage = !isExplicitDoc;

            return (
              <>
                <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
                  {isAttachmentImage ? 'PAYMENT SCREENSHOT / RECEIPT' : 'ATTACHED BILL / TICKET / DOCUMENT'}
                </Text>
                <View
                  style={[
                    styles.infoCard,
                    { backgroundColor: colors.card, borderColor: colors.border },
                  ]}
                >
                  {isAttachmentImage ? (
                    <View style={styles.attachmentViewWrapper}>
                      <TouchableOpacity
                        activeOpacity={0.9}
                        onPress={() => setSelectedImagePreview(effectiveAttachmentUri)}
                        style={styles.attachmentImageContainer}
                      >
                        <PrivateImage
                          source={{ uri: effectiveAttachmentUri }}
                          style={styles.attachmentViewImage}
                          resizeMode="cover"
                        />
                        <View style={styles.imageEnlargeOverlay}>
                          <Ionicons name="expand-outline" size={15} color="#FFFFFF" />
                          <Text style={styles.imageEnlargeText}>Tap to preview</Text>
                        </View>
                      </TouchableOpacity>
                      <View style={styles.attachmentMetaRow}>
                        <View style={{ flex: 1, marginRight: 8 }}>
                          <Text style={[styles.attachmentViewTitle, { color: colors.text }]} numberOfLines={1}>
                            {expense.attachment_name || 'Receipt Photo'}
                          </Text>
                          <Text style={[styles.attachmentViewSubtitle, { color: colors.textMuted }]}>
                            Payment Screenshot / Receipt
                          </Text>
                        </View>
                        <TouchableOpacity
                          style={[styles.attachmentOpenBtn, { backgroundColor: colors.primaryLight }]}
                          onPress={() => setSelectedImagePreview(effectiveAttachmentUri)}
                        >
                          <Ionicons name="eye-outline" size={15} color={colors.primary} />
                          <Text style={[styles.attachmentOpenBtnText, { color: colors.primary }]}>View</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : (
                    <View style={styles.attachmentDocRow}>
                      <View style={[styles.attachmentDocIconBig, { backgroundColor: colors.dangerBg }]}>
                        <Ionicons
                          name={expense.attachment_type === 'pdf' ? 'document-text' : 'document-attach'}
                          size={26}
                          color={colors.danger}
                        />
                      </View>
                      <View style={{ flex: 1, marginHorizontal: 10 }}>
                        <Text style={[styles.attachmentViewTitle, { color: colors.text }]} numberOfLines={1}>
                          {expense.attachment_name || 'Attached Ticket / Document'}
                        </Text>
                        <Text style={[styles.attachmentViewSubtitle, { color: colors.textMuted }]}>
                          {expense.attachment_type === 'pdf' ? 'PDF Ticket / Document' : 'Document File'}
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={[styles.attachmentOpenBtn, { backgroundColor: colors.primary }]}
                        onPress={() => handleOpenAttachment(effectiveAttachmentUri)}
                      >
                        <Ionicons name="download-outline" size={15} color={colors.textOnSilver || '#B5504F'} />
                        <Text style={[styles.attachmentOpenBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Open</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              </>
            );
          })()}

          {/* Paid By Section */}
          <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
            PAID BY
          </Text>
          <View
            style={[
              styles.infoCard,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View style={styles.payerRow}>
              <View style={[styles.memberAvatar, { backgroundColor: colors.primaryLight }]}>
                <Text style={[styles.memberAvatarText, { color: colors.primary }]}>
                  {(payerMember?.display_name || expense.payerName || 'M')
                    .charAt(0)
                    .toUpperCase()}
                </Text>
              </View>
              <View style={{ flex: 1, marginRight: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Text style={[styles.payerName, { color: colors.text, flexShrink: 1 }]} numberOfLines={1}>
                    {payerMember?.display_name || expense.payerName || 'Member'}
                  </Text>
                  {(Boolean(myMember && payerMember && (payerMember.id === myMember.id || (myMember.profile_id && payerMember.profile_id === myMember.profile_id))) ||
                    (payerMember?.display_name || expense.payerName || '').trim().toLowerCase() === 'you') &&
                    !(payerMember?.display_name || expense.payerName || '').toLowerCase().includes('you') && (
                      <View style={[styles.payerMiniPill, { backgroundColor: colors.successBg }]}>
                        <Text style={[styles.payerMiniPillText, { color: colors.success }]}>You</Text>
                      </View>
                    )}
                </View>
                <Text style={[styles.payerSub, { color: colors.textSecondary }]} numberOfLines={1}>
                  {expense.allocationIssue ? 'Excluded from balances' : `Paid full bill via ${(expense.payment_mode || 'UPI').toUpperCase()}`}
                </Text>
              </View>
              <Text
                style={[styles.payerAmount, { color: colors.success }]}
                numberOfLines={1}
                adjustsFontSizeToFit={true}
                minimumFontScale={0.72}
              >
                {formatCurrencyAmount(expense.amount, currencyCode)}
              </Text>
            </View>
          </View>

          {/* Split Breakdown Section (Paginated by 10) */}
          <View style={styles.splitSectionHeaderRow}>
            <Text style={[styles.sectionHeader, { color: colors.textSecondary, marginBottom: 0, flexShrink: 1 }]}>
              SPLIT BREAKDOWN ({expenseSplits.length} {expenseSplits.length === 1 ? 'MEMBER' : 'MEMBERS'})
            </Text>
            <View style={styles.splitHeaderRightActions}>
              <View style={[styles.splitMethodPill, { backgroundColor: colors.primaryLight }]}>
                <Text style={[styles.splitMethodTag, { color: colors.primary }]}>
                  {(expense.split_type || 'equal').toUpperCase()} SPLIT
                </Text>
              </View>
              {canEdit && (
                <TouchableOpacity
                  style={[styles.editSplitsQuickBtn, { backgroundColor: colors.primaryLight, borderColor: colors.primary }]}
                  onPress={() => setIsEditing(true)}
                  activeOpacity={0.7}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Ionicons name="create-outline" size={12} color={colors.primary} />
                  <Text style={[styles.editSplitsQuickBtnText, { color: colors.primary }]}>Edit Splits</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>

          <View
            style={[
              styles.infoCard,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            {paginatedSplits.map((sp: any, idx: number) => (
              <View
                key={sp.id || `${sp.member_id}_${idx}`}
                style={[
                  styles.splitRow,
                  idx < paginatedSplits.length - 1 && {
                    borderBottomWidth: 1,
                    borderBottomColor: colors.borderLight,
                  },
                ]}
              >
                <View
                  style={[
                    styles.splitAvatar,
                    {
                      backgroundColor: sp.isPayer
                        ? colors.primaryLight
                        : isDark
                        ? '#334155'
                        : '#F1F5F9',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.splitAvatarText,
                      { color: sp.isPayer ? colors.primary : colors.text },
                    ]}
                  >
                    {sp.memberName.charAt(0).toUpperCase()}
                  </Text>
                </View>

                <View style={{ flex: 1, marginRight: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <Text style={[styles.splitMemberName, { color: colors.text, flexShrink: 1 }]} numberOfLines={1}>
                      {sp.memberName}
                    </Text>
                    {sp.isSelf && !sp.memberName?.toLowerCase().includes('you') && (
                      <View style={[styles.payerMiniPill, { backgroundColor: colors.primaryLight }]}>
                        <Text style={[styles.payerMiniPillText, { color: colors.primary }]}>
                          You
                        </Text>
                      </View>
                    )}
                    {sp.isPayer && (
                      <View style={[styles.payerMiniPill, { backgroundColor: colors.successBg }]}>
                        <Text style={[styles.payerMiniPillText, { color: colors.success }]}>
                          Payer
                        </Text>
                      </View>
                    )}
                    {sp.isGuest && (
                      <View
                        style={[
                          styles.payerMiniPill,
                          { backgroundColor: isDark ? 'rgba(245,158,11,0.2)' : '#FEF3C7' },
                        ]}
                      >
                        <Text style={[styles.payerMiniPillText, { color: '#D97706' }]}>
                          Guest
                        </Text>
                      </View>
                    )}
                  </View>
                  <Text style={[styles.splitShareSub, { color: colors.textSecondary }]} numberOfLines={2}>
                    {expense.allocationIssue ? 'Share unconfirmed' : sp.isPayer ? 'Included in bill' : `Owes share to ${payerMember?.display_name || expense.payerName || 'Payer'}`}
                  </Text>
                </View>

                <Text
                  style={[styles.splitShareAmount, { color: colors.text }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit={true}
                  minimumFontScale={0.72}
                >
                  {formatCurrencyAmount(sp.amount, currencyCode)}
                </Text>
              </View>
            ))}

            {splitsVisibleCount < expenseSplits.length && (
              <TouchableOpacity
                style={[styles.loadMoreBtn, { borderColor: colors.border }]}
                onPress={handleLoadMoreSplits}
                disabled={loadingMoreSplits}
              >
                {loadingMoreSplits ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Text style={[styles.loadMoreText, { color: colors.primary }]}>
                    Load More ({expenseSplits.length - splitsVisibleCount} remaining)
                  </Text>
                )}
              </TouchableOpacity>
            )}
          </View>

          {/* Dispute / Disagree Action Section */}
          {!isPaused ? (
            canDispute ? (
              <View style={styles.disputeActionSection}>
                <TouchableOpacity
                  style={[
                    styles.disputeActionBtn,
                    { backgroundColor: '#FEF3C7', borderColor: '#F59E0B' },
                  ]}
                  onPress={() => {
                    setDisputeReason('');
                    setSelectedDisputeChip('Incorrect amount');
                    setDisputeModalOpen(true);
                  }}
                  activeOpacity={0.8}
                >
                  <Ionicons name="alert-circle-outline" size={18} color="#D97706" />
                  <Text style={styles.disputeActionBtnText}>Disagree with this Bill / Dispute</Text>
                </TouchableOpacity>
                <Text style={[styles.disputeActionHelpText, { color: colors.textSecondary }]}>
                  Disputing this bill temporarily pauses the payment and excludes it from {isFriendSplitTrip ? 'direct split' : 'trip'} balances until resolved.
                </Text>
              </View>
            ) : null
          ) : (
            <View style={styles.disputeActionSection}>
              <TouchableOpacity
                style={[
                  styles.disputeActionBtn,
                  { backgroundColor: '#ECFDF5', borderColor: '#10B981' },
                ]}
                onPress={handleResumePayment}
                activeOpacity={0.8}
                disabled={isResolving}
              >
                {isResolving ? (
                  <ActivityIndicator size="small" color="#059669" />
                ) : (
                  <>
                    <Ionicons name="checkmark-circle-outline" size={18} color="#059669" />
                    <Text style={[styles.disputeActionBtnText, { color: '#059669' }]}>
                      Resolve & Resume Payment
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          )}
        </>
      ) : (
        /* EDIT MODE (Only accessible if canEdit === true) */
        <View
          style={[
            styles.editCard,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          {/* Entity Split Banner with Change Person button in Edit Mode */}
          <View
            style={[
              styles.entityBannerCard,
              {
                backgroundColor: isDark ? 'rgba(99, 102, 241, 0.12)' : '#EEF2FF',
                borderColor: isDark ? 'rgba(129, 140, 248, 0.35)' : '#C7D2FE',
                marginTop: 0,
                marginBottom: 14,
              },
            ]}
          >
            <View style={styles.entityBannerLeftCol}>
              <View style={styles.entityBannerLabelRow}>
                <Ionicons name="people-outline" size={15} color={colors.primary} />
                <Text style={[styles.entityBannerLabel, { color: colors.textSecondary }]} numberOfLines={1}>
                  Splitting with
                </Text>
              </View>
              <Text style={[styles.entityBannerTarget, { color: colors.text }]} numberOfLines={1}>
                {currentTrip?.name
                  ? currentTrip.name.replace(/^split with\s+/i, '')
                  : 'Current Trip'}
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => setShowChangeEntityModal(true)}
              style={[styles.entityChangeBtn, { backgroundColor: colors.primary }]}
              activeOpacity={0.8}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="swap-horizontal" size={14} color={primaryBtnFg} style={{ marginRight: 5 }} />
              <Text style={[styles.entityChangeBtnText, { color: primaryBtnFg }]} numberOfLines={1}>
                Change Person / Move
              </Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
            Amount ({currencyInfo.symbol})
          </Text>
          <TextInput
            style={[
              styles.inputField,
              {
                backgroundColor: colors.inputBackground,
                borderColor: colors.border,
                color: colors.text,
                fontSize: 22,
                fontWeight: '800',
              },
            ]}
            keyboardType="decimal-pad"
            value={editAmountRupees}
            onChangeText={val => {
              setEditAmountRupees(val);
              if (editSplitType === 'custom' && editParticipants.length > 0) {
                setEditCustomAmounts(equalInputs(inputPaise(val) || 0, editParticipants));
              }
            }}
            placeholder="0.00"
            placeholderTextColor={colors.textMuted}
          />

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            Title
          </Text>
          <TextInput
            style={[
              styles.inputField,
              {
                backgroundColor: colors.inputBackground,
                borderColor: colors.border,
                color: colors.text,
              },
            ]}
            value={editDescription}
            onChangeText={setEditDescription}
            placeholder="e.g. Dinner, Cab, Hotel"
            placeholderTextColor={colors.textMuted}
          />

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            Description
          </Text>
          <TextInput
            style={[
              styles.inputField,
              {
                backgroundColor: colors.inputBackground,
                borderColor: colors.border,
                color: colors.text,
                minHeight: 46,
              },
            ]}
            value={editNotes}
            onChangeText={setEditNotes}
            placeholder="e.g. Paid to merchant, extra notes..."
            placeholderTextColor={colors.textMuted}
            multiline
          />

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            Category
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 6 }}>
            {CATEGORIES.map(cat => (
              <TouchableOpacity
                key={cat}
                style={[
                  styles.chip,
                  {
                    backgroundColor: editCategory === cat ? colors.primary : colors.inputBackground,
                    borderColor: editCategory === cat ? colors.primary : colors.border,
                  },
                ]}
                onPress={() => setEditCategory(cat)}
              >
                <Text
                  style={{
                    color: editCategory === cat ? (colors.textOnSilver || '#B5504F') : colors.textSecondary,
                    fontWeight: '700',
                    fontSize: 12,
                  }}
                >
                  {cat}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            Payment Mode
          </Text>
          <View style={styles.rowGap}>
            {(['upi', 'cash', 'other'] as PaymentMode[]).map(mode => (
              <TouchableOpacity
                key={mode}
                style={[
                  styles.modeBtn,
                  {
                    backgroundColor:
                      editPaymentMode === mode ? colors.primary : colors.inputBackground,
                    borderColor: editPaymentMode === mode ? colors.primary : colors.border,
                  },
                ]}
                onPress={() => setEditPaymentMode(mode)}
              >
                <Text
                  style={{
                    color: editPaymentMode === mode ? (colors.textOnSilver || '#B5504F') : colors.textSecondary,
                    fontWeight: '700',
                    fontSize: 12,
                  }}
                >
                  {mode.toUpperCase()}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            Who Paid?
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 6 }}>
            {orderedTripMembers.map(m => {
              const isSelected = editPaidBy === m.id || Boolean(m.profile_id && editPaidBy === m.profile_id);
              return (
                <TouchableOpacity
                  key={m.id}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: isSelected ? colors.primary : colors.inputBackground,
                      borderColor: isSelected ? colors.primary : colors.border,
                    },
                  ]}
                  onPress={() => setEditPaidBy(m.id)}
                >
                  <Text
                    style={{
                      color: isSelected ? (colors.textOnSilver || '#B5504F') : colors.text,
                      fontWeight: '700',
                      fontSize: 12,
                    }}
                  >
                    {m.display_name}
                    {myMember && (m.id === myMember.id || (myMember.profile_id && m.profile_id === myMember.profile_id)) && !m.display_name.toLowerCase().includes('you')
                      ? ' (You)'
                      : ''}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* Location in Edit Mode */}
          <ExpenseLocationPicker
            compact
            enabled={editUseLocation}
            onToggleEnabled={val => {
              setEditUseLocation(val);
              if (!val) {
                setEditLocationName(null);
                setEditCoords(null);
                setEditLocationMeta(null);
              }
            }}
            locationName={editLocationName}
            coords={editCoords}
            onSelectLocation={selection => {
              if (!selection) {
                setEditLocationName(null);
                setEditCoords(null);
                setEditLocationMeta(null);
                return;
              }
              setEditUseLocation(true);
              setEditLocationName(selection.label);
              setEditCoords(
                selection.latitude != null && selection.longitude != null
                  ? { latitude: selection.latitude, longitude: selection.longitude }
                  : null
              );
              setEditLocationMeta(selection);
            }}
            autoDetectOnMount={false}
            tripExpenses={tripExpenses}
          />

          {/* Attach Ticket, Receipt or Document */}
          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            Attach Bill, Ticket or Document
          </Text>
          {editAttachmentUrl ? (
            <View
              style={[
                styles.attachmentPreviewCard,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              {editAttachmentType === 'image' || !editAttachmentType || !editAttachmentType.match(/pdf|doc/i) ? (
                <PrivateImage source={{ uri: editAttachmentUrl }} style={styles.attachmentThumbImage} resizeMode="cover" />
              ) : (
                <View style={[styles.attachmentDocIcon, { backgroundColor: colors.dangerBg }]}>
                  <Ionicons
                    name={editAttachmentType === 'pdf' ? 'document-text' : 'document-attach'}
                    size={24}
                    color={colors.danger}
                  />
                </View>
              )}

              <View style={styles.attachmentInfoCol}>
                <Text style={[styles.attachmentNameText, { color: colors.text }]} numberOfLines={1}>
                  {editAttachmentName || 'Attached Document'}
                </Text>
                <Text style={[styles.attachmentSubText, { color: colors.textMuted }]}>
                  {editAttachmentType === 'image'
                    ? 'Photo / Receipt'
                    : editAttachmentType === 'pdf'
                    ? 'PDF Ticket / Document'
                    : 'Document file'}
                </Text>
              </View>

              <TouchableOpacity
                style={styles.attachmentRemoveBtn}
                onPress={handleRemoveAttachment}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close-circle" size={22} color={colors.danger} />
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.attachmentBtnRow}>
              <TouchableOpacity
                style={[
                  styles.attachmentActionBtn,
                  { backgroundColor: colors.card, borderColor: colors.border },
                ]}
                onPress={handlePickImage}
              >
                <View style={[styles.attachIconCircle, { backgroundColor: colors.primaryLight }]}>
                  <Ionicons name="camera" size={18} color={colors.primary} />
                </View>
                <Text style={[styles.attachmentActionBtnText, { color: colors.text }]}>
                  Receipt Photo
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.attachmentActionBtn,
                  { backgroundColor: colors.card, borderColor: colors.border },
                ]}
                onPress={handlePickDocument}
              >
                <View style={[styles.attachIconCircle, { backgroundColor: isDark ? 'rgba(239, 68, 68, 0.15)' : '#FEE2E2' }]}>
                  <Ionicons name="document-attach" size={18} color={colors.danger} />
                </View>
                <Text style={[styles.attachmentActionBtnText, { color: colors.text }]}>
                  PDF / Ticket
                </Text>
              </TouchableOpacity>
            </View>
          )}

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            Split Method
          </Text>
          <View style={styles.rowGap}>
            {(['equal', 'custom'] as SplitType[]).map(st => (
              <TouchableOpacity
                key={st}
                style={[
                  styles.modeBtn,
                  {
                    backgroundColor: editSplitType === st ? colors.primary : colors.inputBackground,
                    borderColor: editSplitType === st ? colors.primary : colors.border,
                  },
                ]}
                onPress={() => setEditSplitType(st)}
              >
                <Text
                  style={{
                    color: editSplitType === st ? (colors.textOnSilver || '#B5504F') : colors.textSecondary,
                    fontWeight: '700',
                    fontSize: 12,
                  }}
                >
                  {st === 'equal' ? 'Split Equally' : 'Custom Amounts'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            Participants ({editParticipants.length})
          </Text>
          <View style={{ marginTop: 6 }}>
            {orderedTripMembers.map(m => {
              const selected = editParticipants.includes(m.id);
              const eqShare = inputPaise(editEqualAmounts[m.id] ?? '');

              return (
                <View
                  key={m.id}
                  style={[
                    styles.editParticipantRow,
                    { borderBottomColor: colors.borderLight },
                  ]}
                >
                  <TouchableOpacity
                    style={styles.editParticipantLeft}
                    onPress={() => toggleEditParticipant(m.id)}
                  >
                    <Ionicons
                      name={selected ? 'checkbox' : 'square-outline'}
                      size={20}
                      color={selected ? colors.primary : colors.textMuted}
                    />
                    <Text style={[styles.splitMemberName, { color: colors.text }]}>
                      {m.display_name}
                      {myMember && (m.id === myMember.id || (myMember.profile_id && m.profile_id === myMember.profile_id)) && !m.display_name.toLowerCase().includes('you')
                        ? ' (You)'
                        : ''}
                    </Text>
                  </TouchableOpacity>

                  {selected && (
                    editSplitType === 'equal' ? (
                      <Text style={{ color: colors.textSecondary, fontWeight: '700' }}>
                        {formatCurrencyAmount(eqShare, currencyCode)}
                      </Text>
                    ) : (
                      <TextInput
                        style={[
                          styles.customAmountInput,
                          {
                            backgroundColor: colors.inputBackground,
                            borderColor: colors.border,
                            color: colors.text,
                          },
                        ]}
                        keyboardType="decimal-pad"
                        value={editCustomAmounts[m.id] ?? ''}
                        onChangeText={v =>
                          setEditCustomAmounts(prev => ({
                            ...prev,
                            [m.id]: v,
                          }))
                        }
                        placeholder="0.00"
                        placeholderTextColor={colors.textMuted}
                      />
                    )
                  )}
                </View>
              );
            })}
          </View>

          <TouchableOpacity
            style={[styles.saveBtn, { backgroundColor: colors.primary }]}
            onPress={handleSaveChanges}
            disabled={saving || deleting}
          >
            {saving ? (
              <ActivityIndicator color={primaryBtnFg} />
            ) : (
              <Text style={[styles.saveBtnText, { color: primaryBtnFg }]}>Save Updated Bill</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.deleteExpenseBtn,
              { backgroundColor: colors.dangerBg, borderColor: colors.danger },
            ]}
            onPress={handleDeleteExpense}
            disabled={saving || deleting}
          >
            {deleting ? (
              <ActivityIndicator color={colors.danger} />
            ) : (
              <View style={styles.deleteExpenseBtnContent}>
                <Ionicons name="trash-outline" size={17} color={colors.danger} />
                <Text style={[styles.deleteExpenseBtnText, { color: colors.danger }]}>
                  Delete This Bill
                </Text>
              </View>
            )}
          </TouchableOpacity>
        </View>
      )}
      </ScrollView>
      </KeyboardAvoidingView>

      {/* Fullscreen Image Preview Modal */}
      {selectedImagePreview && (
        <Modal
          visible={Boolean(selectedImagePreview)}
          transparent
          animationType="fade"
          onRequestClose={() => setSelectedImagePreview(null)}
        >
          <View style={styles.imageModalOverlay}>
            <TouchableOpacity
              style={styles.imageModalCloseBtn}
              onPress={() => setSelectedImagePreview(null)}
            >
              <Ionicons name="close" size={26} color="#FFFFFF" />
            </TouchableOpacity>
            <PrivateImage
              source={{ uri: selectedImagePreview }}
              style={styles.fullscreenModalImage}
              resizeMode="contain"
            />
          </View>
        </Modal>
      )}

      {/* Disagree / Dispute Modal */}
      {disputeModalOpen && (
        <Modal
          visible={disputeModalOpen}
          transparent
          animationType="slide"
          onRequestClose={() => setDisputeModalOpen(false)}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.disputeModalOverlay}
          >
            <TouchableOpacity
              style={StyleSheet.absoluteFill}
              activeOpacity={1}
              onPress={() => setDisputeModalOpen(false)}
            />
            <View
              style={[
                styles.disputeModalCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.disputeModalHeader}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                  <Ionicons name="pause-circle" size={22} color="#D97706" />
                  <Text style={[styles.disputeModalTitle, { color: colors.text }]} numberOfLines={1}>
                    Disagree & Pause Payment
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => setDisputeModalOpen(false)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Ionicons name="close" size={22} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>

              <Text style={[styles.disputeModalSubtitle, { color: colors.textSecondary }]}>
                This bill will be frozen and excluded from all debt and settlement calculations until resolved.
              </Text>

              <Text style={[styles.disputeReasonSectionLabel, { color: colors.text }]}>
                Select a reason:
              </Text>
              <View style={styles.reasonChipsRow}>
                {[
                  'Incorrect amount',
                  'I was not included',
                  'Already paid separately',
                  'Duplicate bill',
                  'Other',
                ].map(chip => (
                  <TouchableOpacity
                    key={chip}
                    style={[
                      styles.reasonChip,
                      {
                        backgroundColor:
                          selectedDisputeChip === chip
                            ? '#FEF3C7'
                            : isDark
                            ? '#334155'
                            : '#F1F5F9',
                        borderColor: selectedDisputeChip === chip ? '#F59E0B' : 'transparent',
                      },
                    ]}
                    onPress={() => {
                      setSelectedDisputeChip(chip);
                      if (chip !== 'Other') setDisputeReason(chip);
                    }}
                  >
                    <Text
                      style={[
                        styles.reasonChipText,
                        {
                          color:
                            selectedDisputeChip === chip
                              ? '#92400E'
                              : colors.textSecondary,
                        },
                      ]}
                    >
                      {chip}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <TextInput
                style={[
                  styles.disputeTextInput,
                  {
                    backgroundColor: colors.inputBackground,
                    borderColor: colors.border,
                    color: colors.text,
                  },
                ]}
                placeholder="Optional explanation / note..."
                placeholderTextColor={colors.textMuted}
                value={disputeReason}
                onChangeText={setDisputeReason}
                multiline
                numberOfLines={3}
              />

              <View style={styles.disputeModalFooter}>
                <TouchableOpacity
                  style={[styles.disputeCancelBtn, { borderColor: colors.border }]}
                  onPress={() => setDisputeModalOpen(false)}
                >
                  <Text style={[styles.disputeCancelBtnText, { color: colors.textSecondary }]}>
                    Cancel
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.disputeSubmitBtn, { backgroundColor: '#D97706' }]}
                  onPress={handleConfirmDispute}
                  disabled={isDisputing}
                >
                  {isDisputing ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <Ionicons name="pause" size={16} color="#FFFFFF" />
                      <Text style={styles.disputeSubmitBtnText}>Pause Payment</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      )}

      <ChangeEntityModal
        visible={showChangeEntityModal}
        onClose={() => setShowChangeEntityModal(false)}
        onSelectEntity={handleMoveExpenseToNewEntity}
        title="Move Bill to Another Person or Trip"
        subtitle="Select who you want to move this bill to"
        currentEntityId={tripId}
      />

      {/* In-App Expandable Expense Location Map Sheet */}
      <DraggableBottomSheet
        visible={showExpenseMapSheet}
        onClose={() => setShowExpenseMapSheet(false)}
        sheetStyle={{
          maxWidth: 640,
          alignSelf: 'center',
          width: '100%',
          backgroundColor: colors.card,
          paddingHorizontal: 16,
        }}
      >
        <View style={styles.mapSheetBody}>
          <View style={styles.mapSheetHeader}>
            <View style={{ flex: 1, marginRight: 10 }}>
              <Text style={[styles.mapSheetTitle, { color: colors.text }]} numberOfLines={1}>
                {expense?.location || 'Expense Location'}
              </Text>
              {expense?.latitude != null && expense?.longitude != null && (
                <Text
                  style={[styles.locationDetailCoords, { color: colors.textMuted }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.72}
                >
                  GPS: {Number(expense.latitude).toFixed(5)}, {Number(expense.longitude).toFixed(5)}
                </Text>
              )}
            </View>
            <TouchableOpacity
              style={[styles.mapSheetCloseBtn, { backgroundColor: colors.inputBackground }]}
              onPress={() => setShowExpenseMapSheet(false)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close" size={18} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          {expense?.latitude != null &&
            expense?.longitude != null &&
            Number.isFinite(Number(expense.latitude)) &&
            Number.isFinite(Number(expense.longitude)) && (
              <LocationMapView
                key={`detail_map_${expenseMapResetKey}`}
                latitude={Number(expense.latitude)}
                longitude={Number(expense.longitude)}
                markerCoords={{
                  latitude: Number(expense.latitude),
                  longitude: Number(expense.longitude),
                }}
                zoom={expenseMapZoom}
                height={300}
                borderRadius={14}
                interactive
                showControls
                showPin
                showAttribution
                onZoomChange={setExpenseMapZoom}
                onRecenterPress={() => {
                  setExpenseMapZoom(PICKER_MAP_ZOOM);
                  setExpenseMapResetKey(k => k + 1);
                }}
              />
            )}

          <TouchableOpacity
            style={[styles.mapSheetOpenExternalBtn, { backgroundColor: colors.primary }]}
            onPress={() => {
              if (expense?.latitude != null && expense?.longitude != null) {
                const lat = expense.latitude;
                const lng = expense.longitude;
                const label = encodeURIComponent(expense.location || expense.description || 'Expense Location');
                const url = Platform.select({
                  ios: `maps:0,0?q=${label}@${lat},${lng}`,
                  android: `geo:0,0?q=${lat},${lng}(${label})`,
                  default: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
                });
                if (url) openPrivateMedia(url).catch(() => {});
              }
            }}
            activeOpacity={0.85}
          >
            <Ionicons name="navigate-outline" size={16} color={colors.textOnSilver || '#B5504F'} />
            <Text style={[styles.mapSheetOpenExternalText, { color: colors.textOnSilver || '#B5504F' }]}>
              Open in Maps
            </Text>
          </TouchableOpacity>
        </View>
      </DraggableBottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: Platform.OS === 'ios' ? 54 : 16,
    paddingBottom: 12,
    paddingHorizontal: 12,
  },
  headerBackBtn: {
    padding: 6,
    marginRight: 4,
  },
  headerTitleCol: {
    flex: 1,
  },
  headerTitleText: {
    fontSize: 16,
    fontWeight: '700',
  },
  headerSubtitleText: {
    fontSize: 11,
    marginTop: 1,
  },
  headerActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerDeleteBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerEditBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  headerEditBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  deleteExpenseBtn: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  entityBannerCard: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 12,
    marginBottom: 6,
  },
  entityBannerLeftCol: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 130,
  },
  entityBannerLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 2,
  },
  entityBannerLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    flexShrink: 1,
  },
  entityBannerTarget: {
    fontSize: 15,
    fontWeight: '800',
    marginTop: 1,
  },
  entityChangeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 9,
  },
  entityChangeBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  deleteExpenseBtnContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  deleteExpenseBtnText: {
    fontWeight: '700',
    fontSize: 14,
  },
  content: {
    padding: 14,
    paddingBottom: 72,
  },
  centerContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    fontWeight: '600',
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginTop: 12,
  },
  emptySubtitle: {
    fontSize: 13,
    textAlign: 'center',
    marginTop: 6,
    marginBottom: 20,
  },
  backBtn: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  backBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  permissionBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 14,
    gap: 10,
  },
  permissionBannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 8,
  },
  permissionBannerText: {
    fontSize: 12,
    fontWeight: '700',
    flex: 1,
  },
  editToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    gap: 5,
  },
  editToggleBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  heroCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
    marginBottom: 20,
  },
  heroTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  categoryIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  categoryEmoji: {
    fontSize: 24,
  },
  badgesRow: {
    flexDirection: 'row',
    gap: 8,
  },
  pillBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  pillBadgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  billTitle: {
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 6,
  },
  billDescriptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  billDescriptionText: {
    fontSize: 13.5,
    fontWeight: '500',
    flex: 1,
  },
  billAmount: {
    fontSize: 32,
    fontWeight: '900',
  },
  metaDivider: {
    height: 1,
    marginVertical: 14,
  },
  metaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaItemText: {
    fontSize: 12,
    fontWeight: '600',
  },
  sectionHeader: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 8,
    marginLeft: 4,
  },
  infoCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    marginBottom: 20,
  },
  payerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  memberAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  memberAvatarText: {
    fontSize: 17,
    fontWeight: '800',
  },
  payerName: {
    fontSize: 16,
    fontWeight: '700',
  },
  payerSub: {
    fontSize: 12,
    marginTop: 2,
  },
  payerAmount: {
    fontSize: 17,
    fontWeight: '800',
  },
  splitSectionHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  splitHeaderRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  splitMethodPill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
  },
  splitMethodTag: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  editSplitsQuickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  editSplitsQuickBtnText: {
    fontSize: 11,
    fontWeight: '700',
  },
  saveSplitsDirectBtn: {
    marginTop: 12,
    marginBottom: 4,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveSplitsBtnContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  saveSplitsDirectBtnText: {
    fontSize: 15,
    fontWeight: '800',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  splitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    gap: 12,
  },
  splitAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splitAvatarText: {
    fontSize: 15,
    fontWeight: '700',
  },
  splitMemberName: {
    fontSize: 15,
    fontWeight: '700',
  },
  payerMiniPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  payerMiniPillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  splitShareSub: {
    fontSize: 12,
    marginTop: 2,
  },
  splitShareAmount: {
    fontSize: 15,
    fontWeight: '800',
  },
  loadMoreBtn: {
    marginTop: 10,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  loadMoreText: {
    fontSize: 12,
    fontWeight: '700',
  },
  editCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  inputField: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    marginRight: 8,
  },
  rowGap: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  editParticipantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  editParticipantLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  customAmountInput: {
    width: 90,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'right',
  },
  saveBtn: {
    marginTop: 20,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  locationCompactCard: {
    padding: 10,
  },
  locationViewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 1,
  },
  locationDetailIconBox: {
    width: 32,
    height: 32,
    borderRadius: 9,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 9,
  },
  locationDetailTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  locationDetailCoords: {
    fontSize: 11,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  mapOpenBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  mapOpenBtnText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '700',
  },
  detailMapPreviewWrap: {
    marginTop: 8,
  },
  detailMapExpandPill: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  detailMapExpandText: {
    fontSize: 10,
    fontWeight: '700',
  },
  mapSheetBody: {
    paddingBottom: 8,
    gap: 12,
  },
  mapSheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  mapSheetTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  mapSheetCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mapSheetOpenExternalBtn: {
    height: 44,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  mapSheetOpenExternalText: {
    fontSize: 14,
    fontWeight: '800',
  },
  locationEditCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    marginVertical: 4,
  },
  locationTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  locationIconBox: {
    width: 34,
    height: 34,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  locationTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  locationSubtitle: {
    fontSize: 12,
    marginTop: 1,
  },
  locationChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
  },
  locationChipText: {
    fontSize: 12,
    fontWeight: '500',
    flex: 1,
  },
  attachmentViewWrapper: {
    width: '100%',
  },
  attachmentImageContainer: {
    width: '100%',
    height: 180,
    borderRadius: 12,
    overflow: 'hidden',
    position: 'relative',
    backgroundColor: '#000',
  },
  attachmentViewImage: {
    width: '100%',
    height: '100%',
  },
  imageEnlargeOverlay: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  imageEnlargeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '600',
  },
  attachmentMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  attachmentViewTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  attachmentViewSubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  attachmentOpenBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    gap: 4,
  },
  attachmentOpenBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  attachmentDocRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  attachmentDocIconBig: {
    width: 48,
    height: 48,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachmentBtnRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 6,
  },
  attachmentActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    gap: 10,
  },
  attachIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachmentActionBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  attachmentPreviewCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 6,
  },
  attachmentThumbImage: {
    width: 48,
    height: 48,
    borderRadius: 8,
  },
  attachmentDocIcon: {
    width: 48,
    height: 48,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachmentInfoCol: {
    flex: 1,
    marginLeft: 12,
    marginRight: 8,
  },
  attachmentNameText: {
    fontSize: 14,
    fontWeight: '600',
  },
  attachmentSubText: {
    fontSize: 12,
    marginTop: 2,
  },
  attachmentRemoveBtn: {
    padding: 4,
  },
  imageModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  imageModalCloseBtn: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 54 : 24,
    right: 20,
    zIndex: 10,
    padding: 8,
  },
  fullscreenModalImage: {
    width: '92%',
    height: '80%',
  },
  disputeBannerContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 14,
    gap: 10,
  },
  resumePaymentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  resumePaymentBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  disputeActionSection: {
    marginTop: 18,
    alignItems: 'center',
  },
  disputeActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 12,
    borderWidth: 1,
    width: '100%',
  },
  disputeActionBtnText: {
    color: '#D97706',
    fontSize: 14,
    fontWeight: '700',
  },
  disputeActionHelpText: {
    fontSize: 12,
    textAlign: 'center',
    marginTop: 6,
    paddingHorizontal: 12,
    lineHeight: 16,
  },
  disputeModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  disputeModalCard: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderBottomWidth: 0,
    padding: 20,
    paddingBottom: Platform.OS === 'ios' ? 36 : 24,
  },
  disputeModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  disputeModalTitle: {
    fontSize: 17,
    fontWeight: '800',
    flex: 1,
  },
  disputeModalSubtitle: {
    fontSize: 13,
    marginBottom: 14,
    lineHeight: 18,
  },
  disputeReasonSectionLabel: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 8,
  },
  reasonChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  reasonChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
  },
  reasonChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  disputeTextInput: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    fontSize: 14,
    minHeight: 70,
    textAlignVertical: 'top',
    marginBottom: 16,
  },
  disputeModalFooter: {
    flexDirection: 'row',
    gap: 12,
  },
  disputeCancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  disputeCancelBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  disputeSubmitBtn: {
    flex: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 10,
  },
  disputeSubmitBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
});
