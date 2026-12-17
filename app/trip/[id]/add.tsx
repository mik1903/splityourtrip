import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Keyboard,
  Switch,
  Alert,
  Platform,
  Image,
  KeyboardAvoidingView,
  Linking,
  BackHandler,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { useTripStore, findMyMember } from '../../../src/features/trips/useTripStore';
import { useAuthStore } from '../../../src/features/auth/useAuthStore';
import { PaymentMode, SplitType, TripMember } from '../../../src/types/database';
import { theme } from '../../../src/theme/colors';
import { useTheme } from '../../../src/theme/useThemeStore';
import { getCurrencyInfo, formatCurrencyAmount } from '../../../src/services/currency';
import { extractPaymentFromScreenshot } from '../../../src/services/receiptOcr';
import { AppStorage } from '../../../src/lib/storage';
import { sendAutomatedWhatsAppExpenseAlert } from '../../../src/services/whatsappService';
import BillScannerModal, { ScannedBillResult } from '../../../src/components/BillScannerModal';
import { scaleFont } from '../../../src/theme/responsive';
import { ChangeEntityModal, SelectedEntity } from '../../../src/components/ChangeEntityModal';

const CATEGORIES = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];

export default function AddExpenseScreen() {
  const {
    id,
    expenseId,
    prefillAmount,
    prefillDescription,
    prefillCategory,
    prefillReceiver,
    upiTxnId: paramUpiTxnId,
    paymentApp: paramPaymentApp,
    attachmentUri: paramAttachmentUri,
    fromShare,
    prefillPaidBy,
    prefillParticipants,
    prefillPaymentMode,
    voicePrompt,
  } = useLocalSearchParams<{
    id: string;
    expenseId?: string;
    prefillAmount?: string;
    prefillDescription?: string;
    prefillCategory?: string;
    prefillReceiver?: string;
    upiTxnId?: string;
    paymentApp?: string;
    attachmentUri?: string;
    fromShare?: string;
    prefillPaidBy?: string;
    prefillParticipants?: string;
    prefillPaymentMode?: string;
    voicePrompt?: string;
  }>();

  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, profile } = useAuthStore();
  const currentUserPhone =
    profile?.phone_number || (user as any)?.phone || (user as any)?.user_metadata?.phone_number;
  const {
    trips,
    members: rawMembers,
    expenses,
    addExpense,
    updateExpense,
    moveExpenseToTrip,
    findOrCreateFriendSplitTrip,
    loadTripDetails,
  } = useTripStore();
  const { colors, isDark } = useTheme();

  const [targetTripId, setTargetTripId] = useState<string>(id as string);
  const [showChangeEntityModal, setShowChangeEntityModal] = useState(false);
  const [localTripMembers, setLocalTripMembers] = useState<TripMember[]>([]);

  React.useEffect(() => {
    const activeId = targetTripId || id;
    if (activeId) {
      const { AppStorage } = require('../../../src/lib/storage');
      AppStorage.getItem(`@splityourtrip_local_details_${activeId}`).then((raw: string | null) => {
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed.members) && parsed.members.length > 0) {
              setLocalTripMembers(parsed.members);
            }
          } catch {}
        }
      });
      loadTripDetails(activeId);
    }
  }, [targetTripId, id]);

  const handleSelectNewEntity = async (entity: SelectedEntity) => {
    setShowChangeEntityModal(false);
    let newTripId = entity.type === 'trip' ? entity.id : '';
    if (entity.type === 'friend' && entity.friend) {
      const friendTrip = await findOrCreateFriendSplitTrip(entity.friend);
      if (friendTrip) {
        newTripId = friendTrip.id;
      }
    }
    if (newTripId && newTripId !== targetTripId) {
      setTargetTripId(newTripId);
      loadTripDetails(newTripId).catch(() => {});
    }
  };

  // Only use members belonging to THIS trip so stale members from a previous trip are never selected
  const members = React.useMemo(() => {
    const activeId = targetTripId || id;
    const fromStore = rawMembers.filter(m => m.trip_id === activeId);
    if (fromStore.length > 0) return fromStore;
    return localTripMembers;
  }, [rawMembers, localTripMembers, targetTripId, id]);

  const currentTrip = trips.find(t => t.id === targetTripId) || trips.find(t => t.id === id);
  const currencyInfo = getCurrencyInfo(currentTrip?.currency);

  const myMember = React.useMemo(() => {
    return findMyMember(members, user?.id, currentUserPhone);
  }, [members, user?.id, currentUserPhone]);

  const getMemberDisplayName = React.useCallback(
    (m: TripMember) => {
      if (myMember?.id === m.id) {
        if (m.display_name.toLowerCase() === 'you' || m.display_name.endsWith('(You)')) {
          return m.display_name;
        }
        return `${m.display_name} (You)`;
      }
      return m.display_name;
    },
    [myMember?.id]
  );

  const existingExpense = expenseId ? expenses.find(e => e.id === expenseId) : null;

  const [amountRupees, setAmountRupees] = useState(
    existingExpense
      ? (existingExpense.amount / 100).toString()
      : prefillAmount || ''
  );

  const budgetWarning = React.useMemo(() => {
    if (!currentTrip?.budget_per_person_paise || currentTrip.budget_per_person_paise <= 0) return null;
    const memberCount = Math.max(1, members.filter(m => !m.trip_id || m.trip_id === currentTrip.id).length);
    const existingSpent = expenses
      .filter(e => (!e.trip_id || e.trip_id === currentTrip.id) && e.id !== expenseId && e.category !== 'settlement')
      .reduce((sum, e) => sum + (e.amount || 0), 0);
    const newAmountPaise = Math.round((parseFloat(amountRupees) || 0) * 100);
    if (newAmountPaise <= 0) return null;
    const projectedTotal = existingSpent + newAmountPaise;
    const totalBudget = currentTrip.budget_per_person_paise * memberCount;
    if (projectedTotal > totalBudget) {
      const perPersonSpent = Math.round(projectedTotal / memberCount);
      return {
        exceeded: true,
        perPersonSpent,
        budgetPerPerson: currentTrip.budget_per_person_paise,
        currency: currentTrip.currency || 'INR',
      };
    }
    return null;
  }, [currentTrip, members, expenses, amountRupees, expenseId]);
  const [alternativeAmount, setAlternativeAmount] = useState<string | null>(null);
  const [rupeeOcrMisread, setRupeeOcrMisread] = useState<boolean>(false);
  const [rupeeOcrReason, setRupeeOcrReason] = useState<string>('');
  const [description, setDescription] = useState(
    existingExpense?.description || prefillDescription || ''
  );
  const [category, setCategory] = useState(
    existingExpense?.category || prefillCategory || 'Food'
  );
  const [paymentMode, setPaymentMode] = useState<PaymentMode>(
    (existingExpense?.payment_mode as PaymentMode) ||
    (prefillPaymentMode && ['upi', 'cash', 'other'].includes(prefillPaymentMode.toLowerCase())
      ? (prefillPaymentMode.toLowerCase() as PaymentMode)
      : (paramPaymentApp || paramUpiTxnId ? 'upi' : 'upi'))
  );
  const [upiTxnId, setUpiTxnId] = useState<string>(
    (existingExpense as any)?.upi_txn_id || paramUpiTxnId || ''
  );
  const [detectedApp, setDetectedApp] = useState<string | null>(paramPaymentApp || null);
  const [isScanningReceipt, setIsScanningReceipt] = useState(false);
  const [showBillScanner, setShowBillScanner] = useState(false);

  const [splitType, setSplitType] = useState<SplitType>(
    (existingExpense?.split_type as SplitType) || 'equal'
  );
  const [paidBy, setPaidBy] = useState<string>(
    existingExpense?.paid_by || prefillPaidBy || ''
  );
  const [selectedParticipants, setSelectedParticipants] = useState<string[]>(() => {
    if (existingExpense?.splits && existingExpense.splits.length > 0) {
      const pIds = existingExpense.splits
        .map(s => {
          const m = members.find(
            mem => (s.member_id && mem.id === s.member_id) || (s.profile_id && mem.profile_id === s.profile_id)
          );
          return m?.id || s.member_id || s.profile_id;
        })
        .filter(Boolean) as string[];
      if (pIds.length > 0) return pIds;
    }
    if (prefillParticipants) {
      const pList = prefillParticipants.split(',').filter(Boolean);
      if (pList.length > 0) return pList;
    }
    return members.map(m => m.id);
  });
  const [customAmounts, setCustomAmounts] = useState<Record<string, string>>(() => {
    if (existingExpense?.splits && existingExpense.splits.length > 0) {
      const savedCustom: Record<string, string> = {};
      existingExpense.splits.forEach(s => {
        const m = members.find(
          mem => (s.member_id && mem.id === s.member_id) || (s.profile_id && mem.profile_id === s.profile_id)
        );
        const mId = m?.id || s.member_id || s.profile_id;
        if (mId) {
          const amt = Number(s.amount !== undefined ? s.amount : s.share_amount) || 0;
          savedCustom[mId] = (amt / 100).toString();
        }
      });
      return savedCustom;
    }
    return {};
  });
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Location attachment state (default: turned off)
  const [useLocation, setUseLocation] = useState(false);
  const [locationName, setLocationName] = useState<string | null>(null);
  const [coords, setCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [fetchingLocation, setFetchingLocation] = useState(false);

  // Ticket / Receipt / Document attachment state
  const initialAttachment =
    existingExpense?.attachment_url ||
    existingExpense?.screenshot_path ||
    (existingExpense as any)?.media_url ||
    paramAttachmentUri ||
    null;

  const [attachmentUri, setAttachmentUri] = useState<string | null>(initialAttachment);
  const [attachmentName, setAttachmentName] = useState<string | null>(
    existingExpense?.attachment_name ||
      (paramAttachmentUri
        ? `Payment_Screenshot_${(paramPaymentApp || 'upi').replace(/[^a-zA-Z0-9]/g, '')}.jpg`
        : null)
  );
  const [attachmentType, setAttachmentType] = useState<'image' | 'pdf' | 'doc' | null>(
    (existingExpense?.attachment_type as any) || (initialAttachment ? 'image' : null)
  );

  React.useEffect(() => {
    if (paramAttachmentUri) {
      setAttachmentUri(paramAttachmentUri);
      setAttachmentType('image');
      setAttachmentName(
        `Payment_Screenshot_${(paramPaymentApp || 'upi').replace(/[^a-zA-Z0-9]/g, '')}.jpg`
      );
    }
  }, [paramAttachmentUri, paramPaymentApp]);

  const handleBackAction = React.useCallback(() => {
    if (fromShare === 'true') {
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace({
          pathname: '/shared-payment',
          params: {
            imageUri: attachmentUri || paramAttachmentUri || '',
            amount: amountRupees,
            description: description,
            category: category,
            receiverName: prefillReceiver || '',
            detectedApp: detectedApp || paramPaymentApp || '',
            upiTxnId: upiTxnId || paramUpiTxnId || '',
            alternativeAmount: alternativeAmount || '',
            rupeeOcrMisread: rupeeOcrMisread ? 'true' : 'false',
            rupeeOcrReason: rupeeOcrReason || '',
          },
        });
      }
      return true;
    }

    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(id ? `/trip/${id}` : '/(tabs)');
    }
    return true;
  }, [
    fromShare,
    router,
    attachmentUri,
    paramAttachmentUri,
    amountRupees,
    description,
    category,
    prefillReceiver,
    detectedApp,
    paramPaymentApp,
    upiTxnId,
    paramUpiTxnId,
    alternativeAmount,
    rupeeOcrMisread,
    rupeeOcrReason,
    id,
  ]);

  React.useEffect(() => {
    const onBackPress = () => {
      if (fromShare === 'true') {
        handleBackAction();
        return true;
      }
      return false;
    };

    const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
    return () => sub.remove();
  }, [fromShare, handleBackAction]);

  const handleScanComplete = (scanned: ScannedBillResult) => {
    if (scanned.amount) {
      setAmountRupees(scanned.amount);
      if (scanned.alternativeAmount) {
        setAlternativeAmount(scanned.alternativeAmount);
        setRupeeOcrMisread(Boolean(scanned.rupeeOcrMisread));
        setRupeeOcrReason(scanned.rupeeOcrReason || '');
      }
      if (splitType === 'custom' && selectedParticipants.length > 0) {
        const num = parseFloat(scanned.amount) || 0;
        const per = (num / selectedParticipants.length).toFixed(2);
        const autoMap: Record<string, string> = {};
        selectedParticipants.forEach(pId => {
          autoMap[pId] = per;
        });
        setCustomAmounts(autoMap);
      }
    }
    if (scanned.description) {
      setDescription(scanned.description);
    }
    if (scanned.category) {
      setCategory(scanned.category);
    }
    if (scanned.paymentMode) {
      setPaymentMode(scanned.paymentMode);
    }
    if (scanned.upiTxnId) {
      setUpiTxnId(scanned.upiTxnId);
    }
    if (scanned.detectedApp) {
      setDetectedApp(scanned.detectedApp);
    }
    if (scanned.imageUri) {
      setAttachmentUri(scanned.imageUri);
      setAttachmentType('image');
      setAttachmentName(`Scanned_Bill_${Date.now()}.jpg`);
    }
  };

  const effectiveAltAmount =
    alternativeAmount ||
    (amountRupees.startsWith('7') &&
    parseFloat(amountRupees) >= 710 &&
    parseFloat(amountRupees.slice(1)) >= 10
      ? amountRupees.slice(1)
      : null);

  const handleToggleRupeeOcrAmount = () => {
    if (!effectiveAltAmount) return;
    const current = amountRupees;
    const next = effectiveAltAmount;
    setAmountRupees(next);
    setAlternativeAmount(current);
    setRupeeOcrMisread(prev => !prev);

    if (splitType === 'custom' && selectedParticipants.length > 0) {
      const num = parseFloat(next) || 0;
      const per = (num / selectedParticipants.length).toFixed(2);
      const autoMap: Record<string, string> = {};
      selectedParticipants.forEach(pId => {
        autoMap[pId] = per;
      });
      setCustomAmounts(autoMap);
    }
  };

  const handleScanReceipt = () => {
    setShowBillScanner(true);
  };

  const handlePickImage = () => {
    Alert.alert(
      'Attach Receipt / Bill',
      'Choose how you would like to add the bill or receipt:',
      [
        {
          text: 'Scan with Camera',
          onPress: () => setShowBillScanner(true),
        },
        {
          text: 'Choose from Gallery',
          onPress: async () => {
            try {
              const result = await ImagePicker.launchImageLibraryAsync({
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
                allowsEditing: false,
                quality: 0.8,
              });
              if (!result.canceled && result.assets && result.assets.length > 0) {
                const asset = result.assets[0];
                setAttachmentUri(asset.uri);
                setAttachmentName(asset.fileName || 'Receipt Photo.jpg');
                setAttachmentType('image');
              }
            } catch (e: any) {
              Alert.alert('Error', e?.message || 'Could not pick photo');
            }
          },
        },
        { text: 'Cancel', style: 'cancel' },
      ]
    );
  };

  const handlePickDocument = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        const file = result.assets[0];
        setAttachmentUri(file.uri);
        setAttachmentName(file.name || 'Document.pdf');
        const isPdf = file.name?.toLowerCase().endsWith('.pdf') || file.mimeType?.includes('pdf');
        setAttachmentType(isPdf ? 'pdf' : file.mimeType?.startsWith('image') ? 'image' : 'doc');
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not pick document');
    }
  };

  const handleRemoveAttachment = () => {
    setAttachmentUri(null);
    setAttachmentName(null);
    setAttachmentType(null);
  };

  React.useEffect(() => {
    if (id) {
      loadTripDetails(id);
    }
  }, [id]);

  const hasLoadedExistingExpenseRef = React.useRef(false);

  React.useEffect(() => {
    if (existingExpense && !hasLoadedExistingExpenseRef.current) {
      hasLoadedExistingExpenseRef.current = true;
      setAmountRupees((existingExpense.amount / 100).toString());
      setDescription(existingExpense.description);
      setCategory(existingExpense.category || 'Food');
      setPaymentMode((existingExpense.payment_mode as PaymentMode) || 'upi');
      setSplitType((existingExpense.split_type as SplitType) || 'equal');
      if (existingExpense.paid_by) {
        const match = members.find(
          m => m.id === existingExpense.paid_by || (m.profile_id && m.profile_id === existingExpense.paid_by)
        );
        setPaidBy(match?.id || existingExpense.paid_by);
      }
      const existingAttachment =
        existingExpense.attachment_url ||
        existingExpense.screenshot_path ||
        (existingExpense as any).media_url;
      if (existingAttachment) {
        setAttachmentUri(existingAttachment);
        setAttachmentName(existingExpense.attachment_name || 'Receipt Photo');
        setAttachmentType((existingExpense.attachment_type as any) || 'image');
      }
      if (existingExpense.splits && existingExpense.splits.length > 0) {
        const validParticipants: string[] = [];
        const savedCustom: Record<string, string> = {};
        existingExpense.splits.forEach(s => {
          const m = members.find(
            mem => (s.member_id && mem.id === s.member_id) || (s.profile_id && mem.profile_id === s.profile_id)
          );
          const mId = m?.id || s.member_id || s.profile_id;
          if (mId) {
            validParticipants.push(mId);
            const amt = Number(s.amount !== undefined ? s.amount : s.share_amount) || 0;
            savedCustom[mId] = (amt / 100).toString();
          }
        });
        if (validParticipants.length > 0) {
          setSelectedParticipants(validParticipants);
        }
        setCustomAmounts(savedCustom);
      }
      if (existingExpense.location) {
        setUseLocation(true);
        setLocationName(existingExpense.location);
        if (existingExpense.latitude && existingExpense.longitude) {
          setCoords({
            latitude: existingExpense.latitude,
            longitude: existingExpense.longitude,
          });
        }
      }
    }
  }, [expenseId, existingExpense, members]);

  React.useEffect(() => {
    if (!existingExpense) {
      if (prefillAmount) setAmountRupees(prefillAmount);
      if (prefillDescription) setDescription(prefillDescription);
      if (prefillCategory && CATEGORIES.includes(prefillCategory)) setCategory(prefillCategory);
      if (prefillPaymentMode && ['upi', 'cash', 'other'].includes(prefillPaymentMode.toLowerCase())) {
        setPaymentMode(prefillPaymentMode.toLowerCase() as PaymentMode);
      }
    }
  }, [prefillAmount, prefillDescription, prefillCategory, prefillPaymentMode, existingExpense]);

  React.useEffect(() => {
    if (members.length > 0 && !existingExpense) {
      const myMember = findMyMember(members, user?.id, currentUserPhone);

      // Handle prefilled paidBy from voice or navigation
      if (prefillPaidBy && members.some(m => m.id === prefillPaidBy)) {
        setPaidBy(prefillPaidBy);
      } else if (!paidBy || !members.some(m => m.id === paidBy)) {
        if (myMember) {
          setPaidBy(myMember.id);
        } else {
          setPaidBy(members[0].id);
        }
      }

      // Handle prefilled participants from voice
      if (prefillParticipants) {
        const parsedList = prefillParticipants
          .split(',')
          .map(p => p.trim())
          .filter(pId => members.some(m => m.id === pId));
        if (parsedList.length > 0) {
          setSelectedParticipants(parsedList);
          return;
        }
      }

      // Handle prefilled payment mode
      if (prefillPaymentMode && ['upi', 'cash', 'other'].includes(prefillPaymentMode.toLowerCase())) {
        setPaymentMode(prefillPaymentMode.toLowerCase() as PaymentMode);
      }

      if (
        selectedParticipants.length === 0 ||
        !selectedParticipants.every(pId => members.some(m => m.id === pId))
      ) {
        setSelectedParticipants(members.map(m => m.id));
      }
    }
  }, [members, id, existingExpense, user?.id, currentUserPhone, prefillPaidBy, prefillParticipants, prefillPaymentMode]);

  const toggleParticipant = (memberId: string) => {
    if (selectedParticipants.includes(memberId)) {
      if (selectedParticipants.length === 1) {
        setErrorMsg('At least one participant must be included in the split');
        return;
      }
      setSelectedParticipants(selectedParticipants.filter(pId => pId !== memberId));
    } else {
      setSelectedParticipants([...selectedParticipants, memberId]);
    }
  };

  // Helper calculation for custom splits
  const parsedTotal = parseFloat(amountRupees) || 0;
  const totalAllocatedCustom = selectedParticipants.reduce((sum, memberId) => {
    const amt = parseFloat(customAmounts[memberId] || '0');
    return sum + (isNaN(amt) ? 0 : amt);
  }, 0);
  const remainingCustom = Math.round((parsedTotal - totalAllocatedCustom) * 100) / 100;
  const isCustomBalanced = Math.abs(remainingCustom) <= 0.05;

  const handleAutoDistributeRemaining = () => {
    if (selectedParticipants.length === 0 || parsedTotal <= 0) return;
    const count = selectedParticipants.length;
    const baseShare = Math.floor((parsedTotal / count) * 100) / 100;
    const remainder = Math.round((parsedTotal - baseShare * count) * 100) / 100;

    const newAmounts: Record<string, string> = {};
    selectedParticipants.forEach((mId, idx) => {
      const share = idx === 0 ? baseShare + remainder : baseShare;
      newAmounts[mId] = share.toFixed(2);
    });
    setCustomAmounts(newAmounts);
  };

  const handleCustomAmountChange = (memberId: string, val: string) => {
    // Only allow numbers and decimal point
    const cleaned = val.replace(/[^0-9.]/g, '');
    setCustomAmounts(prev => ({
      ...prev,
      [memberId]: cleaned,
    }));
  };

  const handleSaveExpense = async () => {
    const floatAmount = parseFloat(amountRupees);
    if (isNaN(floatAmount) || floatAmount <= 0) {
      setErrorMsg('Please enter a valid amount');
      return;
    }
    if (!description.trim()) {
      setErrorMsg('Please enter a description');
      return;
    }
    let targetPaidBy = paidBy;
    let targetParticipants = selectedParticipants;

    // Auto-resolve paidBy if empty
    if (!targetPaidBy && members.length > 0) {
      const myMember = findMyMember(members, user?.id, currentUserPhone) || members[0];
      targetPaidBy = myMember?.id || '';
    }

    // Auto-resolve selectedParticipants if empty
    if (targetParticipants.length === 0 && members.length > 0) {
      targetParticipants = members.map(m => m.id);
    }

    if (!targetPaidBy) {
      setErrorMsg('Please select who paid for this expense');
      return;
    }
    if (targetParticipants.length === 0) {
      setErrorMsg('Please select at least one participant');
      return;
    }

    const activeUserId = user?.id || 'local_user';

    const amountPaise = Math.round(floatAmount * 100);

    // Validate custom split if selected
    let computedCustomSplits: Array<{ memberId: string; shareAmount: number }> | undefined = undefined;
    if (splitType === 'custom') {
      if (!isCustomBalanced) {
        setErrorMsg(
          `The custom split total (${currencyInfo.symbol}${totalAllocatedCustom.toFixed(2)}) must equal total expense (${currencyInfo.symbol}${floatAmount.toFixed(2)}). Difference: ${currencyInfo.symbol}${Math.abs(remainingCustom).toFixed(2)}`
        );
        return;
      }
      computedCustomSplits = targetParticipants.map(memberId => ({
        memberId,
        shareAmount: Math.round((parseFloat(customAmounts[memberId] || '0') || 0) * 100),
      }));
    }

    Keyboard.dismiss();
    setSaving(true);
    setErrorMsg(null);

    let success = false;
    const finalTripId = targetTripId || (id as string);
    if (expenseId) {
      if (targetTripId && targetTripId !== id) {
        success = await moveExpenseToTrip({
          fromTripId: id as string,
          toTripId: targetTripId,
          expenseId,
          userId: activeUserId,
        });
      }
      const updateOk = await updateExpense({
        tripId: finalTripId,
        expenseId,
        amountPaise,
        description: description.trim(),
        category,
        paidByMemberId: targetPaidBy,
        paymentMode,
        splitType,
        participantMemberIds: targetParticipants,
        customSplits: computedCustomSplits,
        location: useLocation ? locationName : null,
        latitude: useLocation ? coords?.latitude : null,
        longitude: useLocation ? coords?.longitude : null,
        attachmentUrl: attachmentUri,
        attachmentName: attachmentName,
        attachmentType: attachmentType,
        userId: activeUserId,
        editorName:
          profile?.full_name || profile?.name || user?.email?.split('@')[0] || 'You',
      });
      success = (targetTripId && targetTripId !== id) ? (success || updateOk) : updateOk;
    } else {
      success = await addExpense({
        tripId: finalTripId,
        paidByMemberId: targetPaidBy,
        amountPaise,
        description: description.trim(),
        category,
        paymentMode,
        splitType,
        participantMemberIds: targetParticipants,
        customSplits: computedCustomSplits,
        location: useLocation ? locationName : null,
        latitude: useLocation ? coords?.latitude : null,
        longitude: useLocation ? coords?.longitude : null,
        attachmentUrl: attachmentUri,
        attachmentName: attachmentName,
        attachmentType: attachmentType,
        upiTxnId: upiTxnId || undefined,
        userId: activeUserId,
      });
    }

    setSaving(false);
    if (success) {
      // Automatically dispatch WhatsApp notification in background without leaving the app
      const trip = currentTrip || trips.find(t => t.id === finalTripId);
      const payerMem = members.find(m => m.id === targetPaidBy);
      const payerName = payerMem?.display_name || 'You';
      const tripTitle = trip?.name || 'Split Your Trip';

      const recipientPhones: string[] = [];
      const recipientNames: string[] = [];
      members.forEach(m => {
        if (m.id !== targetPaidBy) {
          if (m.phone_number) recipientPhones.push(m.phone_number);
          recipientNames.push(m.display_name);
        }
      });

      sendAutomatedWhatsAppExpenseAlert({
        tripId: finalTripId,
        tripName: tripTitle,
        expenseDescription: description.trim(),
        amountPaise,
        currency: trip?.currency || 'INR',
        payerName,
        category,
        recipientPhones,
        recipientNames,
      }).catch(() => {});

      setTimeout(() => {
        const trip = currentTrip || trips.find(t => t.id === finalTripId);
        const isSingleSplit =
          trip?.trip_type === 'friend_split' ||
          trip?.name?.toLowerCase().startsWith('split with ');

        if (isSingleSplit) {
          const myMem = findMyMember(members, user?.id, currentUserPhone);
          const otherMember = myMem
            ? members.find(m => m.id !== myMem.id)
            : members.find(m => user?.id && m.profile_id !== user.id && m.user_id !== user.id) ||
              members.find(m => m.role !== 'admin');

          const friendDisplayName =
            (otherMember?.display_name && otherMember.display_name.trim().toLowerCase() !== 'you' ? otherMember.display_name : null) ||
            (trip?.name ? trip.name.replace(/^split with\s+/i, '').trim() : null) ||
            prefillReceiver ||
            'Friend';

          router.replace({
            pathname: '/chat/[id]',
            params: {
              id: finalTripId,
              friendName: friendDisplayName,
              friendPhone: otherMember?.phone_number || '',
              friendId: otherMember?.id || trip?.friend_id,
            },
          });
        } else {
          // Group trip chat / details
          router.replace(`/trip/${finalTripId}`);
        }
      }, 80);
    } else {
      setErrorMsg('Failed to save expense. Please try again.');
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <ScrollView
        style={[styles.container, { backgroundColor: colors.background }]}
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 24) + 120 }]}
        automaticallyAdjustKeyboardInsets={true}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
      <Stack.Screen
        options={{
          title: expenseId ? 'Edit Expense' : 'Add Expense',
          headerBackButtonDisplayMode: 'minimal',
          headerBackTitle: 'Back',
          headerLeft: () => (
            <TouchableOpacity
              onPress={handleBackAction}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              style={{ paddingRight: 8, paddingVertical: 4, flexDirection: 'row', alignItems: 'center' }}
            >
              <Ionicons
                name={Platform.OS === 'ios' ? 'chevron-back' : 'arrow-back'}
                size={24}
                color={colors.text}
              />
              <Text style={{ fontSize: 14, color: colors.primary, fontWeight: '600', marginLeft: 2 }}>
                {fromShare === 'true' ? 'Select Entity' : 'Back'}
              </Text>
            </TouchableOpacity>
          ),
        }}
      />

      {errorMsg && (
        <View style={[styles.errorBanner, { backgroundColor: colors.dangerBg }]}>
          <Text style={[styles.errorText, { color: colors.danger }]}>{errorMsg}</Text>
        </View>
      )}

      {/* Option to change target entity / person */}
      <View
        style={[
          styles.fromShareBannerCard,
          {
            backgroundColor: isDark ? 'rgba(99, 102, 241, 0.12)' : '#EEF2FF',
            borderColor: isDark ? 'rgba(129, 140, 248, 0.35)' : '#C7D2FE',
          },
        ]}
      >
        <View style={{ flex: 1, marginRight: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
            <Ionicons name="people-outline" size={15} color={colors.primary} />
            <Text style={[styles.fromShareBannerLabel, { color: colors.textSecondary }]}>
              Splitting with
            </Text>
          </View>
          <Text
            style={[styles.fromShareBannerTarget, { color: colors.text }]}
            numberOfLines={1}
          >
            {currentTrip?.name ? currentTrip.name.replace(/^split with\s+/i, '') : (prefillReceiver || 'Selected Entity')}
          </Text>
        </View>
        <TouchableOpacity
          onPress={() => setShowChangeEntityModal(true)}
          style={[styles.fromShareChangeBtn, { backgroundColor: colors.primary }]}
          activeOpacity={0.8}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Ionicons name="swap-horizontal" size={14} color="#FFF" style={{ marginRight: 4 }} />
          <Text style={styles.fromShareChangeBtnText}>Change Person / Trip</Text>
        </TouchableOpacity>
      </View>

      {/* Voice Auto-filled Review Banner */}
      {Boolean(voicePrompt) && (
        <View
          style={[
            styles.voiceBannerCard,
            {
              backgroundColor: colors.primaryLight,
              borderColor: isDark ? 'rgba(129, 140, 248, 0.3)' : 'rgba(99, 102, 241, 0.2)',
            },
          ]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
            <Ionicons name="mic" size={16} color={colors.primary} />
            <Text style={[styles.voiceBannerTitle, { color: colors.primary }]}>
              Voice Logged — Review Details
            </Text>
          </View>
          <Text style={[styles.voiceBannerPrompt, { color: colors.textSecondary }]} numberOfLines={2}>
            "{voicePrompt}"
          </Text>
        </View>
      )}

      {/* Auto-detected Receipt Banner if Scanned or Attached */}
      {Boolean(attachmentUri) && (
        <View
          style={[
            styles.ocrBannerCard,
            {
              backgroundColor: colors.primaryLight,
              borderColor: isDark ? 'rgba(129, 140, 248, 0.3)' : 'rgba(99, 102, 241, 0.2)',
            },
          ]}
        >
          <View style={styles.ocrBannerLeft}>
            <Image
              source={{ uri: attachmentUri || undefined }}
              style={styles.ocrThumb}
              resizeMode="cover"
            />
            <View style={{ flex: 1, marginLeft: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name="sparkles" size={14} color={colors.primary} />
                <Text style={[styles.ocrBadgeTitle, { color: colors.primary }]}>
                  Payment Screenshot Linked
                </Text>
              </View>
              {prefillReceiver ? (
                <Text style={[styles.ocrReceiverText, { color: colors.text }]} numberOfLines={1}>
                  Paid to {prefillReceiver}
                </Text>
              ) : null}
              {upiTxnId ? (
                <Text style={[styles.ocrUpiText, { color: colors.textSecondary }]} numberOfLines={1}>
                  UPI Ref: {upiTxnId}
                </Text>
              ) : (
                <Text style={[styles.ocrUpiText, { color: colors.textSecondary }]} numberOfLines={1}>
                  Attached to this expense
                </Text>
              )}
            </View>
          </View>
        </View>
      )}

      {/* Quick Button to Scan a Bill or Payment Screenshot directly */}
      {!expenseId && (
        <TouchableOpacity
          style={[
            styles.quickOcrBtn,
            {
              backgroundColor: isDark ? 'rgba(234, 179, 8, 0.12)' : '#FEFCE8',
              borderColor: isDark ? 'rgba(234, 179, 8, 0.4)' : '#FEF08A',
            },
          ]}
          onPress={() => setShowBillScanner(true)}
          activeOpacity={0.8}
        >
          <Ionicons name="scan" size={18} color="#D97706" />
          <Text style={styles.quickOcrBtnText}>
            Auto-scan Bill or Payment with Camera
          </Text>
        </TouchableOpacity>
      )}

      {/* Amount Input */}
      <View
        style={[
          styles.amountCard,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
          },
        ]}
      >
        <Text style={[styles.currencySymbol, { color: colors.primary }]}>{currencyInfo.symbol}</Text>
        <TextInput
          style={[styles.amountInput, { color: colors.text }]}
          placeholder="0.00"
          placeholderTextColor={colors.textMuted}
          keyboardType="numeric"
          value={amountRupees}
          onChangeText={val => {
            setAmountRupees(val);
            if (splitType === 'custom' && selectedParticipants.length > 0) {
              const num = parseFloat(val) || 0;
              const per = (num / selectedParticipants.length).toFixed(2);
              const autoMap: Record<string, string> = {};
              selectedParticipants.forEach(pId => {
                autoMap[pId] = per;
              });
              setCustomAmounts(autoMap);
            }
          }}
        />
      </View>

      {/* Smart Rupee OCR Correction Chip */}
      {effectiveAltAmount ? (
        <TouchableOpacity
          style={[
            styles.rupeeOcrChip,
            {
              backgroundColor: isDark ? 'rgba(245, 158, 11, 0.15)' : '#FEF3C7',
              borderColor: isDark ? 'rgba(245, 158, 11, 0.35)' : '#FDE68A',
            },
          ]}
          onPress={handleToggleRupeeOcrAmount}
          activeOpacity={0.75}
        >
          <Ionicons name="sparkles" size={14} color="#D97706" />
          <View style={{ flex: 1 }}>
            <Text style={[styles.rupeeOcrChipTitle, { color: isDark ? '#FCD34D' : '#92400E' }]}>
              {rupeeOcrMisread
                ? `✨ AI Auto-corrected to ₹${amountRupees}`
                : `Did ₹ symbol scan as 7?`}
            </Text>
            <Text style={[styles.rupeeOcrChipSubtitle, { color: isDark ? '#FDE68A' : '#B45309' }]}>
              {rupeeOcrMisread
                ? `Rupee symbol (₹) detected from "${effectiveAltAmount}" • Tap to revert to ₹${effectiveAltAmount}`
                : `Tap to switch to ₹${effectiveAltAmount}`}
            </Text>
          </View>
          <Ionicons name="swap-horizontal" size={16} color="#D97706" />
        </TouchableOpacity>
      ) : null}

      {/* Description */}
      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Description</Text>
        <TextInput
          style={[
            styles.textInput,
            {
              backgroundColor: colors.inputBackground,
              borderColor: colors.border,
              color: colors.text,
            },
          ]}
          placeholder="e.g. Dinner, Drinks, Fuel, Hotel"
          placeholderTextColor={colors.textMuted}
          value={description}
          onChangeText={setDescription}
        />
      </View>

      {/* Category Chips */}
      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Category</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll}>
          {CATEGORIES.map(cat => (
            <TouchableOpacity
              key={cat}
              style={[
                styles.chip,
                {
                  backgroundColor: category === cat ? colors.primaryLight : colors.card,
                  borderColor: category === cat ? colors.primary : colors.border,
                },
              ]}
              onPress={() => setCategory(cat)}
            >
              <Text
                style={[
                  styles.chipText,
                  { color: category === cat ? colors.primary : colors.textSecondary },
                  category === cat && styles.chipTextActive,
                ]}
              >
                {cat}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      {/* Payment Mode */}
      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Payment Mode</Text>
        <View
          style={[
            styles.modeToggle,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          {(['upi', 'cash', 'other'] as PaymentMode[]).map(mode => (
            <TouchableOpacity
              key={mode}
              style={[
                styles.modeBtn,
                paymentMode === mode && [styles.modeBtnActive, { backgroundColor: colors.primary }],
              ]}
              onPress={() => setPaymentMode(mode)}
            >
              <Text
                style={[
                  styles.modeBtnText,
                  { color: paymentMode === mode ? (colors.textOnSilver || '#B5504F') : colors.textSecondary },
                  paymentMode === mode && styles.modeBtnTextActive,
                ]}
              >
                {mode.toUpperCase()}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {/* Payer Selection */}
      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Who Paid?</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsScroll}>
          {members.map(m => {
            const isSelected = paidBy === m.id || Boolean(m.profile_id && paidBy === m.profile_id);
            return (
              <TouchableOpacity
                key={m.id}
                style={[
                  styles.payerChip,
                  {
                    backgroundColor: isSelected ? colors.primary : colors.card,
                    borderColor: isSelected ? colors.primary : colors.border,
                  },
                ]}
                onPress={() => setPaidBy(m.id)}
              >
                <Text
                  style={[
                    styles.payerText,
                    { color: isSelected ? (colors.textOnSilver || '#B5504F') : colors.text },
                    isSelected && styles.payerTextActive,
                  ]}
                >
                  {getMemberDisplayName(m)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Location Option Card (Default Off - asks permission when turned on) */}
      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Location</Text>
        <View
          style={[
            styles.locationCard,
            {
              backgroundColor: colors.card,
              borderColor: useLocation ? colors.primary : colors.border,
            },
          ]}
        >
          <View style={styles.locationTopRow}>
            <View style={[styles.locationIconBox, { backgroundColor: colors.primaryLight }]}>
              <Ionicons name="location" size={20} color={colors.primary} />
            </View>
            <View style={{ flex: 1, marginRight: 10 }}>
              <Text style={[styles.locationTitle, { color: colors.text }]}>Use this location</Text>
              <Text style={[styles.locationSubtitle, { color: colors.textSecondary }]}>
                {fetchingLocation
                  ? 'Detecting current location...'
                  : useLocation && locationName
                  ? locationName
                  : 'Tag this expense with your current location'}
              </Text>
            </View>
            {fetchingLocation ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Switch
                value={useLocation}
                onValueChange={async (val: boolean) => {
                  if (!val) {
                    setUseLocation(false);
                    setLocationName(null);
                    setCoords(null);
                    return;
                  }

                  setFetchingLocation(true);
                  try {
                    const { status } = await Location.requestForegroundPermissionsAsync();
                    if (status !== 'granted') {
                      Alert.alert(
                        'Location Permission Required',
                        'Please allow location access to tag where this expense occurred.'
                      );
                      setUseLocation(false);
                      setFetchingLocation(false);
                      return;
                    }

                    setUseLocation(true);
                    const loc = await Location.getCurrentPositionAsync({
                      accuracy: Location.Accuracy.Balanced,
                    });

                    const lat = loc.coords.latitude;
                    const lng = loc.coords.longitude;
                    setCoords({ latitude: lat, longitude: lng });

                    try {
                      const reverse = await Location.reverseGeocodeAsync({
                        latitude: lat,
                        longitude: lng,
                      });
                      if (reverse && reverse.length > 0) {
                        const item = reverse[0];
                        const parts = [
                          item.name || item.street,
                          item.district || item.subregion || item.city,
                          item.region || item.country,
                        ].filter(Boolean);
                        setLocationName(
                          parts.length > 0
                            ? parts.join(', ')
                            : `${lat.toFixed(4)}, ${lng.toFixed(4)}`
                        );
                      } else {
                        setLocationName(`${lat.toFixed(4)}, ${lng.toFixed(4)}`);
                      }
                    } catch {
                      setLocationName(`${lat.toFixed(4)}, ${lng.toFixed(4)}`);
                    }
                  } catch (err: any) {
                    Alert.alert('Location Error', err?.message || 'Could not fetch current location.');
                    setUseLocation(false);
                  } finally {
                    setFetchingLocation(false);
                  }
                }}
                trackColor={{ false: isDark ? '#334155' : '#CBD5E1', true: colors.primary }}
                thumbColor={Platform.OS === 'android' ? '#FFFFFF' : undefined}
              />
            )}
          </View>

          {useLocation && locationName && (
            <View
              style={[
                styles.locationChip,
                { backgroundColor: colors.inputBackground, borderColor: colors.borderLight },
              ]}
            >
              <Ionicons name="navigate-circle" size={15} color={colors.primary} />
              <Text style={[styles.locationChipText, { color: colors.text }]} numberOfLines={1}>
                {locationName}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Attach Ticket, Receipt or Document */}
      <View style={styles.fieldGroup}>
        <View style={styles.labelWithHint}>
          <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
            Attach Bill, Ticket or Document
          </Text>
          <Text style={[styles.hintText, { color: colors.textMuted }]}>Optional</Text>
        </View>

        {attachmentUri ? (
          <View
            style={[
              styles.attachmentPreviewCard,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            {attachmentType === 'image' || !attachmentType || !attachmentType.match(/pdf|doc/i) ? (
              <Image source={{ uri: attachmentUri }} style={styles.attachmentThumbImage} resizeMode="cover" />
            ) : (
              <View style={[styles.attachmentDocIcon, { backgroundColor: colors.dangerBg }]}>
                <Ionicons
                  name={attachmentType === 'pdf' ? 'document-text' : 'document-attach'}
                  size={24}
                  color={colors.danger}
                />
              </View>
            )}

            <View style={styles.attachmentInfoCol}>
              <Text style={[styles.attachmentNameText, { color: colors.text }]} numberOfLines={1}>
                {attachmentName || 'Attached Document'}
              </Text>
              <Text style={[styles.attachmentSubText, { color: colors.textMuted }]}>
                {attachmentType === 'image'
                  ? 'Photo / Receipt'
                  : attachmentType === 'pdf'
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
      </View>

      {/* Split Mode Selector (Equal vs Custom Split) */}
      <View style={styles.fieldGroup}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Split Method</Text>
        <View
          style={[
            styles.modeToggle,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          <TouchableOpacity
            style={[
              styles.modeBtn,
              splitType === 'equal' && [styles.modeBtnActive, { backgroundColor: colors.primary }],
            ]}
            onPress={() => setSplitType('equal')}
          >
            <Ionicons
              name="git-compare-outline"
              size={15}
              color={splitType === 'equal' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary}
              style={{ marginRight: 6 }}
            />
            <Text
              style={[
                styles.modeBtnText,
                { color: splitType === 'equal' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary },
                splitType === 'equal' && styles.modeBtnTextActive,
              ]}
            >
              Split Equally
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.modeBtn,
              splitType === 'custom' && [styles.modeBtnActive, { backgroundColor: colors.primary }],
            ]}
            onPress={() => {
              setSplitType('custom');
              if (parsedTotal > 0 && selectedParticipants.length > 0) {
                const perPerson = (parsedTotal / selectedParticipants.length).toFixed(2);
                const newAmounts: Record<string, string> = {};
                selectedParticipants.forEach(pId => {
                  newAmounts[pId] = customAmounts[pId] || perPerson;
                });
                setCustomAmounts(newAmounts);
              }
            }}
          >
            <Ionicons
              name="calculator-outline"
              size={15}
              color={splitType === 'custom' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary}
              style={{ marginRight: 6 }}
            />
            <Text
              style={[
                styles.modeBtnText,
                { color: splitType === 'custom' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary },
                splitType === 'custom' && styles.modeBtnTextActive,
              ]}
            >
              Custom Amounts
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Split Among Selection */}
      <View style={styles.fieldGroup}>
        <View style={styles.splitHeader}>
          <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
            Split Among ({selectedParticipants.length} people)
          </Text>
          <TouchableOpacity
            onPress={() => {
              if (selectedParticipants.length === members.length) {
                setSelectedParticipants([members[0]?.id || '']);
              } else {
                setSelectedParticipants(members.map(m => m.id));
              }
            }}
          >
            <Text style={[styles.selectAllText, { color: colors.primary }]}>
              {selectedParticipants.length === members.length ? 'Clear' : 'Select All'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Custom Split Helper & Live Allocation Status */}
        {splitType === 'custom' && (
          <View
            style={[
              styles.customSummaryBox,
              {
                backgroundColor: isCustomBalanced
                  ? colors.successBg
                  : isDark
                  ? 'rgba(239, 68, 68, 0.12)'
                  : '#FFF1F2',
                borderColor: isCustomBalanced ? colors.success : colors.danger,
              },
            ]}
          >
            <View style={styles.customSummaryRow}>
              <Ionicons
                name={isCustomBalanced ? 'checkmark-circle' : 'alert-circle'}
                size={18}
                color={isCustomBalanced ? colors.success : colors.danger}
              />
              <Text
                style={[
                  styles.customSummaryText,
                  { color: isCustomBalanced ? colors.success : colors.danger },
                ]}
              >
                {isCustomBalanced
                  ? `✓ All ${currencyInfo.symbol}${parsedTotal.toFixed(2)} allocated accurately`
                  : remainingCustom > 0
                  ? `${currencyInfo.symbol}${remainingCustom.toFixed(2)} remaining to allocate`
                  : `${currencyInfo.symbol}${Math.abs(remainingCustom).toFixed(2)} over total expense`}
              </Text>
            </View>

            {!isCustomBalanced && parsedTotal > 0 && (
              <TouchableOpacity
                style={[styles.autoDistributeBtn, { backgroundColor: colors.primary }]}
                onPress={handleAutoDistributeRemaining}
              >
                <Text style={[styles.autoDistributeText, { color: colors.textOnSilver || '#B5504F' }]}>Distribute Remaining Evenly</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        <View
          style={[
            styles.participantsList,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          {members.map(m => {
            const isSelected = selectedParticipants.includes(m.id);
            const equalShare =
              isSelected && selectedParticipants.length > 0 && parsedTotal > 0
                ? (parsedTotal / selectedParticipants.length).toFixed(2)
                : '0.00';

            return (
              <View
                key={m.id}
                style={[
                  styles.participantRow,
                  { borderBottomColor: colors.borderLight },
                  isSelected && {
                    backgroundColor: colors.primaryLight,
                  },
                ]}
              >
                <TouchableOpacity
                  style={styles.participantSelectArea}
                  onPress={() => toggleParticipant(m.id)}
                >
                  <Ionicons
                    name={isSelected ? 'checkbox' : 'square-outline'}
                    size={20}
                    color={isSelected ? colors.primary : colors.textMuted}
                  />
                  <Text style={[styles.participantName, { color: colors.text }]}>
                    {getMemberDisplayName(m)}
                  </Text>
                  {m.is_guest && (
                    <Text
                      style={[
                        styles.guestTag,
                        {
                          backgroundColor: colors.borderLight,
                          color: colors.textMuted,
                        },
                      ]}
                    >
                      Guest
                    </Text>
                  )}
                </TouchableOpacity>

                {/* Display either Equal Share or Custom Amount Input */}
                {isSelected && (
                  <View style={styles.shareContainer}>
                    {splitType === 'equal' ? (
                      <Text style={[styles.equalShareText, { color: colors.textSecondary }]}>
                        {currencyInfo.symbol}{equalShare}
                      </Text>
                    ) : (
                      <View
                        style={[
                          styles.customInputContainer,
                          {
                            backgroundColor: colors.inputBackground,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <Text style={[styles.customCurrencyPrefix, { color: colors.primary }]}>
                          {currencyInfo.symbol}
                        </Text>
                        <TextInput
                          style={[styles.customShareInput, { color: colors.text }]}
                          placeholder="0.00"
                          placeholderTextColor={colors.textMuted}
                          keyboardType="decimal-pad"
                          value={customAmounts[m.id] ?? ''}
                          onChangeText={val => handleCustomAmountChange(m.id, val)}
                        />
                      </View>
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </View>
      </View>

      {/* Budget Warning Banner */}
      {budgetWarning && (
        <View style={[styles.budgetWarningBox, { backgroundColor: isDark ? 'rgba(239, 68, 68, 0.15)' : '#FEF2F2', borderColor: '#EF4444' }]}>
          <Ionicons name="warning" size={18} color="#EF4444" />
          <Text style={[styles.budgetWarningText, { color: isDark ? '#FCA5A5' : '#DC2626' }]}>
            This expense will push per-person spending to {formatCurrencyAmount(budgetWarning.perPersonSpent, budgetWarning.currency)}, exceeding the budget of {formatCurrencyAmount(budgetWarning.budgetPerPerson, budgetWarning.currency)}/person.
          </Text>
        </View>
      )}

      {/* Save Button */}
      <TouchableOpacity
        style={[
          styles.saveBtn,
          { backgroundColor: colors.primary },
          saving && styles.btnDisabled,
        ]}
        onPress={handleSaveExpense}
        disabled={saving}
      >
        {saving ? (
          <ActivityIndicator color={colors.textOnSilver || '#B5504F'} />
        ) : (
          <Text style={[styles.saveBtnText, { color: colors.textOnSilver || '#B5504F' }]}>
            {expenseId ? 'Update Expense' : 'Save Expense'}
          </Text>
        )}
      </TouchableOpacity>
    </ScrollView>
    <BillScannerModal
      visible={showBillScanner}
      onClose={() => setShowBillScanner(false)}
      onScanComplete={handleScanComplete}
    />
    <ChangeEntityModal
      visible={showChangeEntityModal}
      onClose={() => setShowChangeEntityModal(false)}
      onSelectEntity={handleSelectNewEntity}
      title="Change Person or Trip"
      subtitle="Select who you want to split this expense with"
      currentEntityId={targetTripId}
    />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  content: {
    padding: theme.spacing.md,
  },
  errorBanner: {
    backgroundColor: theme.colors.dangerBg,
    borderRadius: theme.borderRadius.sm,
    padding: theme.spacing.sm,
    marginBottom: theme.spacing.md,
  },
  errorText: {
    color: theme.colors.danger,
    fontSize: 13,
    fontWeight: '600',
  },
  amountCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing.lg,
    marginBottom: theme.spacing.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  currencySymbol: {
    fontSize: 32,
    fontWeight: '700',
    color: theme.colors.primary,
    marginRight: 6,
  },
  amountInput: {
    fontSize: 36,
    fontWeight: '800',
    color: theme.colors.text,
    minWidth: 120,
  },
  rupeeOcrChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    marginTop: -6,
    marginBottom: theme.spacing.md,
  },
  rupeeOcrChipTitle: {
    fontSize: scaleFont(12),
    fontWeight: '700',
  },
  rupeeOcrChipSubtitle: {
    fontSize: scaleFont(11),
    fontWeight: '500',
    marginTop: 2,
  },
  fieldGroup: {
    marginBottom: theme.spacing.md,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.textSecondary,
    marginBottom: 6,
  },
  textInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  chipsScroll: {
    flexDirection: 'row',
  },
  chip: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: theme.borderRadius.full,
    marginRight: 8,
  },
  chipActive: {
    backgroundColor: theme.colors.primaryLight,
    borderColor: theme.colors.primary,
  },
  chipText: {
    fontSize: 13,
    color: theme.colors.textSecondary,
    fontWeight: '600',
  },
  chipTextActive: {
    color: theme.colors.primary,
    fontWeight: '700',
  },
  modeToggle: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: 4,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: theme.borderRadius.sm,
  },
  modeBtnActive: {
    backgroundColor: theme.colors.primary,
  },
  modeBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.colors.textSecondary,
  },
  modeBtnTextActive: {
    color: '#B5504F',
  },
  payerChip: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: theme.borderRadius.full,
    marginRight: 8,
  },
  payerChipActive: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  payerText: {
    fontSize: 13,
    color: theme.colors.text,
    fontWeight: '600',
  },
  payerTextActive: {
    color: '#B5504F',
    fontWeight: '700',
  },
  splitHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  selectAllText: {
    fontSize: 12,
    color: theme.colors.primary,
    fontWeight: '700',
  },
  customSummaryBox: {
    padding: 10,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    marginBottom: 8,
  },
  customSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  customSummaryText: {
    fontSize: 12,
    fontWeight: '700',
    flex: 1,
  },
  autoDistributeBtn: {
    marginTop: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 6,
    alignSelf: 'flex-start',
  },
  autoDistributeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  participantsList: {
    backgroundColor: '#FFFFFF',
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: 'hidden',
  },
  participantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.borderLight,
  },
  participantSelectArea: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 10,
  },
  participantName: {
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.text,
  },
  guestTag: {
    fontSize: 11,
    color: theme.colors.textMuted,
    backgroundColor: theme.colors.borderLight,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  shareContainer: {
    marginLeft: 8,
    alignItems: 'flex-end',
  },
  equalShareText: {
    fontSize: 14,
    fontWeight: '600',
  },
  customInputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    height: 36,
    width: 110,
  },
  customCurrencyPrefix: {
    fontSize: 13,
    fontWeight: '700',
    marginRight: 4,
  },
  customShareInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    paddingVertical: 0,
  },
  saveBtn: {
    backgroundColor: theme.colors.primary,
    borderRadius: theme.borderRadius.md,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: theme.spacing.md,
    marginBottom: theme.spacing.xl,
  },
  saveSplitsDirectBtn: {
    marginTop: 10,
    borderRadius: theme.borderRadius.md,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveSplitsBtnContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  saveSplitsDirectBtnText: {
    fontWeight: '800',
    fontSize: 14,
  },
  btnDisabled: {
    opacity: 0.6,
  },
  saveBtnText: {
    color: '#B5504F',
    fontWeight: '700',
    fontSize: 16,
  },
  locationCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
  },
  locationTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  locationIconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  locationTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  locationSubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  locationChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  locationChipText: {
    fontSize: 12,
    fontWeight: '500',
    flex: 1,
  },
  labelWithHint: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  hintText: {
    fontSize: 12,
    fontWeight: '500',
  },
  attachmentBtnRow: {
    flexDirection: 'row',
    gap: 12,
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
  ocrBannerCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    marginBottom: 16,
  },
  voiceBannerCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    marginBottom: 16,
  },
  voiceBannerTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  voiceBannerPrompt: {
    fontSize: 13,
    fontStyle: 'italic',
    marginTop: 2,
    marginBottom: 4,
  },
  voiceBannerHint: {
    fontSize: 11,
  },
  ocrBannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  ocrThumb: {
    width: 44,
    height: 56,
    borderRadius: 6,
    backgroundColor: '#E2E8F0',
  },
  ocrBadgeTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  ocrReceiverText: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 2,
  },
  ocrUpiText: {
    fontSize: 11,
    marginTop: 2,
  },
  quickOcrBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 16,
  },
  quickOcrBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#D97706',
  },
  fromShareBannerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    marginBottom: 16,
  },
  fromShareBannerLabel: {
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  fromShareBannerTarget: {
    fontSize: 15,
    fontWeight: '700',
    marginTop: 2,
  },
  fromShareChangeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  fromShareChangeBtnText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
  },
  budgetWarningBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 16,
    marginBottom: 4,
  },
  budgetWarningText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
});
