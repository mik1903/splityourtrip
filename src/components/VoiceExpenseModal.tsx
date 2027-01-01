import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  Animated,
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Linking,
  Share,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DraggableBottomSheet } from './DraggableBottomSheet';
import { useTheme } from '../theme/useThemeStore';
import { useTripStore, findMyMember, generateUUID } from '../features/trips/useTripStore';
import { moveIncompleteMessage } from '../services/expenseMove';
import { useAuthStore } from '../features/auth/useAuthStore';
import { useContactsStore, normalizePhone } from '../features/contacts/useContactsStore';
import { useNotificationStore } from '../features/notifications/useNotificationStore';
import { checkUpiCurrency, useUpiPaymentStore } from '../features/settlements/useUpiPaymentStore';
import { TripMember, PaymentMode } from '../types/database';
import { AppStorage } from '../lib/storage';
import { requestCloudProcessingConsent } from '../lib/cloudProcessingConsent';
import * as FileSystem from 'expo-file-system/legacy';
import { scaleFont, moderateScale, useResponsive } from '../theme/responsive';
import { formatCurrencyAmount, getUserCurrencyPreference } from '../services/currency';
import {
  transcribeAudioWithDetails,
  runVoiceCopilot,
  isWhisperHallucination,
  VoiceLanguage,
  CopilotMessage,
  CopilotAction,
  CopilotRecentExpense,
  CopilotContactSummary,
  CopilotContactCandidate,
  CopilotMoveExpensePayload,
  CopilotBalanceItem,
  buildStructuredBalanceItems,
  SMART_VOICE_SUGGESTIONS,
} from '../services/voiceAiService';
import { matchesContactName } from '../services/voiceExpenseParser';
import { ChangeEntityModal, SelectedEntity } from './ChangeEntityModal';
import {
  speakAssistantReply,
  stopSpeaking,
  isTtsEnabled,
  isTtsSpeaking,
  setTtsEnabled,
} from '../services/voiceTtsService';

// Safely load expo-av if ExponentAV native module is compiled into this binary
import { requireOptionalNativeModule } from 'expo-modules-core';

let Audio: any = null;
if (requireOptionalNativeModule('ExponentAV')) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    Audio = require('expo-av')?.Audio;
  } catch {
    // Graceful fallback when ExponentAV native module is not compiled into current binary
  }
}

/**
 * Dedicated mono audio recording profile for speech-to-text.
 * Explicitly sets numberOfChannels: 1 to eliminate dual-mic phase cancellation
 * between primary talk mic (bottom) and ambient noise cancellation mic (top).
 */
const SPEECH_RECORDING_OPTIONS: any = {
  isMeteringEnabled: true,
  android: {
    extension: '.m4a',
    outputFormat: Audio?.AndroidOutputFormat?.MPEG_4 ?? 2,
    audioEncoder: Audio?.AndroidAudioEncoder?.AAC ?? 3,
    sampleRate: 44100,
    numberOfChannels: 1, // Mono: Eliminates dual-microphone phase cancellation
    bitRate: 128000,
  },
  ios: {
    extension: '.m4a',
    outputFormat: Audio?.IOSOutputFormat?.MPEG4AAC ?? 'mp4f',
    audioQuality: Audio?.IOSAudioQuality?.HIGH ?? 127,
    sampleRate: 44100,
    numberOfChannels: 1, // Mono: Clean primary vocal mic
    bitRate: 128000,
  },
  web: {
    mimeType: 'audio/webm',
    bitsPerSecond: 128000,
  },
};

export interface VoiceExpenseModalProps {
  visible: boolean;
  onClose: () => void;
  defaultTripId?: string;
}

export default function VoiceExpenseModal({
  visible,
  onClose,
  defaultTripId,
}: VoiceExpenseModalProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const { isSmall } = useResponsive();
  const { user, profile } = useAuthStore();
  const voiceConsentRef = useRef<string | null>(null);
  const voiceConsentPendingRef = useRef<Promise<boolean> | null>(null);
  const voiceModalVisibleRef = useRef(visible);
  voiceModalVisibleRef.current = visible;
  useEffect(() => () => { voiceModalVisibleRef.current = false; voiceConsentRef.current = null; voiceConsentPendingRef.current = null; }, []);
  const confirmVoiceProcessing = useCallback(async () => {
    const id = user?.id;
    if (!id || !voiceModalVisibleRef.current || useAuthStore.getState().user?.id !== id) return false;
    if (voiceConsentRef.current === id) return true;
    if (!voiceConsentPendingRef.current) {
      const pending = requestCloudProcessingConsent('copilot');
      voiceConsentPendingRef.current = pending;
      try {
        const accepted = await pending;
        if (accepted && voiceConsentPendingRef.current === pending && voiceModalVisibleRef.current && useAuthStore.getState().user?.id === id) voiceConsentRef.current = id;
      } finally {
        if (voiceConsentPendingRef.current === pending) voiceConsentPendingRef.current = null;
      }
    } else {
      await voiceConsentPendingRef.current;
    }
    return voiceConsentRef.current === id && voiceModalVisibleRef.current && useAuthStore.getState().user?.id === id;
  }, [user?.id]);
  const {
    trips,
    members: rawMembers,
    loadTripDetails,
    addExpense,
    updateExpense,
    deleteExpense,
    moveExpenseToTrip,
    balances,
    findOrCreateFriendSplitTrip,
  } = useTripStore();
  const { contacts, deviceContacts, initContacts, friendsSummary } = useContactsStore();

  const currentUserPhone =
    profile?.phone_number || (user as any)?.phone || (user as any)?.user_metadata?.phone_number;

  // Conversational Messages State
  const [messages, setMessages] = useState<CopilotMessage[]>([
    {
      id: 'welcome_1',
      role: 'assistant',
      content: "Hi! I'm your SplitYourTrip AI Copilot. Speak or type to add expenses, check balances, settle up, or navigate the app.",
      timestamp: new Date().toISOString(),
    },
  ]);

  // TTS audio speech readout state
  const [isTtsActive, setIsTtsActive] = useState<boolean>(isTtsEnabled());
  const [pendingAction, setPendingAction] = useState<CopilotAction | null>(null);

  // Change Entity / Person Modal State
  const [showChangeEntityModal, setShowChangeEntityModal] = useState(false);
  const [selectedExpenseToChange, setSelectedExpenseToChange] = useState<{
    fromTripId: string;
    expenseId: string;
    amountRupees?: string;
    description?: string;
  } | null>(null);

  // Inline Direct Edit state for confirmed Copilot expense cards
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editAmountText, setEditAmountText] = useState('');
  const [editDescText, setEditDescText] = useState('');

  // Automatic Listening & Status states
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);

  // References
  const recordingRef = useRef<any>(null);
  const hasSpokenRef = useRef(false);
  const speechFrameCountRef = useRef(0);
  const lastSpokenTimestampRef = useRef<number>(0);
  const ambientNoiseFloorRef = useRef<number>(-60);
  const lastTtsEndTimeRef = useRef<number>(0);
  const silenceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const webRecognitionRef = useRef<any>(null);
  const scrollViewRef = useRef<ScrollView | null>(null);
  const hasAutoStartedRef = useRef(false);

  // Smooth circular pulse ring animations
  const pulseRing1 = useRef(new Animated.Value(1)).current;
  const pulseRing2 = useRef(new Animated.Value(1)).current;
  const opacityRing1 = useRef(new Animated.Value(0.7)).current;
  const opacityRing2 = useRef(new Animated.Value(0.5)).current;

  // Speech Language selection: Auto (multilingual) / English / Hindi / Gujarati
  const [selectedLanguage, setSelectedLanguage] = useState<VoiceLanguage>('auto');

  useEffect(() => {
    AppStorage.getItem('@splityourtrip_voice_language')
      .then(saved => {
        if (saved && (saved === 'auto' || saved === 'en' || saved === 'hi' || saved === 'gu')) {
          setSelectedLanguage(saved as VoiceLanguage);
        }
      })
      .catch(() => {});
  }, []);

  const handleCycleLanguage = useCallback(() => {
    const cycle: VoiceLanguage[] = ['auto', 'en', 'hi', 'gu'];
    const nextIdx = (cycle.indexOf(selectedLanguage) + 1) % cycle.length;
    const nextLang = cycle[nextIdx];
    setSelectedLanguage(nextLang);
    AppStorage.setItem('@splityourtrip_voice_language', nextLang).catch(() => {});
  }, [selectedLanguage]);

  // Text input state
  const [textInput, setTextInput] = useState('');
  const [speechStatusMessage, setSpeechStatusMessage] = useState<string | null>(null);
  const [speechStatusType, setSpeechStatusType] = useState<'info' | 'warning' | 'error'>('info');
  const [tripMembersMap, setTripMembersMap] = useState<Record<string, TripMember[]>>({});
  const [selectedTripId, setSelectedTripId] = useState<string | null>(defaultTripId || null);
  const [isExecutingAction, setIsExecutingAction] = useState(false);
  const [recentExpenses, setRecentExpenses] = useState<CopilotRecentExpense[]>([]);

  // Deduplicated contacts summary for AI Copilot matching
  const contactsSummary = useMemo<CopilotContactSummary[]>(() => {
    const map = new Map<string, CopilotContactSummary>();
    contacts.forEach(c => {
      if (c.name && c.name.trim()) {
        const key = c.phoneNumber ? normalizePhone(c.phoneNumber) : c.id;
        map.set(key, { id: c.id, name: c.name.trim(), phoneNumber: c.phoneNumber });
      }
    });
    deviceContacts.forEach(dc => {
      if (dc.name && dc.name.trim()) {
        const key = dc.phoneNumber ? normalizePhone(dc.phoneNumber) : dc.id;
        if (!map.has(key)) {
          map.set(key, { id: dc.id, name: dc.name.trim(), phoneNumber: dc.phoneNumber });
        }
      }
    });
    return Array.from(map.values());
  }, [contacts, deviceContacts]);

  // Contextual names for Whisper domain conditioning (members across all trips, trips, top contacts)
  const contextNames = useMemo<string[]>(() => {
    const set = new Set<string>();
    Object.values(tripMembersMap).forEach(members => {
      members.forEach(m => {
        if (m.display_name) set.add(m.display_name.trim());
      });
    });
    rawMembers.forEach(m => {
      if (m.display_name) set.add(m.display_name.trim());
    });
    trips.forEach(t => {
      if (t.name) set.add(t.name.trim());
    });
    // Do not upload device address-book names for speech conditioning.
    return Array.from(set).slice(0, 30);
  }, [tripMembersMap, rawMembers, trips]);

  // Idempotency & Concurrency Guards to prevent duplicate/triplicate submissions
  const isStoppingListeningRef = useRef(false);
  const isTurnProcessingRef = useRef(false);
  const isSubmittingExpenseRef = useRef(false);
  const submittedExpenseKeysRef = useRef<Set<string>>(new Set());

  // Gather cached trip members and recent expenses once when modal opens
  const hasInitializedModalRef = useRef(false);

  useEffect(() => {
    if (!visible) {
      hasInitializedModalRef.current = false;
      return;
    }
    if (hasInitializedModalRef.current) return;
    hasInitializedModalRef.current = true;

    // Proactively initialize address book contacts so contact splits have full access
    initContacts().catch(() => {});

    // Collect expenses from store synchronously (instant, 0 lag)
    const storeState = useTripStore.getState();
    const storeTrips = storeState.trips || [];
    const storeExps = storeState.expenses || [];
    const storeMembers = storeState.members || [];

    const membersMap: Record<string, TripMember[]> = {};
    storeTrips.forEach(t => {
      const ms = storeMembers.filter(m => m.trip_id === t.id);
      if (ms.length > 0) {
        membersMap[t.id] = ms;
      }
    });
    setTripMembersMap(membersMap);

    const collectedExpenses: CopilotRecentExpense[] = [];
    const seenExpIds = new Set<string>();

    storeExps.forEach(e => {
      if (e.id && !seenExpIds.has(e.id)) {
        seenExpIds.add(e.id);
        const tr = storeTrips.find(t => t.id === e.trip_id);
        collectedExpenses.push({
          id: e.id,
          tripId: e.trip_id,
          tripName: tr ? tr.name : 'Trip',
          description: e.description || 'Expense',
          amountPaise: Number(e.amount) || 0,
          amountRupees: Math.round((Number(e.amount) || 0) / 100).toString(),
          category: e.category,
          date: e.date || (e as any).created_at,
          paidByName: (e as any).payerName,
        });
      }
    });

    collectedExpenses.sort((a, b) => {
      const timeA = a.date ? new Date(a.date).getTime() : 0;
      const timeB = b.date ? new Date(b.date).getTime() : 0;
      return timeB - timeA;
    });

    setRecentExpenses(collectedExpenses.slice(0, 20));

    // Asynchronously scan AppStorage for all trips to guarantee 100% visibility of all cached expenses
    (async () => {
      try {
        const fullExpenses: CopilotRecentExpense[] = [...collectedExpenses];
        const fullMembersMap: Record<string, TripMember[]> = { ...membersMap };

        for (const trip of storeTrips) {
          try {
            const raw = await AppStorage.getItem(`@splityourtrip_local_details_${trip.id}`);
            if (raw) {
              const details = JSON.parse(raw);
              if (Array.isArray(details?.members) && details.members.length > 0) {
                fullMembersMap[trip.id] = details.members;
              }
              if (Array.isArray(details?.expenses)) {
                details.expenses.forEach((e: any) => {
                  if (e.id && !seenExpIds.has(e.id)) {
                    seenExpIds.add(e.id);
                    fullExpenses.push({
                      id: e.id,
                      tripId: trip.id,
                      tripName: trip.name,
                      description: e.description || 'Expense',
                      amountPaise: Number(e.amount) || 0,
                      amountRupees: Math.round((Number(e.amount) || 0) / 100).toString(),
                      category: e.category,
                      date: e.date || e.created_at,
                      paidByName: e.payerName,
                    });
                  }
                });
              }
            } else if (!fullMembersMap[trip.id] || fullMembersMap[trip.id].length === 0) {
              // Lazy load members into cache if not in AppStorage
              loadTripDetails(trip.id)
                .then(() => {
                  const freshlyLoaded = useTripStore.getState().members.filter(m => m.trip_id === trip.id);
                  if (freshlyLoaded.length > 0) {
                    setTripMembersMap(prev => ({ ...prev, [trip.id]: freshlyLoaded }));
                  }
                })
                .catch(() => {});
            }
          } catch {}
        }

        fullExpenses.sort((a, b) => {
          const timeA = a.date ? new Date(a.date).getTime() : 0;
          const timeB = b.date ? new Date(b.date).getTime() : 0;
          return timeB - timeA;
        });

        setRecentExpenses(fullExpenses.slice(0, 30));
        setTripMembersMap(fullMembersMap);
      } catch {}
    })();
  }, [visible]);

  // Set default trip when modal opens
  useEffect(() => {
    if (visible && defaultTripId) {
      setSelectedTripId(defaultTripId);
    } else if (visible && !selectedTripId && trips.length > 0) {
      setSelectedTripId(trips[0].id);
    }
  }, [visible, defaultTripId]);

  // Concentric ripple wave pulse animation loop when listening
  useEffect(() => {
    let animLoop: Animated.CompositeAnimation | null = null;
    if (isListening) {
      pulseRing1.setValue(1);
      pulseRing2.setValue(1);
      opacityRing1.setValue(0.7);
      opacityRing2.setValue(0.5);

      animLoop = Animated.loop(
        Animated.parallel([
          Animated.sequence([
            Animated.parallel([
              Animated.timing(pulseRing1, {
                toValue: 1.38,
                duration: 1100,
                useNativeDriver: true,
              }),
              Animated.timing(opacityRing1, {
                toValue: 0,
                duration: 1100,
                useNativeDriver: true,
              }),
            ]),
            Animated.parallel([
              Animated.timing(pulseRing1, {
                toValue: 1,
                duration: 0,
                useNativeDriver: true,
              }),
              Animated.timing(opacityRing1, {
                toValue: 0.7,
                duration: 0,
                useNativeDriver: true,
              }),
            ]),
          ]),
          Animated.sequence([
            Animated.delay(350),
            Animated.parallel([
              Animated.timing(pulseRing2, {
                toValue: 1.62,
                duration: 1100,
                useNativeDriver: true,
              }),
              Animated.timing(opacityRing2, {
                toValue: 0,
                duration: 1100,
                useNativeDriver: true,
              }),
            ]),
            Animated.parallel([
              Animated.timing(pulseRing2, {
                toValue: 1,
                duration: 0,
                useNativeDriver: true,
              }),
              Animated.timing(opacityRing2, {
                toValue: 0.5,
                duration: 0,
                useNativeDriver: true,
              }),
            ]),
          ]),
        ])
      );
      animLoop.start();
    } else {
      pulseRing1.setValue(1);
      pulseRing2.setValue(1);
      opacityRing1.setValue(0);
      opacityRing2.setValue(0);
    }
    return () => {
      if (animLoop) animLoop.stop();
    };
  }, [isListening, opacityRing1, opacityRing2, pulseRing1, pulseRing2]);

  // Clean up on unmount or close
  const handleModalClose = useCallback(() => {
    hasAutoStartedRef.current = false;
    stopSpeaking();
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (recordingRef.current) {
      recordingRef.current.stopAndUnloadAsync().catch(() => {});
      recordingRef.current = null;
    }
    if (webRecognitionRef.current) {
      try {
        webRecognitionRef.current.stop();
      } catch {}
      webRecognitionRef.current = null;
    }
    setIsListening(false);
    setIsSpeaking(false);
    setIsAnalyzing(false);
    setSpeechStatusMessage(null);
    onClose();
  }, [onClose]);

  // Auto-scroll to end of conversation
  useEffect(() => {
    const timer = setTimeout(() => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }, 150);
    return () => clearTimeout(timer);
  }, [messages, isAnalyzing, isListening]);

  // Toggle Text-to-Speech
  const toggleTts = () => {
    const nextVal = !isTtsActive;
    setIsTtsActive(nextVal);
    setTtsEnabled(nextVal);
  };

  // Submit Expense Automatically to store and backend with deduplication & concurrency locks
  const executeSubmitExpense = useCallback(
    async (targetData: {
      amountPaise: number;
      amountRupees: string;
      description?: string;
      category?: string;
      tripId: string;
      paidByMemberId?: string;
      participantMemberIds?: string[];
      paymentMode?: 'upi' | 'cash' | 'other';
      splitAll?: boolean;
    }): Promise<boolean> => {
      if (isSubmittingExpenseRef.current) {
        console.warn('[VoiceModal] Expense submission already in progress, suppressing duplicate call');
        return false;
      }

      const liveTrips = useTripStore.getState().trips;
      const allTrips = liveTrips.length > 0 ? liveTrips : trips;
      const targetTrip =
        allTrips.find(t => t.id === targetData.tripId) ||
        allTrips.find(t => t.id === selectedTripId) ||
        allTrips.find(t => t.id === defaultTripId) ||
        allTrips[0];

      if (!targetTrip) {
        Alert.alert('No Trip Found', 'Please create a trip first.');
        return false;
      }

      const liveMembers = useTripStore.getState().members.filter(m => m.trip_id === targetTrip.id);
      let members =
        liveMembers.length > 0
          ? liveMembers
          : tripMembersMap[targetTrip.id] || rawMembers.filter(m => m.trip_id === targetTrip.id);
      if (!members || members.length === 0) {
        try {
          await loadTripDetails(targetTrip.id);
          members = useTripStore.getState().members.filter(m => m.trip_id === targetTrip.id);
        } catch {}
      }
      if (members.length > 0) {
        setTripMembersMap(prev => ({ ...prev, [targetTrip.id]: members }));
      }

      if (!members || members.length === 0) {
        Alert.alert('No Members', 'Could not find members for this trip.');
        return false;
      }

      const myMember = findMyMember(members, user?.id, currentUserPhone);
      let paidBy = targetData.paidByMemberId;
      if (!paidBy || !members.some(m => m.id === paidBy || m.profile_id === paidBy)) {
        paidBy = myMember?.id || members[0]?.id;
      }

      if (!paidBy) {
        Alert.alert('Member Error', 'Could not locate payer member for this trip.');
        return false;
      }

      // FIX ISSUE 2: Preserve exact participants requested by the user
      let participants = (targetData.participantMemberIds || []).filter(pid =>
        members.some(m => m.id === pid || m.profile_id === pid)
      );

      // Only default to all members if splitAll is explicitly true OR no participants were specified
      if (targetData.splitAll === true || participants.length === 0) {
        participants = members.map(m => m.id);
      } else if (participants.length === 1 && myMember && participants[0] !== myMember.id) {
        // Splitting with 1 person always implies [speaker, person] (50-50 split)
        participants.push(myMember.id);
      }

      const finalAmountPaise = targetData.amountPaise;
      if (!finalAmountPaise || finalAmountPaise <= 0) {
        return false;
      }

      const description = (targetData.description || `${targetTrip.name} Expense`).trim();
      const category = targetData.category || 'General';
      const paymentMode = (targetData.paymentMode || 'upi') as PaymentMode;

      // FIX ISSUE 1: Deduplication key to prevent duplicate / triplicate additions
      const dedupeKey = `${targetTrip.id}_${finalAmountPaise}_${description.toLowerCase()}_${paidBy}_${participants.slice().sort().join(',')}`;
      if (submittedExpenseKeysRef.current.has(dedupeKey)) {
        console.warn('[VoiceModal] Duplicate expense submission detected, suppressing duplicate:', dedupeKey);
        return false;
      }

      isSubmittingExpenseRef.current = true;
      setIsExecutingAction(true);

      const expenseId = (targetData as any).expenseId || generateUUID();
      (targetData as any).expenseId = expenseId;
      (targetData as any).tripId = targetTrip.id;
      (targetData as any).tripName = targetTrip.name;
      (targetData as any).paidByMemberId = paidBy;
      (targetData as any).participantMemberIds = participants;

      try {
        const success = await addExpense({
          expenseId,
          tripId: targetTrip.id,
          paidByMemberId: paidBy,
          amountPaise: finalAmountPaise,
          description,
          category,
          paymentMode,
          splitType: 'equal',
          participantMemberIds: participants,
          userId: user?.id || 'local_user',
        });

        if (success) {
          submittedExpenseKeysRef.current.add(dedupeKey);

          // Update local recentExpenses state so subsequent turns have instant context
          const newRecentExp: CopilotRecentExpense = {
            id: expenseId,
            tripId: targetTrip.id,
            tripName: targetTrip.name,
            description,
            amountPaise: finalAmountPaise,
            amountRupees: targetData.amountRupees || Math.round(finalAmountPaise / 100).toString(),
            category,
            date: new Date().toISOString(),
            paidByName: myMember?.display_name || 'You',
          };
          setRecentExpenses(prev => [newRecentExp, ...prev]);

          // Fire global notification toast banner
          try {
            useNotificationStore.getState().showToast({
              id: `voice_exp_${expenseId}`,
              type: 'expense',
              title: 'Expense Added!',
              message: `₹${targetData.amountRupees} for ${description} in ${targetTrip.name}`,
              timestamp: new Date().toISOString(),
              read: true,
              tripId: targetTrip.id,
              tripName: targetTrip.name,
              amountPaise: finalAmountPaise,
            });
          } catch {}

          return true;
        }
        return false;
      } catch (err: any) {
        return false;
      } finally {
        isSubmittingExpenseRef.current = false;
        setIsExecutingAction(false);
      }
    },
    [
      trips,
      selectedTripId,
      defaultTripId,
      tripMembersMap,
      rawMembers,
      loadTripDetails,
      user?.id,
      currentUserPhone,
      addExpense,
    ]
  );

  // Execute Delete Expense
  const executeDeleteExpense = useCallback(
    async (targetData: {
      tripId: string;
      tripName?: string;
      expenseId: string;
      description: string;
      amountRupees: string;
      amountPaise: number;
    }): Promise<boolean> => {
      setIsExecutingAction(true);
      try {
        const success = await deleteExpense(targetData.tripId, targetData.expenseId);
        if (success) {
          // Remove from local recentExpenses state
          setRecentExpenses(prev => prev.filter(e => e.id !== targetData.expenseId));

          // Global toast
          try {
            useNotificationStore.getState().showToast({
              id: `toast_del_${targetData.expenseId}`,
              type: 'expense',
              title: 'Expense Deleted',
              message: `₹${targetData.amountRupees} for ${targetData.description} removed.`,
              timestamp: new Date().toISOString(),
              read: true,
            });
          } catch {}

          return true;
        }
        return false;
      } catch (err) {
        console.warn('[VoiceModal] Delete expense error:', err);
        return false;
      } finally {
        setIsExecutingAction(false);
      }
    },
    [deleteExpense]
  );

  // Execute Update Expense
  const executeUpdateExpense = useCallback(
    async (targetData: {
      expenseId: string;
      tripId: string;
      tripName?: string;
      description?: string;
      amountRupees?: string;
      amountPaise?: number;
      category?: string;
      paidByMemberId?: string;
      participantMemberIds?: string[];
      splitAll?: boolean;
      paymentMode?: 'upi' | 'cash' | 'other';
    }): Promise<boolean> => {
      setIsExecutingAction(true);
      try {
        const liveTrips = useTripStore.getState().trips;
        const allTrips = liveTrips.length > 0 ? liveTrips : trips;
        const targetTrip =
          allTrips.find(t => t.id === targetData.tripId) ||
          allTrips.find(t => t.id === selectedTripId) ||
          allTrips.find(t => t.id === defaultTripId) ||
          allTrips[0];

        if (!targetTrip) {
          Alert.alert('No Trip Found', 'Could not locate the trip for this expense.');
          return false;
        }

        let existingExpense = useTripStore.getState().expenses.find(e => e.id === targetData.expenseId);
        if (!existingExpense) {
          try {
            await loadTripDetails(targetTrip.id);
            existingExpense = useTripStore.getState().expenses.find(e => e.id === targetData.expenseId);
          } catch {}
        }

        if (!existingExpense) {
          existingExpense = useTripStore
            .getState()
            .expenses.find(
              e =>
                e.trip_id === targetTrip.id &&
                (e.description?.toLowerCase() === targetData.description?.toLowerCase() ||
                  e.amount === targetData.amountPaise)
            );
        }

        if (!existingExpense) {
          console.warn('[VoiceModal] Expense not found to update:', targetData.expenseId);
          return false;
        }

        const liveMembers = useTripStore.getState().members.filter(m => m.trip_id === targetTrip.id);
        let members =
          liveMembers.length > 0
            ? liveMembers
            : tripMembersMap[targetTrip.id] || rawMembers.filter(m => m.trip_id === targetTrip.id);
        if (!members || members.length === 0) {
          try {
            await loadTripDetails(targetTrip.id);
            members = useTripStore.getState().members.filter(m => m.trip_id === targetTrip.id);
          } catch {}
        }

        const myMember = findMyMember(members, user?.id, currentUserPhone);

        // Participants resolution
        let participants = (targetData.participantMemberIds || []).filter(pid =>
          members.some(m => m.id === pid || m.profile_id === pid)
        );

        if (targetData.splitAll === true || participants.length === 0) {
          participants = members.map(m => m.id);
        } else if (participants.length === 1 && myMember && participants[0] !== myMember.id) {
          participants.push(myMember.id);
        }

        const finalAmountPaise =
          targetData.amountPaise && targetData.amountPaise > 0
            ? targetData.amountPaise
            : targetData.amountRupees
            ? Math.round(Number(targetData.amountRupees) * 100)
            : Number(existingExpense.amount) || 0;

        const description = (targetData.description || existingExpense.description || 'Expense').trim();
        const category = targetData.category || existingExpense.category || 'General';
        const paidBy = targetData.paidByMemberId || existingExpense.paid_by || myMember?.id || members[0]?.id;
        const paymentMode = (targetData.paymentMode || existingExpense.payment_mode || 'upi') as PaymentMode;

        const targetExpenseId = existingExpense.id;

        const success = await updateExpense({
          tripId: targetTrip.id,
          expenseId: targetExpenseId,
          amountPaise: finalAmountPaise,
          description,
          category,
          paidByMemberId: paidBy,
          participantMemberIds: participants,
          paymentMode,
          splitType: 'equal',
          userId: user?.id || 'local_user',
          editorName: myMember?.display_name || profile?.full_name || (user as any)?.user_metadata?.full_name || 'You',
        });

        if (success) {
          const updatedAmtRupees = Math.round(finalAmountPaise / 100).toString();

          setRecentExpenses(prev =>
            prev.map(e =>
              e.id === targetExpenseId
                ? {
                    ...e,
                    description,
                    amountPaise: finalAmountPaise,
                    amountRupees: updatedAmtRupees,
                    category,
                  }
                : e
            )
          );

          try {
            useNotificationStore.getState().showToast({
              id: `toast_update_${targetExpenseId}`,
              type: 'expense',
              title: 'Expense Updated',
              message: `₹${updatedAmtRupees} for ${description} in ${targetTrip.name} updated.`,
              timestamp: new Date().toISOString(),
              read: true,
              tripId: targetTrip.id,
              tripName: targetTrip.name,
              amountPaise: finalAmountPaise,
            });
          } catch {}

          return true;
        }

        return false;
      } catch (err) {
        console.warn('[VoiceModal] Update expense error:', err);
        return false;
      } finally {
        setIsExecutingAction(false);
      }
    },
    [
      trips,
      selectedTripId,
      defaultTripId,
      tripMembersMap,
      rawMembers,
      loadTripDetails,
      user?.id,
      currentUserPhone,
      updateExpense,
    ]
  );

  // Execute Start Contact Split
  const executeStartContactSplit = useCallback(
    async (targetData: {
      contactId?: string;
      contactName: string;
      phoneNumber?: string;
      amountRupees?: string;
      amountPaise?: number;
      description?: string;
      category?: string;
    }): Promise<{
      trip: any;
      expenseAdded: boolean;
      createdExpense?: {
        expenseId: string;
        tripId: string;
        tripName: string;
        description: string;
        amountPaise: number;
        amountRupees: string;
        category: string;
        paidByMemberId: string;
        paidByMemberName: string;
        participantMemberIds: string[];
        splitAll: boolean;
        paymentMode: 'upi' | 'cash' | 'other';
      };
    } | null> => {
      setIsExecutingAction(true);
      try {
        // Locate contact in contacts summary (with phonetic matching, e.g. Kushi -> Khushi)
        const matched = contactsSummary.find(
          c =>
            (targetData.contactId && c.id === targetData.contactId) ||
            (c.phoneNumber && targetData.phoneNumber && c.phoneNumber.includes(targetData.phoneNumber.slice(-8))) ||
            (c.name && targetData.contactName && matchesContactName(targetData.contactName, c.name))
        );

        const friendObj = {
          id: matched?.id || targetData.contactId || generateUUID(),
          name: matched?.name || targetData.contactName,
          phoneNumber: matched?.phoneNumber || targetData.phoneNumber || null,
        };

        const friendTrip = await findOrCreateFriendSplitTrip(friendObj);
        if (!friendTrip) {
          Alert.alert('Error', `Could not create split with ${friendObj.name}.`);
          return null;
        }

        // Ensure members for newly created or existing friend split trip are cached cleanly
        await loadTripDetails(friendTrip.id).catch(() => {});
        const tripMembers = useTripStore.getState().members.filter(m => m.trip_id === friendTrip.id);
        if (tripMembers.length > 0) {
          setTripMembersMap(prev => ({ ...prev, [friendTrip.id]: tripMembers }));
        }

        let expenseAdded = false;
        let createdExpense:
          | {
              expenseId: string;
              tripId: string;
              tripName: string;
              description: string;
              amountPaise: number;
              amountRupees: string;
              category: string;
              paidByMemberId: string;
              paidByMemberName: string;
              participantMemberIds: string[];
              splitAll: boolean;
              paymentMode: 'upi' | 'cash' | 'other';
            }
          | undefined;

        const amtPaise =
          targetData.amountPaise && targetData.amountPaise > 0
            ? targetData.amountPaise
            : targetData.amountRupees
            ? Math.round(Number(targetData.amountRupees) * 100)
            : 0;

        if (amtPaise > 0) {
          const desc = (targetData.description || 'Expense').trim();
          const cat = targetData.category || 'General';
          const amtRupeesStr = targetData.amountRupees || Math.round(amtPaise / 100).toString();
          const newExpenseId = generateUUID();
          const myMember = findMyMember(tripMembers, user?.id, currentUserPhone) || tripMembers[0];
          const allParticipantIds = tripMembers.map(m => m.id);

          const submitPayload: any = {
            expenseId: newExpenseId,
            amountPaise: amtPaise,
            amountRupees: amtRupeesStr,
            description: desc,
            category: cat,
            tripId: friendTrip.id,
            paidByMemberId: myMember?.id || '',
            participantMemberIds: allParticipantIds,
            splitAll: true,
            paymentMode: 'upi',
          };

          expenseAdded = await executeSubmitExpense(submitPayload);
          if (expenseAdded) {
            createdExpense = {
              expenseId: submitPayload.expenseId || newExpenseId,
              tripId: friendTrip.id,
              tripName: friendTrip.name,
              description: desc,
              amountPaise: amtPaise,
              amountRupees: amtRupeesStr,
              category: cat,
              paidByMemberId: submitPayload.paidByMemberId || myMember?.id || '',
              paidByMemberName: myMember?.display_name || 'You',
              participantMemberIds: submitPayload.participantMemberIds || allParticipantIds,
              splitAll: true,
              paymentMode: 'upi',
            };
          }
        }

        try {
          useNotificationStore.getState().showToast({
            id: `toast_split_${friendTrip.id}`,
            type: 'trip_member_added',
            title: expenseAdded ? 'Expense Added!' : 'Split Started!',
            message: amtPaise > 0
              ? `Split with ${friendObj.name} for ₹${targetData.amountRupees || Math.round(amtPaise / 100)} (${targetData.description || 'Expense'}).`
              : `Split with ${friendObj.name} is active.`,
            timestamp: new Date().toISOString(),
            read: true,
            tripId: friendTrip.id,
            tripName: friendTrip.name,
          });
        } catch {}

        return { trip: friendTrip, expenseAdded, createdExpense };
      } catch (err) {
        console.warn('[VoiceModal] Start contact split error:', err);
        return null;
      } finally {
        setIsExecutingAction(false);
      }
    },
    [contactsSummary, findOrCreateFriendSplitTrip, executeSubmitExpense, loadTripDetails, user?.id, currentUserPhone]
  );

  // Undo newly added expense with confirmation dialog and toast
  const handleUndoExpense = (tripId: string, expenseId: string, messageId?: string, amountText?: string) => {
    Alert.alert(
      'Undo Expense',
      `Are you sure you want to cancel and remove this ${amountText ? `₹${amountText} ` : ''}expense?`,
      [
        { text: 'Keep Expense', style: 'cancel' },
        {
          text: 'Yes, Undo',
          style: 'destructive',
          onPress: async () => {
            try {
              setIsExecutingAction(true);
              const success = await deleteExpense(tripId, expenseId);
              setIsExecutingAction(false);
              if (success) {
                setRecentExpenses(prev => prev.filter(e => e.id !== expenseId));
                if (messageId && editingMessageId === messageId) {
                  setEditingMessageId(null);
                }
                if (messageId) {
                  setMessages(prev =>
                    prev.map(m =>
                      m.id === messageId
                        ? {
                            ...m,
                            action: m.action
                              ? {
                                  ...m.action,
                                  status: 'cancelled' as any,
                                  undone: true,
                                }
                              : m.action,
                          }
                        : m
                    )
                  );
                }
                setMessages(prev => [
                  ...prev,
                  {
                    id: generateUUID(),
                    role: 'assistant',
                    content: '✓ The expense was cancelled and removed.',
                    timestamp: new Date().toISOString(),
                  },
                ]);
                try {
                  useNotificationStore.getState().showToast({
                    id: `undo_${expenseId}`,
                    type: 'expense',
                    title: 'Expense Undone',
                    message: 'The expense was cancelled and removed.',
                    timestamp: new Date().toISOString(),
                    read: true,
                  });
                } catch {}
                speakAssistantReply('The expense was cancelled and removed.');
              } else {
                Alert.alert('Undo Failed', 'Could not remove this expense. It may have already been removed.');
              }
            } catch {
              setIsExecutingAction(false);
              Alert.alert('Undo Error', 'An error occurred while removing the expense.');
            }
          },
        },
      ]
    );
  };

  // Move expense to another friend or trip
  const executeMoveExpense = useCallback(
    async (movePayload: CopilotMoveExpensePayload): Promise<boolean> => {
      setIsExecutingAction(true);
      try {
        let destTripId = movePayload.targetTripId;
        let destTripName = movePayload.targetTripName;

        if (!destTripId && movePayload.targetContactName) {
          const matched = contactsSummary.find(
            c =>
              (movePayload.targetContactId && c.id === movePayload.targetContactId) ||
              (c.phoneNumber && movePayload.targetPhoneNumber && c.phoneNumber.includes(movePayload.targetPhoneNumber.slice(-8))) ||
              (c.name && matchesContactName(movePayload.targetContactName, c.name))
          );
          const friendTrip = await findOrCreateFriendSplitTrip({
            id: matched?.id || movePayload.targetContactId || generateUUID(),
            name: matched?.name || movePayload.targetContactName,
            phoneNumber: matched?.phoneNumber || movePayload.targetPhoneNumber || null,
          });
          if (friendTrip) {
            destTripId = friendTrip.id;
            destTripName = friendTrip.name;
          }
        }

        if (!destTripId) {
          Alert.alert('Error', `Could not find destination trip for ${movePayload.targetContactName || 'contact'}.`);
          return false;
        }

        let targetExpId = movePayload.expenseId;
        if (!targetExpId) {
          const recent = recentExpenses.find(e => e.tripId === movePayload.fromTripId);
          if (recent) targetExpId = recent.id;
        }

        if (!targetExpId) {
          const tripExpenses = useTripStore.getState().expenses.filter(e => e.trip_id === movePayload.fromTripId);
          if (tripExpenses.length > 0) targetExpId = tripExpenses[0].id;
        }

        if (!targetExpId) {
          console.warn('[VoiceModal] No expenseId found to move');
          return false;
        }

        const success = await moveExpenseToTrip({
          fromTripId: movePayload.fromTripId,
          toTripId: destTripId,
          expenseId: targetExpId,
          userId: user?.id,
        });

        if (success) {
          const cleanDestName = (destTripName || 'new split').replace(/^split with\s+/i, '');
          useNotificationStore.getState().showToast({
            id: `toast_moved_${targetExpId}`,
            type: 'expense',
            title: 'Expense Moved!',
            message: `Expense moved to split with ${cleanDestName}.`,
            timestamp: new Date().toISOString(),
            read: true,
            tripId: destTripId,
          });
          return true;
        }
        Alert.alert('Move incomplete', moveIncompleteMessage);
        return false;
      } catch (err) {
        console.warn('[VoiceModal] Move expense error:', err);
        return false;
      } finally {
        setIsExecutingAction(false);
      }
    },
    [findOrCreateFriendSplitTrip, moveExpenseToTrip, recentExpenses, user?.id]
  );

  const handleSelectNewEntityForExpense = async (entity: SelectedEntity) => {
    if (!selectedExpenseToChange) return;
    const { fromTripId, expenseId } = selectedExpenseToChange;

    let targetTripId = entity.type === 'trip' ? entity.id : '';
    let targetName = entity.name;

    if (entity.type === 'friend' && entity.friend) {
      const friendTrip = await findOrCreateFriendSplitTrip(entity.friend);
      if (friendTrip) {
        targetTripId = friendTrip.id;
        targetName = friendTrip.name.replace(/^split with\s+/i, '');
      }
    }

    if (targetTripId && expenseId) {
      const ok = await moveExpenseToTrip({
        fromTripId,
        toTripId: targetTripId,
        expenseId,
        userId: user?.id,
      });
      if (ok) {
        const movedMsg: CopilotMessage = {
          id: generateUUID(),
          role: 'assistant',
          content: `I've moved the expense to split with ${targetName}!`,
          timestamp: new Date().toISOString(),
        };
        setMessages(prev => [...prev, movedMsg]);
        speakAssistantReply(`Moved to split with ${targetName}!`);
      } else {
        Alert.alert('Move incomplete', moveIncompleteMessage);
      }
    }
    setSelectedExpenseToChange(null);
    setShowChangeEntityModal(false);
  };

  // Card Mutators: Allow users to tap options directly on action cards
  const handleCardPayerChange = async (msgId: string, memberId: string) => {
    const msg = messages.find(m => m.id === msgId);
    if (!msg || !msg.action) return;

    const targetTripId = msg.action.expense?.tripId || msg.action.updateExpense?.tripId;
    const tripMembers = (targetTripId && tripMembersMap[targetTripId]) || rawMembers || [];
    const targetMember = tripMembers.find(m => m.id === memberId);
    const memberName = targetMember?.display_name || 'Member';

    // If already confirmed/saved, update in store & Supabase immediately
    if (msg.action.status === 'confirmed' && msg.action.expense) {
      const expId = (msg.action.expense as any).expenseId || recentExpenses.find(e => e.tripId === targetTripId)?.id;
      if (expId && targetTripId) {
        await executeUpdateExpense({
          expenseId: expId,
          tripId: targetTripId,
          paidByMemberId: memberId,
          amountPaise: msg.action.expense.amountPaise,
          amountRupees: msg.action.expense.amountRupees,
          description: msg.action.expense.description,
          category: msg.action.expense.category,
          participantMemberIds: msg.action.expense.participantMemberIds,
          splitAll: msg.action.expense.splitAll,
        });
      }
    }

    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action) return m;
        const updatedAction = { ...m.action };
        if (updatedAction.expense) {
          updatedAction.expense = {
            ...updatedAction.expense,
            paidByMemberId: memberId,
            paidByMemberName: memberName,
          };
        }
        if (updatedAction.updateExpense) {
          updatedAction.updateExpense = {
            ...updatedAction.updateExpense,
            paidByMemberId: memberId,
            paidByMemberName: memberName,
          };
        }
        return { ...m, action: updatedAction };
      })
    );

    if (pendingAction) {
      setPendingAction(prev => {
        if (!prev) return prev;
        const copy = { ...prev };
        if (copy.expense) {
          copy.expense = {
            ...copy.expense,
            paidByMemberId: memberId,
            paidByMemberName: memberName,
          };
        }
        if (copy.updateExpense) {
          copy.updateExpense = {
            ...copy.updateExpense,
            paidByMemberId: memberId,
            paidByMemberName: memberName,
          };
        }
        return copy;
      });
    }
  };

  const syncConfirmedCardExpense = useCallback(
    async (msgId: string, updatedExp: NonNullable<CopilotAction['expense']>) => {
      if (editingMessageId === msgId) return;
      const expId =
        (updatedExp as any).expenseId ||
        recentExpenses.find(e => e.tripId === updatedExp.tripId)?.id;
      if (expId && updatedExp.tripId) {
        await executeUpdateExpense({
          expenseId: expId,
          tripId: updatedExp.tripId,
          paidByMemberId: updatedExp.paidByMemberId,
          amountPaise: updatedExp.amountPaise,
          amountRupees: updatedExp.amountRupees,
          description: updatedExp.description,
          category: updatedExp.category,
          participantMemberIds: updatedExp.participantMemberIds,
          splitAll: updatedExp.splitAll,
          paymentMode: updatedExp.paymentMode,
        });
      }
    },
    [editingMessageId, recentExpenses, executeUpdateExpense]
  );

  const handleCardParticipantToggle = async (msgId: string, memberId: string) => {
    let confirmedUpdated: NonNullable<CopilotAction['expense']> | null = null;
    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action) return m;
        const updatedAction = { ...m.action };
        if (updatedAction.expense) {
          const currentIds = [...(updatedAction.expense.participantMemberIds || [])];
          const targetTripId = updatedAction.expense.tripId;
          const tripMembers = (targetTripId && tripMembersMap[targetTripId]) || rawMembers || [];
          let newIds: string[];
          if (currentIds.includes(memberId)) {
            if (currentIds.length <= 1) return m;
            newIds = currentIds.filter(id => id !== memberId);
          } else {
            newIds = [...currentIds, memberId];
          }
          const splitAll = newIds.length === tripMembers.length;
          updatedAction.expense = {
            ...updatedAction.expense,
            participantMemberIds: newIds,
            splitAll,
          };
          if (m.action.status === 'confirmed') {
            confirmedUpdated = updatedAction.expense;
          }
        }
        if (updatedAction.updateExpense) {
          const currentIds = [...(updatedAction.updateExpense.participantMemberIds || [])];
          const targetTripId = updatedAction.updateExpense.tripId;
          const tripMembers = (targetTripId && tripMembersMap[targetTripId]) || rawMembers || [];
          let newIds: string[];
          if (currentIds.includes(memberId)) {
            if (currentIds.length <= 1) return m;
            newIds = currentIds.filter(id => id !== memberId);
          } else {
            newIds = [...currentIds, memberId];
          }
          const splitAll = newIds.length === tripMembers.length;
          updatedAction.updateExpense = {
            ...updatedAction.updateExpense,
            participantMemberIds: newIds,
            splitAll,
          };
        }
        return { ...m, action: updatedAction };
      })
    );

    if (confirmedUpdated) {
      await syncConfirmedCardExpense(msgId, confirmedUpdated);
    }

    if (pendingAction) {
      setPendingAction(prev => {
        if (!prev) return prev;
        const copy = { ...prev };
        if (copy.expense) {
          const currentIds = [...(copy.expense.participantMemberIds || [])];
          const newIds = currentIds.includes(memberId)
            ? currentIds.length > 1
              ? currentIds.filter(id => id !== memberId)
              : currentIds
            : [...currentIds, memberId];
          copy.expense = { ...copy.expense, participantMemberIds: newIds };
        }
        return copy;
      });
    }
  };

  const handleCardSplitAllToggle = async (msgId: string) => {
    let confirmedUpdated: NonNullable<CopilotAction['expense']> | null = null;
    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action) return m;
        const updatedAction = { ...m.action };
        const targetTripId = updatedAction.expense?.tripId || updatedAction.updateExpense?.tripId;
        const tripMembers = (targetTripId && tripMembersMap[targetTripId]) || rawMembers || [];
        const allIds = tripMembers.map(tm => tm.id);
        if (updatedAction.expense) {
          updatedAction.expense = {
            ...updatedAction.expense,
            participantMemberIds: allIds,
            splitAll: true,
          };
          if (m.action.status === 'confirmed') {
            confirmedUpdated = updatedAction.expense;
          }
        }
        if (updatedAction.updateExpense) {
          updatedAction.updateExpense = {
            ...updatedAction.updateExpense,
            participantMemberIds: allIds,
            splitAll: true,
          };
        }
        return { ...m, action: updatedAction };
      })
    );
    if (confirmedUpdated) {
      await syncConfirmedCardExpense(msgId, confirmedUpdated);
    }
  };

  const handleCard5050Toggle = async (msgId: string, otherMemberId?: string) => {
    let confirmedUpdated: NonNullable<CopilotAction['expense']> | null = null;
    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action) return m;
        const updatedAction = { ...m.action };
        const targetTripId = updatedAction.expense?.tripId || updatedAction.updateExpense?.tripId;
        const tripMembers = (targetTripId && tripMembersMap[targetTripId]) || rawMembers || [];
        const myMember = findMyMember(tripMembers, user?.id, currentUserPhone) || tripMembers[0];
        const secondMem = otherMemberId
          ? tripMembers.find(tm => tm.id === otherMemberId)
          : tripMembers.find(tm => tm.id !== myMember?.id) || tripMembers[1] || myMember;

        const participants = [myMember.id];
        if (secondMem && secondMem.id !== myMember.id) {
          participants.push(secondMem.id);
        }

        if (updatedAction.expense) {
          updatedAction.expense = {
            ...updatedAction.expense,
            participantMemberIds: participants,
            splitAll: false,
          };
          if (m.action.status === 'confirmed') {
            confirmedUpdated = updatedAction.expense;
          }
        }
        if (updatedAction.updateExpense) {
          updatedAction.updateExpense = {
            ...updatedAction.updateExpense,
            participantMemberIds: participants,
            splitAll: false,
          };
        }
        return { ...m, action: updatedAction };
      })
    );
    if (confirmedUpdated) {
      await syncConfirmedCardExpense(msgId, confirmedUpdated);
    }
  };

  const handleCardCategoryChange = async (msgId: string, newCategory: string) => {
    let confirmedUpdated: NonNullable<CopilotAction['expense']> | null = null;
    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action) return m;
        const updatedAction = { ...m.action };
        if (updatedAction.expense) {
          updatedAction.expense = { ...updatedAction.expense, category: newCategory };
          if (m.action.status === 'confirmed') {
            confirmedUpdated = updatedAction.expense;
          }
        }
        if (updatedAction.updateExpense) {
          updatedAction.updateExpense = { ...updatedAction.updateExpense, category: newCategory };
        }
        if (updatedAction.contactSplit) {
          updatedAction.contactSplit = { ...updatedAction.contactSplit, category: newCategory };
        }
        return { ...m, action: updatedAction };
      })
    );
    if (confirmedUpdated) {
      await syncConfirmedCardExpense(msgId, confirmedUpdated);
    }
  };

  const handleCardPaymentModeChange = async (msgId: string, mode: 'upi' | 'cash' | 'other') => {
    let confirmedUpdated: NonNullable<CopilotAction['expense']> | null = null;
    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action) return m;
        const updatedAction = { ...m.action };
        if (updatedAction.expense) {
          updatedAction.expense = { ...updatedAction.expense, paymentMode: mode };
          if (m.action.status === 'confirmed') {
            confirmedUpdated = updatedAction.expense;
          }
        }
        if (updatedAction.updateExpense) {
          updatedAction.updateExpense = { ...updatedAction.updateExpense, paymentMode: mode };
        }
        return { ...m, action: updatedAction };
      })
    );
    if (confirmedUpdated) {
      await syncConfirmedCardExpense(msgId, confirmedUpdated);
    }
  };

  const handleSaveInlineEdit = async (msgId: string) => {
    const msg = messages.find(m => m.id === msgId);
    const exp = msg?.action?.expense;
    if (!msg || !exp) return;

    const floatAmt = parseFloat(editAmountText);
    if (isNaN(floatAmt) || floatAmt <= 0) {
      Alert.alert('Invalid Amount', 'Please enter a valid expense amount greater than 0.');
      return;
    }
    const cleanDesc = editDescText.trim() || exp.description || 'Expense';
    const nextAmountPaise = Math.round(floatAmt * 100);
    const nextAmountRupees = floatAmt % 1 === 0 ? floatAmt.toString() : floatAmt.toFixed(2);
    const expId =
      (exp as any).expenseId ||
      recentExpenses.find(e => e.tripId === exp.tripId)?.id;

    if (!expId || !exp.tripId) {
      Alert.alert('Cannot Edit', 'Could not locate this expense record to save changes.');
      return;
    }

    const ok = await executeUpdateExpense({
      expenseId: expId,
      tripId: exp.tripId,
      tripName: exp.tripName,
      amountPaise: nextAmountPaise,
      amountRupees: nextAmountRupees,
      description: cleanDesc,
      category: exp.category,
      paidByMemberId: exp.paidByMemberId,
      participantMemberIds: exp.participantMemberIds,
      splitAll: exp.splitAll,
      paymentMode: exp.paymentMode,
    });

    if (ok) {
      setMessages(prev =>
        prev.map(m =>
          m.id === msgId && m.action?.expense
            ? {
                ...m,
                action: {
                  ...m.action,
                  expense: {
                    ...m.action.expense,
                    amountPaise: nextAmountPaise,
                    amountRupees: nextAmountRupees,
                    description: cleanDesc,
                    expenseId: expId,
                  } as any,
                },
              }
            : m
        )
      );
      setEditingMessageId(null);
      speakAssistantReply(`Updated ₹${nextAmountRupees} for ${cleanDesc}.`);
    } else {
      Alert.alert('Update Failed', 'Could not save your changes. Please try again.');
    }
  };

  const handleSelectDisambiguatedContact = async (msgId: string, cand: CopilotContactCandidate) => {
    if (isExecutingAction) return;
    const msg = messages.find(m => m.id === msgId);
    const disambig = msg?.action?.contactDisambiguation;
    if (!disambig) return;

    setPendingAction(null);
    const res = await executeStartContactSplit({
      contactId: cand.id,
      contactName: cand.name,
      phoneNumber: cand.phoneNumber,
      amountRupees: disambig.amountRupees,
      amountPaise: disambig.amountPaise,
      description: disambig.description,
      category: disambig.category,
    });

    setMessages(prev => {
      const updated = prev.map(m =>
        m.id === msgId && m.action
          ? {
              ...m,
              action: {
                ...m.action,
                status: 'confirmed' as const,
                contactDisambiguation: {
                  ...disambig,
                  selectedName: cand.name,
                } as any,
              },
            }
          : m
      );

      if (res?.createdExpense) {
        const ce = res.createdExpense;
        return [
          ...updated,
          {
            id: generateUUID(),
            role: 'assistant',
            content: `Added ₹${ce.amountRupees} for ${ce.description} to ${ce.tripName}.`,
            action: {
              type: 'ADD_EXPENSE',
              status: 'confirmed',
              expense: ce as any,
            },
            timestamp: new Date().toISOString(),
          },
        ];
      }

      if (res?.trip) {
        return [
          ...updated,
          {
            id: generateUUID(),
            role: 'assistant',
            content: `Split started with ${cand.name}.`,
            action: {
              type: 'START_CONTACT_SPLIT',
              status: 'confirmed',
              contactSplit: {
                contactId: cand.id,
                contactName: cand.name,
                phoneNumber: cand.phoneNumber,
                amountRupees: disambig.amountRupees || '0',
                amountPaise: disambig.amountPaise || 0,
                description: disambig.description || 'Split',
                category: disambig.category || 'General',
                tripId: res.trip.id,
              } as any,
            },
            timestamp: new Date().toISOString(),
          },
        ];
      }
      return updated;
    });

    if (res?.createdExpense) {
      speakAssistantReply(`Added ₹${res.createdExpense.amountRupees} for ${res.createdExpense.description} with ${cand.name}.`);
    } else if (res?.trip) {
      speakAssistantReply(`Started split with ${cand.name}.`);
    }
  };

  const handleCardTripChange = (msgId: string, newTripId: string) => {
    const newTrip = trips.find(t => t.id === newTripId);
    if (!newTrip) return;
    const newTripMembers = tripMembersMap[newTripId] || rawMembers || [];
    const myMember = findMyMember(newTripMembers, user?.id, currentUserPhone) || newTripMembers[0];
    setSelectedTripId(newTripId);

    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action) return m;
        const updatedAction = { ...m.action };
        if (updatedAction.expense) {
          updatedAction.expense = {
            ...updatedAction.expense,
            tripId: newTripId,
            tripName: newTrip.name,
            paidByMemberId: myMember?.id || newTripMembers[0]?.id || '',
            paidByMemberName: myMember?.display_name || 'You',
            participantMemberIds: newTripMembers.map(tm => tm.id),
            splitAll: true,
          };
        }
        return { ...m, action: updatedAction };
      })
    );
  };

  const handleCardSettleFromChange = (msgId: string, memberId: string) => {
    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action || !m.action.settle) return m;
        return {
          ...m,
          action: {
            ...m.action,
            settle: {
              ...m.action.settle,
              fromMemberId: memberId,
            },
          },
        };
      })
    );
  };

  const handleCardSettleToChange = (msgId: string, memberId: string) => {
    setMessages(prev =>
      prev.map(m => {
        if (m.id !== msgId || !m.action || !m.action.settle) return m;
        const tripMembers = tripMembersMap[m.action.settle.tripId] || rawMembers || [];
        const toMem = tripMembers.find(tm => tm.id === memberId);
        return {
          ...m,
          action: {
            ...m.action,
            settle: {
              ...m.action.settle,
              toMemberId: memberId,
              toMemberName: toMem?.display_name || m.action.settle.toMemberName,
            },
          },
        };
      })
    );
  };

  const handleStartSettleFromBalance = (balanceItem: CopilotBalanceItem) => {
    const targetTrip = trips.find(t => t.id === balanceItem.tripId) || trips[0];
    const tripMembers = (targetTrip && tripMembersMap[targetTrip.id]) || rawMembers || [];
    const myMember = findMyMember(tripMembers, user?.id, currentUserPhone) || tripMembers[0];

    const fromId = balanceItem.type === 'you_owe' ? myMember?.id || '' : balanceItem.memberId;
    const toId = balanceItem.type === 'you_owe' ? balanceItem.memberId : myMember?.id || '';
    const toName = balanceItem.type === 'you_owe' ? balanceItem.memberName : 'You';

    const settleAction: CopilotAction = {
      type: 'SETTLE_UP',
      status: 'pending_confirmation',
      settle: {
        tripId: targetTrip?.id || '',
        fromMemberId: fromId,
        toMemberId: toId,
        amountPaise: balanceItem.amountPaise,
        amountRupees: balanceItem.amountRupees,
        toMemberName: toName,
      },
    };

    setPendingAction(settleAction);
    const settleAmount = formatCurrencyAmount(balanceItem.amountPaise, targetTrip?.currency);
    const settleMsg: CopilotMessage = {
      id: generateUUID(),
      role: 'assistant',
      content: `Settle ${settleAmount} with ${balanceItem.memberName}. Choose your payment method below:`,
      action: settleAction,
      timestamp: new Date().toISOString(),
    };
    setMessages(prev => [...prev, settleMsg]);
    speakAssistantReply(`Settle ${settleAmount} with ${balanceItem.memberName}.`);
  };

  const handleCardUpiPay = async (settlePayload: NonNullable<CopilotAction['settle']>) => {
    if (!checkUpiCurrency(settlePayload.tripId)) return;
    try {
      const toMember = contactsSummary.find(
        c => c.id === settlePayload.toMemberId || c.name.toLowerCase() === (settlePayload.toMemberName || '').toLowerCase()
      );
      const ok = await useUpiPaymentStore.getState().startUpiPayment({
        amountPaise: settlePayload.amountPaise,
        receiverName: settlePayload.toMemberName || 'Member',
        receiverPhone: toMember?.phoneNumber || null,
        fromMemberId: settlePayload.fromMemberId,
        toMemberId: settlePayload.toMemberId,
        tripId: settlePayload.tripId,
      });
      if (!ok) {
        Alert.alert('UPI Payment', 'Could not open UPI app on this device. You can record a cash settlement instead.');
      }
    } catch (e) {
      console.warn('Card UPI Pay error:', e);
    }
  };

  const handleCardWhatsAppReminder = (balanceItem: CopilotBalanceItem) => {
    const phone = balanceItem.phoneNumber ? normalizePhone(balanceItem.phoneNumber) : '';
    const text = encodeURIComponent(
      `Hey ${balanceItem.memberName}! 👋 Just checking our SplitYourTrip hisaab for ${balanceItem.tripName}. Your balance is ₹${balanceItem.amountRupees}. You can settle it anytime!`
    );
    const url = phone ? `whatsapp://send?phone=${phone}&text=${text}` : `whatsapp://send?text=${text}`;
    Linking.canOpenURL(url).then(supported => {
      if (supported) {
        Linking.openURL(url);
      } else {
        Share.share({
          message: `Hey ${balanceItem.memberName}! Your SplitYourTrip balance for ${balanceItem.tripName} is ₹${balanceItem.amountRupees}.`,
        });
      }
    });
  };

  // Process a user message turn through the conversational Copilot
  const handleProcessUserTurn = useCallback(
    async (inputText: string) => {
      const trimmed = inputText.trim();
      if (!trimmed) return;

      // Filter out Whisper ambient silence hallucinations (e.g., "The", "The The", "I'm")
      if (isWhisperHallucination(trimmed)) {
        console.log('[VoiceModal] Ignored ambient silence hallucination');
        setSpeechStatusMessage('Tap mic to speak');
        setSpeechStatusType('info');
        setIsAnalyzing(false);
        setIsListening(false);
        return;
      }

      // Prevent concurrent/overlapping turns
      if (isTurnProcessingRef.current) {
        console.warn('[VoiceModal] Turn is already processing, ignoring duplicate input');
        return;
      }
      isTurnProcessingRef.current = true;
      if (!(await confirmVoiceProcessing())) {
        isTurnProcessingRef.current = false;
        setIsAnalyzing(false);
        setSpeechStatusType('info');
        setSpeechStatusMessage('Cloud AI declined. Add expenses manually using the trip screen.');
        return;
      }

      // 1. Add user message
      const userMsg: CopilotMessage = {
        id: generateUUID(),
        role: 'user',
        content: trimmed,
        timestamp: new Date().toISOString(),
      };
      setMessages(prev => [...prev, userMsg]);
      setTextInput('');
      setSpeechStatusMessage(null);
      setIsListening(false);

      if (!user?.id) {
        setMessages(prev => [
          ...prev,
          {
            id: generateUUID(),
            role: 'assistant',
            content: 'Please log in to your account first to add expenses or manage trips.',
            timestamp: new Date().toISOString(),
          },
        ]);
        setIsAnalyzing(false);
        isTurnProcessingRef.current = false;
        speakAssistantReply('Please log in to your account first.');
        return;
      }

      setIsAnalyzing(true);

      // Build history for Groq
      const historyTurns = messages.map(m => ({
        role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
        content: m.content,
      }));

      try {
        const result = await runVoiceCopilot({
          userPrompt: trimmed,
          history: historyTurns,
          trips,
          tripMembersMap,
          balances,
          currentUserId: user?.id,
          currentUserPhone,
          activeTripId: selectedTripId || defaultTripId,
          friendsSummary,
          userCurrency: await getUserCurrencyPreference(),
          recentExpenses,
          contacts: contactsSummary,
          remoteContacts: contacts.map(c => ({ id: c.id, name: c.name })),
          pendingAction,
          friendContacts: contacts.map(c => ({
            id: c.id,
            name: c.name,
            phoneNumber: c.phoneNumber,
            netBalancePaise: c.netBalancePaise,
            defaultTripId: c.defaultTripId,
          })),
        });

        setIsAnalyzing(false);

        // 2. Add assistant response
        const assistantMsg: CopilotMessage = {
          id: generateUUID(),
          role: 'assistant',
          content: result.reply,
          action: result.action,
          timestamp: new Date().toISOString(),
        };
        setMessages(prev => [...prev, assistantMsg]);

        // 3. Speak assistant reply aloud via TTS (without automatic echo loop)
        speakAssistantReply(result.reply, {
          onDone: () => {
            lastTtsEndTimeRef.current = Date.now();
          },
        });

        // 4. Handle Actions
        if (result.action) {
          if (result.action.status === 'confirmed') {
            if (
              (result.action.type === 'ADD_EXPENSE' || result.action.type === 'CONFIRM_ADD_EXPENSE') &&
              result.action.expense
            ) {
              setPendingAction(null);
              const ok = await executeSubmitExpense(result.action.expense);
              if (ok && (result.action.expense as any).expenseId) {
                const createdExpId = (result.action.expense as any).expenseId;
                setMessages(prev =>
                  prev.map(m =>
                    m.id === assistantMsg.id
                      ? {
                          ...m,
                          action: m.action && m.action.expense
                            ? {
                                ...m.action,
                                expense: {
                                  ...m.action.expense,
                                  expenseId: createdExpId,
                                },
                              }
                            : m.action,
                        }
                      : m
                  )
                );
              }
              if (!ok) {
                const failMsg: CopilotMessage = {
                  id: generateUUID(),
                  role: 'assistant',
                  content: `I had trouble saving the expense to ${result.action.expense.tripName || 'your trip'}. Please try again.`,
                  timestamp: new Date().toISOString(),
                };
                setMessages(prev => [...prev, failMsg]);
                speakAssistantReply('I could not save the expense.');
              }
            } else if (result.action.type === 'UPDATE_EXPENSE' && result.action.updateExpense) {
              setPendingAction(null);
              const ok = await executeUpdateExpense(result.action.updateExpense);
              if (!ok) {
                const failMsg: CopilotMessage = {
                  id: generateUUID(),
                  role: 'assistant',
                  content: `I could not update that expense. Please make sure the expense exists in ${result.action.updateExpense.tripName || 'your trip'}.`,
                  timestamp: new Date().toISOString(),
                };
                setMessages(prev => [...prev, failMsg]);
                speakAssistantReply('I could not update that expense.');
              }
            } else if (result.action.type === 'DELETE_EXPENSE' && result.action.deleteExpense) {
              setPendingAction(null);
              await executeDeleteExpense(result.action.deleteExpense);
            } else if (result.action.type === 'START_CONTACT_SPLIT' && result.action.contactSplit) {
              setPendingAction(null);
              const splitRes = await executeStartContactSplit(result.action.contactSplit);
              if (splitRes?.createdExpense) {
                const ce = splitRes.createdExpense;
                setMessages(prev =>
                  prev.map(m =>
                    m.id === assistantMsg.id
                      ? {
                          ...m,
                          action: {
                            type: 'ADD_EXPENSE',
                            status: 'confirmed',
                            expense: ce as any,
                          },
                        }
                      : m
                  )
                );
              } else if (splitRes?.trip) {
                setMessages(prev =>
                  prev.map(m =>
                    m.id === assistantMsg.id && m.action?.contactSplit
                      ? {
                          ...m,
                          action: {
                            ...m.action,
                            contactSplit: {
                              ...m.action.contactSplit,
                              tripId: splitRes.trip.id,
                            } as any,
                          },
                        }
                      : m
                  )
                );
              }
            } else if (result.action.type === 'MOVE_EXPENSE' && result.action.moveExpense) {
              setPendingAction(null);
              await executeMoveExpense(result.action.moveExpense);
            } else if (result.action.type === 'SETTLE_UP' && result.action.settle) {
              setPendingAction(null);
              const s = result.action.settle;
              try {
                await addExpense({
                  tripId: s.tripId,
                  amountPaise: s.amountPaise,
                  description: `Settlement with ${s.toMemberName || 'Member'}`,
                  category: 'settlement',
                  paidByMemberId: s.fromMemberId,
                  paymentMode: 'cash',
                  splitType: 'exact',
                  participantMemberIds: [s.toMemberId],
                  customSplits: [{ memberId: s.toMemberId, shareAmount: s.amountPaise }],
                  userId: user?.id || 'local_user',
                });
                await useContactsStore.getState().fetchFriendsSummary(user?.id);
                useTripStore.getState().fetchTrips(user?.id);
              } catch (e) {
                console.warn('Voice settle error:', e);
              }
            }
          } else if (
            result.action.status === 'pending_confirmation' ||
            result.action.status === 'needs_clarification'
          ) {
            if (result.action.type === 'CHOOSE_CONTACT' || result.action.status === 'pending_confirmation') {
              setPendingAction(result.action);
            }
          } else if (result.action.type === 'NAVIGATE' && result.action.navigation?.screen) {
            const screen = result.action.navigation.screen;
            setTimeout(() => {
              handleModalClose();
              router.push(screen as any);
            }, 1200);
          }
        }
      } catch (err) {
        setIsAnalyzing(false);
        const errorMsg: CopilotMessage = {
          id: generateUUID(),
          role: 'assistant',
          content: "I had trouble processing that. Tap the mic or type your expense below.",
          timestamp: new Date().toISOString(),
        };
        setMessages(prev => [...prev, errorMsg]);
        speakAssistantReply("I had trouble processing that. Tap the mic or type your expense below.", {
          onDone: () => {
            lastTtsEndTimeRef.current = Date.now();
          },
        });
      } finally {
        isTurnProcessingRef.current = false;
        setIsAnalyzing(false);
      }
    },
    [
      messages,
      trips,
      tripMembersMap,
      balances,
      user?.id,
      currentUserPhone,
      selectedTripId,
      defaultTripId,
      friendsSummary,
      recentExpenses,
      contactsSummary,
      contacts,
      confirmVoiceProcessing,
      pendingAction,
      executeSubmitExpense,
      executeUpdateExpense,
      executeDeleteExpense,
      executeStartContactSplit,
      handleModalClose,
      router,
    ]
  );

  // Automatic Speech Recognition with speech metering & silence suppression
  const startAutomaticListening = useCallback(async () => {
    if (!(await confirmVoiceProcessing())) {
      setSpeechStatusType('info');
      setSpeechStatusMessage('Cloud AI declined. You can add expenses manually.');
      return;
    }
    try {
      // Echo cancellation: Stop any TTS playing
      stopSpeaking();

      // Safely unload any prior recording object before preparing a new one
      if (recordingRef.current) {
        try {
          await recordingRef.current.stopAndUnloadAsync();
        } catch {}
        recordingRef.current = null;
      }

      isStoppingListeningRef.current = false;
      setSpeechStatusMessage('Starting microphone...');
      setSpeechStatusType('info');
      setRecordingSeconds(0);
      hasSpokenRef.current = false;
      speechFrameCountRef.current = 0;
      lastSpokenTimestampRef.current = 0;
      ambientNoiseFloorRef.current = -55;
      setIsSpeaking(false);
      setIsAnalyzing(false);

      // Web Speech API fallback for browser testing
      if (
        Platform.OS === 'web' &&
        typeof window !== 'undefined' &&
        ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window)
      ) {
        try {
          const SpeechClass = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
          const rec = new SpeechClass();
          rec.continuous = true;
          rec.interimResults = false;
          rec.lang = selectedLanguage === 'hi' ? 'hi-IN' : selectedLanguage === 'gu' ? 'gu-IN' : 'en-IN';
          rec.onresult = (e: any) => {
            let fullText = '';
            for (let i = 0; i < e.results.length; i++) {
              fullText += e.results[i][0]?.transcript || '';
            }
            if (fullText.trim()) {
              handleProcessUserTurn(fullText.trim());
            }
          };
          rec.onerror = () => {
            setIsListening(false);
            setIsSpeaking(false);
          };
          rec.onend = () => {
            setIsListening(false);
            setIsSpeaking(false);
          };
          rec.start();
          webRecognitionRef.current = rec;
          return;
        } catch {}
      }

      // Native iOS & Android recording via expo-av
      if (!Audio?.requestPermissionsAsync) {
        setIsListening(false);
        setSpeechStatusMessage('Voice recording not available on this device');
        setSpeechStatusType('error');
        return;
      }

      const perm = await Audio.requestPermissionsAsync();
      if (!perm?.granted) {
        setIsListening(false);
        setSpeechStatusMessage('Microphone permission denied. Please allow microphone access in Settings.');
        setSpeechStatusType('error');
        Alert.alert(
          'Microphone Permission Required',
          'Please allow microphone access in Settings so you can speak to SplitYourTrip AI Copilot.'
        );
        return;
      }

      await Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
        staysActiveInBackground: false,
        shouldDuckAndroid: false,
        playThroughEarpieceAndroid: false,
      });

      // Dedicated mono recording with Phase 2 calibrated VAD & adaptive noise rejection
      const { recording } = await Audio.Recording.createAsync(
        SPEECH_RECORDING_OPTIONS,
        (status: any) => {
          if (!status?.isRecording) return;

          const currentMetering = typeof status.metering === 'number' ? status.metering : -160;
          const duration = status.durationMillis || 0;
          setRecordingSeconds(Math.round(duration / 100) / 10);

          // Phase 2 VAD: Calibrate dynamic ambient baseline during the first 400ms
          if (duration < 400 && currentMetering > -100) {
            ambientNoiseFloorRef.current = Math.max(-65, Math.min(-45, (ambientNoiseFloorRef.current + currentMetering) / 2));
          }

          // Dynamic speech threshold based on room ambient noise floor
          const voiceThreshold = Math.max(-50, Math.min(-34, ambientNoiseFloorRef.current + 8));

          if (currentMetering > voiceThreshold) {
            speechFrameCountRef.current += 1;
            // Require 2 frames (200ms) of sustained vocal energy to confirm real speech
            if (speechFrameCountRef.current >= 2) {
              hasSpokenRef.current = true;
              lastSpokenTimestampRef.current = Date.now();
              setIsSpeaking(true);

              // Live vocal pulse: scale ring dynamically with voice power (-50dB to -10dB)
              const normalizedVol = Math.max(0, Math.min(1, (currentMetering + 50) / 38));
              Animated.spring(pulseRing1, {
                toValue: 1 + normalizedVol * 0.45,
                friction: 6,
                tension: 80,
                useNativeDriver: true,
              }).start();
            }
          } else if (Date.now() - lastSpokenTimestampRef.current > 700) {
            setIsSpeaking(false);
            Animated.spring(pulseRing1, {
              toValue: 1,
              friction: 8,
              useNativeDriver: true,
            }).start();
          }

          // Phase 2 VAD: Snappy & natural silence auto-stop (1.9s of silence after speech)
          // Eliminates the previous awkward 4.2-second freeze and cuts response latency by > 2s
          if (
            hasSpokenRef.current &&
            duration > 1200 &&
            lastSpokenTimestampRef.current > 0 &&
            Date.now() - lastSpokenTimestampRef.current > 1900
          ) {
            if (!isStoppingListeningRef.current) {
              isStoppingListeningRef.current = true;
              stopAutomaticListening();
            }
          }

          // Pure silence guard: if user opened modal / tapped mic but didn't speak for 10 seconds, auto-cancel cleanly
          if (!hasSpokenRef.current && duration > 10000) {
            if (!isStoppingListeningRef.current) {
              isStoppingListeningRef.current = true;
              stopAutomaticListening();
            }
          }

          // Hard safety limit: 30 seconds
          if (duration > 30000) {
            if (!isStoppingListeningRef.current) {
              isStoppingListeningRef.current = true;
              stopAutomaticListening();
            }
          }
        },
        100
      );

      recordingRef.current = recording;
      setIsListening(true);
      const langLabel =
        selectedLanguage === 'auto'
          ? 'Auto'
          : selectedLanguage === 'hi'
          ? 'Hindi'
          : selectedLanguage === 'gu'
          ? 'Gujarati'
          : 'English';
      setSpeechStatusMessage(`Listening (${langLabel})... Speak now`);
      setSpeechStatusType('info');
    } catch (err: any) {
      console.warn('[VoiceModal] Auto listen start error:', err);
      setIsListening(false);
      setIsSpeaking(false);
      setSpeechStatusMessage(`Microphone error: ${err?.message || 'Could not start recording'}`);
      setSpeechStatusType('error');
    }
  }, [handleProcessUserTurn, selectedLanguage, confirmVoiceProcessing]);

  // Stop listening and process audio turn
  const stopAutomaticListening = useCallback(async () => {
    if (!recordingRef.current && !webRecognitionRef.current) {
      setIsListening(false);
      setIsSpeaking(false);
      return;
    }

    setIsListening(false);
    setIsSpeaking(false);
    setRecordingSeconds(0);
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }

    if (webRecognitionRef.current) {
      try {
        webRecognitionRef.current.stop();
      } catch {}
      webRecognitionRef.current = null;
    }

    const rec = recordingRef.current;
    recordingRef.current = null;

    let recordedUri: string | null = null;
    try {
      if (rec) {
        recordedUri = rec.getURI();
        await rec.stopAndUnloadAsync();
      }
      if (Audio) {
        await Audio.setAudioModeAsync({
          allowsRecordingIOS: false,
          playsInSilentModeIOS: true,
        });
      }
    } catch (err) {
      console.warn('[VoiceModal] Error unloading recording:', err);
    }

    if (recordedUri) {
      let fileInfo: any = null;
      try {
        fileInfo = await FileSystem.getInfoAsync(recordedUri);
      } catch {}

      // Discard only if file does not exist or size is tiny (< 300 bytes)
      if (!fileInfo?.exists || ('size' in fileInfo && fileInfo.size < 300)) {
        setIsAnalyzing(false);
        setSpeechStatusType('info');
        setSpeechStatusMessage('Tap mic to speak at your own pace');
        return;
      }

      // Phase 2 VAD: If no speech was detected by audio metering, bypass Whisper API call
      // to eliminate false silence hallucinations and save API latency
      if (!hasSpokenRef.current) {
        setIsAnalyzing(false);
        setSpeechStatusType('info');
        setSpeechStatusMessage('No speech detected. Tap mic to speak.');
        return;
      }

      setIsAnalyzing(true);
      setSpeechStatusType('info');
      setSpeechStatusMessage('Processing your speech with AI...');

      // Closing the assistant or switching accounts discards pending audio locally.
      if (!voiceModalVisibleRef.current || voiceConsentRef.current !== useAuthStore.getState().user?.id) {
        await FileSystem.deleteAsync(recordedUri, { idempotent: true }).catch(() => {});
        setIsAnalyzing(false);
        return;
      }
      const result = await transcribeAudioWithDetails(recordedUri, selectedLanguage, contextNames);
      await FileSystem.deleteAsync(recordedUri, { idempotent: true }).catch(() => {});
      if (result.text && result.text.trim()) {
        const clean = result.text.trim();
        if (isWhisperHallucination(clean)) {
          setIsAnalyzing(false);
          setSpeechStatusType('info');
          setSpeechStatusMessage('Tap mic to speak at your own pace');
          return;
        }
        await handleProcessUserTurn(clean);
      } else {
        setIsAnalyzing(false);
        setSpeechStatusType('info');
        if (result.error === 'NO_API_KEY') {
          setSpeechStatusMessage('No Speech API key configured. You can type below or set a free Groq key.');
        } else if (result.error === 'NETWORK_ERROR') {
          setSpeechStatusMessage('Network connection error. Please check your internet connection.');
        } else {
          setSpeechStatusMessage('No speech detected. Tap the mic to speak.');
        }
      }
    }
  }, [handleProcessUserTurn, selectedLanguage, contextNames]);

  // Automatically initialize mic and start listening when modal opens, stop when closed
  useEffect(() => {
    let autoStartTimer: NodeJS.Timeout | null = null;
    if (visible) {
      if (!hasAutoStartedRef.current && process.env.EXPO_PUBLIC_QA_TEXT_ONLY !== '1') {
        hasAutoStartedRef.current = true;
        // 250ms delay lets the bottom sheet mount and slide up smoothly before engaging audio hardware
        autoStartTimer = setTimeout(() => {
          startAutomaticListening();
        }, 250);
      }
    } else {
      hasAutoStartedRef.current = false;
      voiceConsentRef.current = null;
      voiceConsentPendingRef.current = null;
      stopAutomaticListening();
      stopSpeaking();
    }
    return () => {
      if (autoStartTimer) {
        clearTimeout(autoStartTimer);
      }
    };
  }, [visible, startAutomaticListening, stopAutomaticListening]);

  return (
    <DraggableBottomSheet
      visible={visible}
      onClose={handleModalClose}
      height="88%"
      maxHeight="92%"
      showHandle={true}
      sheetStyle={{
        maxWidth: 640,
        alignSelf: 'center',
        width: '100%',
        paddingHorizontal: moderateScale(16),
      }}
    >
      <View style={{ flex: 1, paddingBottom: Platform.OS === 'android' ? Math.max(insets.bottom, 12) : 0 }}>
          {/* Top Bar Header: AI Copilot Title + Voice Readout Toggle + Close Button */}
          <View style={styles.topBar}>
            <View style={styles.titleRow}>
              <View style={[styles.titleIconBadge, { backgroundColor: colors.primaryLight }]}>
                <Ionicons name="sparkles" size={14} color={colors.primary} />
              </View>
              <Text style={[styles.topBarTitle, { color: colors.text }]}>AI Copilot</Text>
            </View>

            <View style={styles.topBarRightActions}>
              {/* Language Selector Pill (Auto / EN / HI / GU) */}
              <TouchableOpacity
                style={[
                  styles.langTogglePill,
                  {
                    backgroundColor: isDark ? 'rgba(255, 255, 255, 0.08)' : '#F1F5F9',
                    borderColor: isDark ? 'rgba(255, 255, 255, 0.15)' : '#E2E8F0',
                  },
                ]}
                onPress={handleCycleLanguage}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={`Speech language: ${selectedLanguage}. Tap to cycle.`}
              >
                <Ionicons name="language" size={13} color={colors.primary} />
                <Text style={[styles.langToggleText, { color: colors.text }]}>
                  {selectedLanguage === 'auto'
                    ? 'Auto'
                    : selectedLanguage === 'hi'
                    ? 'हिंदी'
                    : selectedLanguage === 'gu'
                    ? 'ગુજરાતી'
                    : 'EN'}
                </Text>
              </TouchableOpacity>

              {/* Speaker Readout Toggle (TTS) */}
              <TouchableOpacity
                style={[
                  styles.ttsTogglePill,
                  {
                    backgroundColor: isTtsActive
                      ? (isDark ? 'rgba(59, 130, 246, 0.18)' : '#DBEAFE')
                      : (isDark ? 'rgba(255, 255, 255, 0.08)' : '#F1F5F9'),
                    borderColor: isTtsActive ? colors.primary : (isDark ? 'rgba(255, 255, 255, 0.15)' : '#E2E8F0'),
                  },
                ]}
                onPress={toggleTts}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={`Voice Readout ${isTtsActive ? 'ON' : 'OFF'}`}
              >
                <Ionicons
                  name={isTtsActive ? 'volume-high' : 'volume-mute-outline'}
                  size={14}
                  color={isTtsActive ? colors.primary : colors.textMuted}
                />
                <Text
                  style={[
                    styles.ttsToggleText,
                    { color: isTtsActive ? colors.primary : colors.textSecondary },
                  ]}
                >
                  {isTtsActive ? (isSmall ? 'ON' : 'Voice ON') : (isSmall ? 'Muted' : 'Muted')}
                </Text>
              </TouchableOpacity>

              {/* Close Button */}
              <TouchableOpacity
                style={[
                  styles.closeIconBtn,
                  { backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : '#F1F5F9' },
                ]}
                onPress={handleModalClose}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
          </View>

          {/* Conversation Chat Feed */}
          <ScrollView
            ref={scrollViewRef}
            style={styles.chatScrollView}
            contentContainerStyle={styles.chatScrollContent}
            showsVerticalScrollIndicator={true}
            keyboardShouldPersistTaps="handled"
          >
            {messages.map((item, index) => {
              const isAssistant = item.role === 'assistant';
              return (
                <View
                  key={item.id || index}
                  style={[
                    styles.messageRow,
                    isAssistant ? styles.messageRowAssistant : styles.messageRowUser,
                  ]}
                >
                  {isAssistant && (
                    <View style={[styles.avatarBadge, { backgroundColor: colors.primaryLight }]}>
                      <Ionicons name="sparkles" size={13} color={colors.primary} />
                    </View>
                  )}

                  <View
                    style={[
                      styles.bubbleContainer,
                      isAssistant
                        ? [
                            styles.bubbleAssistant,
                            {
                              backgroundColor: isDark ? colors.card : '#F1F5F9',
                              borderColor: isDark ? colors.border : '#E2E8F0',
                            },
                          ]
                        : [
                            styles.bubbleUser,
                            { backgroundColor: colors.primary },
                          ],
                    ]}
                  >
                    <Text
                      style={[
                        styles.bubbleText,
                        { color: isAssistant ? colors.text : (colors.textOnSilver || '#B5504F') },
                        isSmall && { fontSize: scaleFont(13) },
                      ]}
                    >
                      {item.content}
                    </Text>

                    {/* Action Card inside Assistant Bubble */}
                    {/* 1. ADD_EXPENSE & CONFIRM_ADD_EXPENSE Action Card */}
                    {isAssistant && (item.action?.type === 'ADD_EXPENSE' || item.action?.type === 'CONFIRM_ADD_EXPENSE') && item.action?.expense && (
                      (() => {
                        const exp = item.action.expense;
                        const targetTripId = exp.tripId;
                        const tripMembers = (targetTripId && tripMembersMap[targetTripId]) || rawMembers || [];
                        const activePayerId = exp.paidByMemberId;
                        const participantIds = exp.participantMemberIds || [];
                        const splitCount = participantIds.length;
                        const perPersonPaise = splitCount > 0 ? Math.round(exp.amountPaise / splitCount) : exp.amountPaise;
                        const perPersonRupees = Math.round(perPersonPaise / 100).toString();
                        const isPending = item.action.status === 'pending_confirmation';
                        const isConfirmed = item.action.status === 'confirmed';
                        const isUndone = Boolean((item.action as any)?.undone || (item.action.status as any) === 'cancelled');
                        const isEditingThisCard = editingMessageId === item.id;
                        const availableCategories = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];

                        return (
                          <View
                            style={[
                              styles.actionCard,
                              {
                                borderColor: isUndone
                                  ? colors.border
                                  : isConfirmed
                                  ? '#10B981'
                                  : colors.primary,
                                backgroundColor: isDark ? colors.background : '#FFFFFF',
                                opacity: isUndone ? 0.72 : 1,
                              },
                            ]}
                          >
                            {/* Card Header */}
                            <View style={styles.actionCardHeader}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <View
                                  style={[
                                    styles.titleIconBadge,
                                    {
                                      backgroundColor: isUndone
                                        ? colors.inputBackground
                                        : isConfirmed
                                        ? 'rgba(16, 185, 129, 0.15)'
                                        : colors.primaryLight,
                                    },
                                  ]}
                                >
                                  <Ionicons
                                    name={
                                      isUndone
                                        ? 'close-circle-outline'
                                        : isConfirmed
                                        ? 'checkmark-circle'
                                        : 'receipt-outline'
                                    }
                                    size={14}
                                    color={isUndone ? colors.textMuted : isConfirmed ? '#10B981' : colors.primary}
                                  />
                                </View>
                                <Text
                                  style={[
                                    styles.actionCardTitle,
                                    { color: isUndone ? colors.textMuted : isConfirmed ? '#10B981' : colors.primary },
                                  ]}
                                >
                                  {isUndone
                                    ? 'Removed Expense'
                                    : isEditingThisCard
                                    ? 'Editing Expense'
                                    : isConfirmed
                                    ? 'Added Expense'
                                    : 'Confirm Expense'}
                                </Text>
                              </View>
                              <Text
                                style={[
                                  styles.actionCardAmount,
                                  {
                                    color: isUndone ? colors.textMuted : isConfirmed ? '#10B981' : colors.primary,
                                    textDecorationLine: isUndone ? 'line-through' : 'none',
                                  },
                                ]}
                                numberOfLines={1}
                                adjustsFontSizeToFit={true}
                                minimumFontScale={0.72}
                              >
                                ₹{isEditingThisCard ? editAmountText || exp.amountRupees : exp.amountRupees}
                              </Text>
                            </View>

                            {isEditingThisCard ? (
                              <View style={[styles.inlineEditBox, { borderColor: colors.border, backgroundColor: isDark ? colors.card : '#F8FAFC' }]}>
                                <View style={styles.inlineEditField}>
                                  <Text style={[styles.inlineEditLabel, { color: colors.textSecondary }]}>Amount (₹)</Text>
                                  <TextInput
                                    style={[
                                      styles.inlineEditInput,
                                      { backgroundColor: isDark ? colors.background : '#FFFFFF', borderColor: colors.border, color: colors.text },
                                    ]}
                                    value={editAmountText}
                                    onChangeText={setEditAmountText}
                                    keyboardType="numeric"
                                    placeholder="0"
                                    placeholderTextColor={colors.textMuted}
                                  />
                                </View>
                                <View style={styles.inlineEditField}>
                                  <Text style={[styles.inlineEditLabel, { color: colors.textSecondary }]}>Description</Text>
                                  <TextInput
                                    style={[
                                      styles.inlineEditInput,
                                      { backgroundColor: isDark ? colors.background : '#FFFFFF', borderColor: colors.border, color: colors.text },
                                    ]}
                                    value={editDescText}
                                    onChangeText={setEditDescText}
                                    placeholder="What was this for?"
                                    placeholderTextColor={colors.textMuted}
                                  />
                                </View>
                              </View>
                            ) : (
                              <Text style={[styles.actionCardDesc, { color: colors.text }]}>
                                {exp.description}
                              </Text>
                            )}

                            {/* Section 1: Who Paid? (Interactive Payer Selection) */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="wallet-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  WHO PAID?
                                </Text>
                                <Text style={[styles.cardSectionSubtitle, { color: colors.textMuted }]}>
                                  (tap to change payer)
                                </Text>
                              </View>
                              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                {tripMembers.map(m => {
                                  const isSelected = m.id === activePayerId || (m.display_name === exp.paidByMemberName);
                                  return (
                                    <TouchableOpacity
                                      key={m.id}
                                      style={[
                                        styles.memberChip,
                                        isSelected
                                          ? [styles.memberChipActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                          : [styles.memberChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                      ]}
                                      onPress={() => handleCardPayerChange(item.id, m.id)}
                                      activeOpacity={0.7}
                                    >
                                      <View
                                        style={[
                                          styles.chipAvatarCircle,
                                          { backgroundColor: isSelected ? 'rgba(255,255,255,0.25)' : colors.primaryLight },
                                        ]}
                                      >
                                        <Text style={[styles.chipAvatarText, { color: isSelected ? '#FFFFFF' : colors.primary }]}>
                                          {(m.display_name || 'U').charAt(0).toUpperCase()}
                                        </Text>
                                      </View>
                                      <Text
                                        style={[
                                          styles.memberChipText,
                                          { color: isSelected ? (colors.textOnSilver || '#B5504F') : colors.text },
                                        ]}
                                        numberOfLines={1}
                                      >
                                        {m.display_name}
                                      </Text>
                                      {isSelected && (
                                        <Ionicons name="checkmark-circle" size={13} color={colors.textOnSilver || '#B5504F'} />
                                      )}
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            </View>

                            {/* Section 2: Split With (Interactive Participant Selection) */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="people-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  SPLIT WITH
                                </Text>
                                <View style={[styles.perPersonPill, { backgroundColor: isDark ? 'rgba(16, 185, 129, 0.16)' : '#ECFDF5' }]}>
                                  <Text style={styles.perPersonPillText} numberOfLines={1}>
                                    ₹{perPersonRupees}/person ({splitCount})
                                  </Text>
                                </View>
                              </View>

                              {/* Quick Presets (All / 50-50) */}
                              <View style={styles.quickPresetsRow}>
                                <TouchableOpacity
                                  style={[
                                    styles.presetPill,
                                    exp.splitAll
                                      ? [styles.presetPillActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                      : [styles.presetPillInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                  ]}
                                  onPress={() => handleCardSplitAllToggle(item.id)}
                                  activeOpacity={0.7}
                                >
                                  <Ionicons
                                    name="people"
                                    size={12}
                                    color={exp.splitAll ? (colors.textOnSilver || '#B5504F') : colors.textSecondary}
                                  />
                                  <Text
                                    style={[
                                      styles.presetPillText,
                                      { color: exp.splitAll ? (colors.textOnSilver || '#B5504F') : colors.textSecondary },
                                    ]}
                                  >
                                    All ({tripMembers.length})
                                  </Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                  style={[
                                    styles.presetPill,
                                    !exp.splitAll && splitCount === 2
                                      ? [styles.presetPillActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                      : [styles.presetPillInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                  ]}
                                  onPress={() => handleCard5050Toggle(item.id)}
                                  activeOpacity={0.7}
                                >
                                  <Ionicons
                                    name="git-compare-outline"
                                    size={12}
                                    color={!exp.splitAll && splitCount === 2 ? (colors.textOnSilver || '#B5504F') : colors.textSecondary}
                                  />
                                  <Text
                                    style={[
                                      styles.presetPillText,
                                      { color: !exp.splitAll && splitCount === 2 ? (colors.textOnSilver || '#B5504F') : colors.textSecondary },
                                    ]}
                                  >
                                    50-50
                                  </Text>
                                </TouchableOpacity>
                              </View>

                              {/* Participant Chips */}
                              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                {tripMembers.map(m => {
                                  const isIncluded = participantIds.includes(m.id);
                                  return (
                                    <TouchableOpacity
                                      key={m.id}
                                      style={[
                                        styles.participantChip,
                                        isIncluded
                                          ? [styles.participantChipActive, { backgroundColor: isDark ? 'rgba(16, 185, 129, 0.16)' : '#ECFDF5', borderColor: '#10B981' }]
                                          : [styles.participantChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                      ]}
                                      onPress={() => handleCardParticipantToggle(item.id, m.id)}
                                      activeOpacity={0.7}
                                    >
                                      <Ionicons
                                        name={isIncluded ? 'checkbox' : 'square-outline'}
                                        size={14}
                                        color={isIncluded ? '#10B981' : colors.textSecondary}
                                      />
                                      <Text
                                        style={[
                                          styles.participantChipText,
                                          { color: isIncluded ? (isDark ? '#34D399' : '#065F46') : colors.textSecondary },
                                        ]}
                                        numberOfLines={1}
                                      >
                                        {m.display_name}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            </View>

                            {/* Section 3: Trip Selector (if user has > 1 trip) */}
                            {trips.length > 1 && (
                              <View style={styles.cardSectionBlock}>
                                <View style={styles.cardSectionHeader}>
                                  <Ionicons name="location-outline" size={12} color={colors.textSecondary} />
                                  <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                    TRIP
                                  </Text>
                                </View>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                  {trips.slice(0, 8).map(tr => {
                                    const isCurrent = tr.id === exp.tripId;
                                    return (
                                      <TouchableOpacity
                                        key={tr.id}
                                        style={[
                                          styles.tagChip,
                                          isCurrent
                                            ? [styles.tagChipActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                            : [styles.tagChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                        ]}
                                        onPress={() => handleCardTripChange(item.id, tr.id)}
                                        activeOpacity={0.7}
                                      >
                                        <Text
                                          style={[
                                            styles.tagChipText,
                                            { color: isCurrent ? (colors.textOnSilver || '#B5504F') : colors.text },
                                          ]}
                                          numberOfLines={1}
                                        >
                                          {tr.name}
                                        </Text>
                                      </TouchableOpacity>
                                    );
                                  })}
                                </ScrollView>
                              </View>
                            )}

                            {/* Section 4: Category Selector */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="pricetag-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  CATEGORY
                                </Text>
                              </View>
                              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                {availableCategories.map(cat => {
                                  const isCurrent = (exp.category || '').toLowerCase() === cat.toLowerCase();
                                  return (
                                    <TouchableOpacity
                                      key={cat}
                                      style={[
                                        styles.tagChip,
                                        isCurrent
                                          ? [styles.tagChipActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                          : [styles.tagChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                      ]}
                                      onPress={() => handleCardCategoryChange(item.id, cat)}
                                      activeOpacity={0.7}
                                    >
                                      <Text
                                        style={[
                                          styles.tagChipText,
                                          { color: isCurrent ? (colors.textOnSilver || '#B5504F') : colors.text },
                                        ]}
                                      >
                                        {cat}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            </View>

                            {/* Section 5: Payment Mode Selector */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="card-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  MODE
                                </Text>
                              </View>
                              <View style={styles.paymentModeRow}>
                                <TouchableOpacity
                                  style={[
                                    styles.modePill,
                                    exp.paymentMode === 'upi'
                                      ? [styles.modePillActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                      : [styles.modePillInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                  ]}
                                  onPress={() => handleCardPaymentModeChange(item.id, 'upi')}
                                  activeOpacity={0.7}
                                >
                                  <Ionicons
                                    name="flash-outline"
                                    size={12}
                                    color={exp.paymentMode === 'upi' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary}
                                  />
                                  <Text
                                    style={[
                                      styles.modePillText,
                                      { color: exp.paymentMode === 'upi' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary },
                                    ]}
                                  >
                                    UPI
                                  </Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                  style={[
                                    styles.modePill,
                                    exp.paymentMode === 'cash'
                                      ? [styles.modePillActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                      : [styles.modePillInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                  ]}
                                  onPress={() => handleCardPaymentModeChange(item.id, 'cash')}
                                  activeOpacity={0.7}
                                >
                                  <Ionicons
                                    name="cash-outline"
                                    size={12}
                                    color={exp.paymentMode === 'cash' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary}
                                  />
                                  <Text
                                    style={[
                                      styles.modePillText,
                                      { color: exp.paymentMode === 'cash' ? (colors.textOnSilver || '#B5504F') : colors.textSecondary },
                                    ]}
                                  >
                                    Cash
                                  </Text>
                                </TouchableOpacity>
                              </View>
                            </View>

                            {/* Footer Buttons */}
                            {isPending ? (
                              <View style={styles.actionCardButtonsRow}>
                                <TouchableOpacity
                                  style={[styles.confirmBtn, { backgroundColor: '#10B981' }]}
                                  onPress={async () => {
                                    if (exp && !isExecutingAction) {
                                      if (item.action) item.action.status = 'confirmed';
                                      setPendingAction(null);
                                      const ok = await executeSubmitExpense(exp);
                                      if (ok) {
                                        setMessages(prev => [
                                          ...prev,
                                          {
                                            id: generateUUID(),
                                            role: 'assistant',
                                            content: `Confirmed! ₹${exp.amountRupees} for ${exp.description} saved to ${exp.tripName || 'your trip'}.`,
                                            timestamp: new Date().toISOString(),
                                          },
                                        ]);
                                        speakAssistantReply(`Confirmed! Saved to your trip.`);
                                      }
                                    }
                                  }}
                                  activeOpacity={0.8}
                                  disabled={isExecutingAction}
                                >
                                  {isExecutingAction ? (
                                    <ActivityIndicator size="small" color="#FFFFFF" />
                                  ) : (
                                    <>
                                      <Ionicons name="checkmark" size={15} color="#FFFFFF" />
                                      <Text style={styles.confirmBtnText}>
                                        Confirm & Add ₹{exp.amountRupees}
                                      </Text>
                                    </>
                                  )}
                                </TouchableOpacity>

                                <TouchableOpacity
                                  style={[styles.cancelBtn, { borderColor: '#EF4444' }]}
                                  onPress={() => {
                                    if (item.action) item.action.status = 'info_only';
                                    setPendingAction(null);
                                    setMessages(prev => [
                                      ...prev,
                                      {
                                        id: generateUUID(),
                                        role: 'assistant',
                                        content: 'Cancelled. Let me know if you would like to change the amount or details.',
                                        timestamp: new Date().toISOString(),
                                      },
                                    ]);
                                    speakAssistantReply('Cancelled.');
                                  }}
                                  activeOpacity={0.8}
                                  disabled={isExecutingAction}
                                >
                                  <Text style={styles.cancelBtnText}>Cancel</Text>
                                </TouchableOpacity>
                              </View>
                            ) : isUndone ? (
                              <View style={[styles.confirmedBadgeRow, { backgroundColor: isDark ? colors.card : '#F1F5F9' }]}>
                                <Ionicons name="arrow-undo" size={14} color={colors.textMuted} />
                                <Text style={[styles.confirmedBadgeText, { color: colors.textMuted }]}>
                                  Undone · Removed from {exp.tripName || 'Trip'}
                                </Text>
                              </View>
                            ) : isEditingThisCard ? (
                              <View style={styles.actionCardButtonsRow}>
                                <TouchableOpacity
                                  style={[styles.confirmBtn, { backgroundColor: '#10B981' }]}
                                  onPress={() => handleSaveInlineEdit(item.id)}
                                  activeOpacity={0.8}
                                  disabled={isExecutingAction}
                                >
                                  {isExecutingAction ? (
                                    <ActivityIndicator size="small" color="#FFFFFF" />
                                  ) : (
                                    <>
                                      <Ionicons name="checkmark" size={15} color="#FFFFFF" />
                                      <Text style={styles.confirmBtnText}>Save Changes</Text>
                                    </>
                                  )}
                                </TouchableOpacity>

                                <TouchableOpacity
                                  style={[styles.cancelBtn, { borderColor: colors.border }]}
                                  onPress={() => setEditingMessageId(null)}
                                  activeOpacity={0.8}
                                  disabled={isExecutingAction}
                                >
                                  <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>Cancel</Text>
                                </TouchableOpacity>
                              </View>
                            ) : (
                              <View style={styles.confirmedCardFooter}>
                                <View style={styles.confirmedBadgeRow}>
                                  <Ionicons name="checkmark-circle" size={14} color="#10B981" />
                                  <Text style={styles.confirmedBadgeText}>
                                    Saved to {exp.tripName || 'Trip'} (Paid by {exp.paidByMemberName || 'You'})
                                  </Text>
                                </View>

                                <View style={styles.confirmedActionsRow}>
                                  <TouchableOpacity
                                    style={[
                                      styles.confirmedActionBtn,
                                      {
                                        borderColor: colors.primary,
                                        backgroundColor: colors.primaryLight,
                                      },
                                    ]}
                                    onPress={() => {
                                      setSelectedExpenseToChange({
                                        fromTripId: exp.tripId || '',
                                        expenseId:
                                          (exp as any)?.expenseId ||
                                          recentExpenses.find(e => e.tripId === exp.tripId)?.id ||
                                          '',
                                        amountRupees: exp.amountRupees,
                                        description: exp.description,
                                      });
                                      setShowChangeEntityModal(true);
                                    }}
                                    activeOpacity={0.8}
                                    disabled={isExecutingAction}
                                  >
                                    <Ionicons name="swap-horizontal" size={13} color={colors.primary} />
                                    <Text style={[styles.confirmedActionBtnText, { color: colors.primary }]}>
                                      Change Person
                                    </Text>
                                  </TouchableOpacity>

                                  <TouchableOpacity
                                    style={[styles.confirmedActionBtn, { borderColor: colors.border }]}
                                    onPress={() => {
                                      setEditingMessageId(item.id);
                                      setEditAmountText(
                                        exp.amountRupees ||
                                          (exp.amountPaise ? Math.round(exp.amountPaise / 100).toString() : '')
                                      );
                                      setEditDescText(exp.description || '');
                                    }}
                                    activeOpacity={0.8}
                                    disabled={isExecutingAction}
                                  >
                                    <Ionicons name="pencil-outline" size={13} color={colors.textSecondary} />
                                    <Text style={[styles.confirmedActionBtnText, { color: colors.textSecondary }]}>
                                      Edit
                                    </Text>
                                  </TouchableOpacity>

                                  <TouchableOpacity
                                    style={[
                                      styles.confirmedActionBtn,
                                      {
                                        borderColor: isDark ? '#7F1D1D' : '#FEE2E2',
                                        backgroundColor: isDark ? 'rgba(239, 68, 68, 0.12)' : '#FEF2F2',
                                      },
                                    ]}
                                    onPress={() => {
                                      const tId = exp.tripId || selectedTripId || defaultTripId || trips[0]?.id;
                                      const storeExpenses = useTripStore.getState().expenses;
                                      const eId =
                                        (exp as any)?.expenseId ||
                                        recentExpenses.find(e => e.tripId === tId)?.id ||
                                        storeExpenses.find(e => e.trip_id === tId && Math.abs(e.amount - (exp.amountPaise || 0)) < 100)?.id ||
                                        storeExpenses.find(e => e.trip_id === tId)?.id;
                                      const amtText =
                                        exp.amountRupees ||
                                        (exp.amountPaise ? Math.round(exp.amountPaise / 100).toString() : '');
                                      if (tId && eId) {
                                        handleUndoExpense(tId, eId, item.id, amtText);
                                      } else {
                                        Alert.alert(
                                          'Cannot Locate Expense',
                                          'This expense could not be located in local memory to undo. You can delete or edit it directly from the trip screen.',
                                          [{ text: 'OK' }]
                                        );
                                      }
                                    }}
                                    activeOpacity={0.8}
                                    disabled={isExecutingAction}
                                  >
                                    <Ionicons name="arrow-undo-outline" size={13} color={colors.danger} />
                                    <Text style={[styles.confirmedActionBtnText, { color: colors.danger }]}>
                                      Undo
                                    </Text>
                                  </TouchableOpacity>
                                </View>
                              </View>
                            )}
                          </View>
                        );
                      })()
                    )}

                    {/* 2. UPDATE_EXPENSE Action Card */}
                    {isAssistant && item.action?.type === 'UPDATE_EXPENSE' && item.action.updateExpense && (
                      (() => {
                        const upd = item.action.updateExpense;
                        const targetTripId = upd.tripId;
                        const tripMembers = (targetTripId && tripMembersMap[targetTripId]) || rawMembers || [];
                        const activePayerId = upd.paidByMemberId;
                        const participantIds = upd.participantMemberIds || [];
                        const splitCount = participantIds.length;
                        const perPersonRupees =
                          splitCount > 0
                            ? Math.round((upd.amountPaise || 0) / splitCount / 100).toString()
                            : upd.amountRupees || '0';
                        const isPending = item.action.status === 'pending_confirmation';
                        const availableCategories = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];

                        return (
                          <View
                            style={[
                              styles.actionCard,
                              {
                                borderColor: item.action.status === 'confirmed' ? '#3B82F6' : '#F59E0B',
                                backgroundColor: isDark ? colors.background : '#FFFFFF',
                              },
                            ]}
                          >
                            <View style={styles.actionCardHeader}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <View style={[styles.titleIconBadge, { backgroundColor: isDark ? 'rgba(59, 130, 246, 0.2)' : '#DBEAFE' }]}>
                                  <Ionicons name="create-outline" size={13} color="#3B82F6" />
                                </View>
                                <Text style={[styles.actionCardTitle, { color: '#3B82F6' }]}>
                                  {item.action.status === 'confirmed' ? 'Updated Expense' : 'Confirm Update Expense'}
                                </Text>
                              </View>
                              <Text
                                style={[styles.actionCardAmount, { color: '#3B82F6' }]}
                                numberOfLines={1}
                                adjustsFontSizeToFit={true}
                                minimumFontScale={0.72}
                              >
                                ₹{upd.amountRupees}
                              </Text>
                            </View>

                            <Text style={[styles.actionCardDesc, { color: colors.text }]}>
                              {upd.description}
                            </Text>

                            {/* Section 1: Who Paid? */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="wallet-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  WHO PAID?
                                </Text>
                              </View>
                              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                {tripMembers.map(m => {
                                  const isSelected = m.id === activePayerId;
                                  return (
                                    <TouchableOpacity
                                      key={m.id}
                                      style={[
                                        styles.memberChip,
                                        isSelected
                                          ? [styles.memberChipActive, { backgroundColor: '#3B82F6', borderColor: '#3B82F6' }]
                                          : [styles.memberChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                      ]}
                                      onPress={() => handleCardPayerChange(item.id, m.id)}
                                      activeOpacity={0.7}
                                    >
                                      <Text
                                        style={[
                                          styles.memberChipText,
                                          { color: isSelected ? '#FFFFFF' : colors.text },
                                        ]}
                                        numberOfLines={1}
                                      >
                                        {m.display_name}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            </View>

                            {/* Section 2: Split With */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="people-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  SPLIT WITH ({splitCount} members - ₹{perPersonRupees}/ea)
                                </Text>
                              </View>
                              <View style={styles.quickPresetsRow}>
                                <TouchableOpacity
                                  style={[
                                    styles.presetPill,
                                    upd.splitAll
                                      ? [styles.presetPillActive, { backgroundColor: '#3B82F6', borderColor: '#3B82F6' }]
                                      : [styles.presetPillInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                  ]}
                                  onPress={() => handleCardSplitAllToggle(item.id)}
                                  activeOpacity={0.7}
                                >
                                  <Text style={[styles.presetPillText, { color: upd.splitAll ? '#FFFFFF' : colors.textSecondary }]}>
                                    All ({tripMembers.length})
                                  </Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                  style={[
                                    styles.presetPill,
                                    !upd.splitAll && splitCount === 2
                                      ? [styles.presetPillActive, { backgroundColor: '#3B82F6', borderColor: '#3B82F6' }]
                                      : [styles.presetPillInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                  ]}
                                  onPress={() => handleCard5050Toggle(item.id)}
                                  activeOpacity={0.7}
                                >
                                  <Text style={[styles.presetPillText, { color: !upd.splitAll && splitCount === 2 ? '#FFFFFF' : colors.textSecondary }]}>
                                    50-50
                                  </Text>
                                </TouchableOpacity>
                              </View>
                              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                {tripMembers.map(m => {
                                  const isIncluded = participantIds.includes(m.id);
                                  return (
                                    <TouchableOpacity
                                      key={m.id}
                                      style={[
                                        styles.participantChip,
                                        isIncluded
                                          ? [styles.participantChipActive, { backgroundColor: isDark ? 'rgba(59, 130, 246, 0.2)' : '#EFF6FF', borderColor: '#3B82F6' }]
                                          : [styles.participantChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                      ]}
                                      onPress={() => handleCardParticipantToggle(item.id, m.id)}
                                      activeOpacity={0.7}
                                    >
                                      <Ionicons
                                        name={isIncluded ? 'checkbox' : 'square-outline'}
                                        size={14}
                                        color={isIncluded ? '#3B82F6' : colors.textSecondary}
                                      />
                                      <Text style={[styles.participantChipText, { color: isIncluded ? '#3B82F6' : colors.textSecondary }]} numberOfLines={1}>
                                        {m.display_name}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            </View>

                            {/* Section 3: Category */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="pricetag-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  CATEGORY
                                </Text>
                              </View>
                              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                {availableCategories.map(cat => {
                                  const isCurrent = (upd.category || '').toLowerCase() === cat.toLowerCase();
                                  return (
                                    <TouchableOpacity
                                      key={cat}
                                      style={[
                                        styles.tagChip,
                                        isCurrent
                                          ? [styles.tagChipActive, { backgroundColor: '#3B82F6', borderColor: '#3B82F6' }]
                                          : [styles.tagChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                      ]}
                                      onPress={() => handleCardCategoryChange(item.id, cat)}
                                      activeOpacity={0.7}
                                    >
                                      <Text style={[styles.tagChipText, { color: isCurrent ? '#FFFFFF' : colors.text }]}>
                                        {cat}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            </View>

                            {isPending ? (
                              <View style={styles.actionCardButtonsRow}>
                                <TouchableOpacity
                                  style={[styles.confirmBtn, { backgroundColor: '#3B82F6' }]}
                                  onPress={async () => {
                                    if (upd && !isExecutingAction) {
                                      if (item.action) item.action.status = 'confirmed';
                                      setPendingAction(null);
                                      const ok = await executeUpdateExpense(upd);
                                      if (ok) {
                                        setMessages(prev => [
                                          ...prev,
                                          {
                                            id: generateUUID(),
                                            role: 'assistant',
                                            content: `Updated! The ${upd.description} expense in ${upd.tripName || 'your trip'} was updated.`,
                                            timestamp: new Date().toISOString(),
                                          },
                                        ]);
                                        speakAssistantReply(`Updated the ${upd.description} expense.`);
                                      }
                                    }
                                  }}
                                  activeOpacity={0.8}
                                  disabled={isExecutingAction}
                                >
                                  {isExecutingAction ? (
                                    <ActivityIndicator size="small" color="#FFFFFF" />
                                  ) : (
                                    <>
                                      <Ionicons name="checkmark" size={15} color="#FFFFFF" />
                                      <Text style={styles.confirmBtnText}>Confirm Update</Text>
                                    </>
                                  )}
                                </TouchableOpacity>

                                <TouchableOpacity
                                  style={[styles.cancelBtn, { borderColor: colors.border }]}
                                  onPress={() => {
                                    if (item.action) item.action.status = 'info_only';
                                    setPendingAction(null);
                                    setMessages(prev => [
                                      ...prev,
                                      {
                                        id: generateUUID(),
                                        role: 'assistant',
                                        content: 'Update cancelled. The expense was kept unchanged.',
                                        timestamp: new Date().toISOString(),
                                      },
                                    ]);
                                    speakAssistantReply('Cancelled.');
                                  }}
                                  activeOpacity={0.8}
                                  disabled={isExecutingAction}
                                >
                                  <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>Keep Original</Text>
                                </TouchableOpacity>
                              </View>
                            ) : (
                              <View style={styles.confirmedBadgeRow}>
                                <Ionicons name="checkmark-circle" size={15} color="#3B82F6" />
                                <Text style={[styles.confirmedBadgeText, { color: '#3B82F6' }]}>Updated in Trip</Text>
                              </View>
                            )}
                          </View>
                        );
                      })()
                    )}

                    {/* 3. Delete Expense Action Card */}
                    {isAssistant && item.action?.type === 'DELETE_EXPENSE' && item.action.deleteExpense && (
                      <View
                        style={[
                          styles.actionCard,
                          {
                            borderColor: item.action.status === 'confirmed' ? '#EF4444' : '#F59E0B',
                            backgroundColor: isDark ? colors.background : '#FFFFFF',
                          },
                        ]}
                      >
                        <View style={styles.actionCardHeader}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <View style={[styles.titleIconBadge, { backgroundColor: isDark ? 'rgba(239, 68, 68, 0.2)' : '#FEE2E2' }]}>
                              <Ionicons name="trash-outline" size={13} color="#EF4444" />
                            </View>
                            <Text style={[styles.actionCardTitle, { color: '#EF4444' }]}>
                              {item.action.status === 'confirmed' ? 'Deleted Expense' : 'Confirm Delete Expense'}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.actionCardAmount,
                              {
                                color: '#EF4444',
                                textDecorationLine: item.action.status === 'confirmed' ? 'line-through' : 'none',
                              },
                            ]}
                            numberOfLines={1}
                            adjustsFontSizeToFit={true}
                            minimumFontScale={0.72}
                          >
                            ₹{item.action.deleteExpense.amountRupees}
                          </Text>
                        </View>

                        <Text style={[styles.actionCardDesc, { color: colors.text }]}>
                          {item.action.deleteExpense.description}
                        </Text>

                        {/* Detail tags */}
                        <View style={styles.actionTagsRow}>
                          {Boolean(item.action.deleteExpense.tripName) && (
                            <View style={[styles.actionTagPill, { backgroundColor: isDark ? colors.card : '#F1F5F9' }]}>
                              <Ionicons name="location-outline" size={11} color={colors.primary} />
                              <Text style={[styles.actionTagText, { color: colors.text }]} numberOfLines={1}>
                                {item.action.deleteExpense.tripName}
                              </Text>
                            </View>
                          )}
                        </View>

                        {/* Danger notice */}
                        <View style={[styles.deleteWarningBox, { backgroundColor: isDark ? 'rgba(239, 68, 68, 0.12)' : '#FEF2F2', borderColor: isDark ? '#7F1D1D' : '#FEE2E2' }]}>
                          <Ionicons name="warning-outline" size={14} color="#EF4444" />
                          <Text style={[styles.deleteWarningText, { color: isDark ? '#FCA5A5' : '#991B1B' }]}>
                            This expense will be permanently deleted from {item.action.deleteExpense.tripName || 'your trip'}.
                          </Text>
                        </View>

                        {item.action.status === 'pending_confirmation' ? (
                          <View style={styles.actionCardButtonsRow}>
                            <TouchableOpacity
                              style={[styles.confirmBtn, { backgroundColor: '#EF4444' }]}
                              onPress={async () => {
                                const delPayload = item.action?.deleteExpense;
                                if (delPayload && !isExecutingAction) {
                                  if (item.action) item.action.status = 'confirmed';
                                  setPendingAction(null);
                                  const ok = await executeDeleteExpense(delPayload);
                                  if (ok) {
                                    setMessages(prev => [
                                      ...prev,
                                      {
                                        id: generateUUID(),
                                        role: 'assistant',
                                        content: `Deleted the ₹${delPayload.amountRupees} ${delPayload.description} expense.`,
                                        timestamp: new Date().toISOString(),
                                      },
                                    ]);
                                    speakAssistantReply(`Deleted the ${delPayload.description} expense.`);
                                  }
                                }
                              }}
                              activeOpacity={0.8}
                              disabled={isExecutingAction}
                            >
                              {isExecutingAction ? (
                                <ActivityIndicator size="small" color="#FFFFFF" />
                              ) : (
                                <>
                                  <Ionicons name="trash-outline" size={15} color="#FFFFFF" />
                                  <Text style={styles.confirmBtnText}>Confirm Delete</Text>
                                </>
                              )}
                            </TouchableOpacity>

                            <TouchableOpacity
                              style={[styles.cancelBtn, { borderColor: colors.border }]}
                              onPress={() => {
                                if (item.action) item.action.status = 'info_only';
                                setPendingAction(null);
                                setMessages(prev => [
                                  ...prev,
                                  {
                                    id: generateUUID(),
                                    role: 'assistant',
                                    content: 'Deletion cancelled. The expense was kept.',
                                    timestamp: new Date().toISOString(),
                                  },
                                ]);
                                speakAssistantReply('Cancelled.');
                              }}
                              activeOpacity={0.8}
                              disabled={isExecutingAction}
                            >
                              <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>Keep</Text>
                            </TouchableOpacity>
                          </View>
                        ) : (
                          <View style={styles.confirmedBadgeRow}>
                            <Ionicons name="trash" size={15} color="#EF4444" />
                            <Text style={[styles.confirmedBadgeText, { color: '#EF4444' }]}>Deleted from Trip</Text>
                          </View>
                        )}
                      </View>
                    )}

                    {/* 4. SETTLE_UP Action Card */}
                    {isAssistant && item.action?.type === 'SETTLE_UP' && item.action.settle && (
                      (() => {
                        const s = item.action.settle;
                        const targetTripId = s.tripId;
                        const tripMembers = (targetTripId && tripMembersMap[targetTripId]) || rawMembers || [];
                        const fromMember = tripMembers.find(m => m.id === s.fromMemberId);
                        const toMember = tripMembers.find(m => m.id === s.toMemberId);
                        const fromName = fromMember?.display_name || 'You';
                        const toName = toMember?.display_name || s.toMemberName || 'Member';
                        const isPending = item.action.status === 'pending_confirmation';
                        const settleAmount = formatCurrencyAmount(s.amountPaise, trips.find(t => t.id === s.tripId)?.currency);

                        return (
                          <View
                            style={[
                              styles.actionCard,
                              {
                                borderColor: '#10B981',
                                backgroundColor: isDark ? colors.background : '#FFFFFF',
                              },
                            ]}
                          >
                            <View style={styles.actionCardHeader}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <View style={[styles.titleIconBadge, { backgroundColor: 'rgba(16, 185, 129, 0.15)' }]}>
                                  <Ionicons name="swap-vertical" size={14} color="#10B981" />
                                </View>
                                <Text style={[styles.actionCardTitle, { color: '#10B981' }]}>
                                  Settle Up
                                </Text>
                              </View>
                              <Text
                                style={[styles.actionCardAmount, { color: '#10B981' }]}
                                numberOfLines={1}
                                adjustsFontSizeToFit={true}
                                minimumFontScale={0.72}
                              >
                                {settleAmount}
                              </Text>
                            </View>

                            {/* Transfer Graphic */}
                            <View style={[styles.settleVisualBox, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }]}>
                              <View style={styles.settleUserCol}>
                                <View style={[styles.settleAvatar, { backgroundColor: colors.primaryLight }]}>
                                  <Text style={[styles.settleAvatarText, { color: colors.primary }]}>
                                    {fromName.charAt(0).toUpperCase()}
                                  </Text>
                                </View>
                                <Text style={[styles.settleUserName, { color: colors.text }]} numberOfLines={1}>
                                  {fromName}
                                </Text>
                                <Text style={[styles.settleRoleSub, { color: colors.textSecondary }]}>Payer</Text>
                              </View>

                              <View style={styles.settleArrowCol}>
                                <Text style={styles.settleArrowAmt}>{settleAmount}</Text>
                                <Ionicons name="arrow-forward" size={18} color="#10B981" />
                              </View>

                              <View style={styles.settleUserCol}>
                                <View style={[styles.settleAvatar, { backgroundColor: 'rgba(16, 185, 129, 0.18)' }]}>
                                  <Text style={[styles.settleAvatarText, { color: '#10B981' }]}>
                                    {toName.charAt(0).toUpperCase()}
                                  </Text>
                                </View>
                                <Text style={[styles.settleUserName, { color: colors.text }]} numberOfLines={1}>
                                  {toName}
                                </Text>
                                <Text style={[styles.settleRoleSub, { color: colors.textSecondary }]}>Receiver</Text>
                              </View>
                            </View>

                            {/* Section: Who is paying? (From) */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="arrow-up-circle-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  PAYER (FROM)
                                </Text>
                              </View>
                              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                {tripMembers.map(m => {
                                  const isSelected = m.id === s.fromMemberId;
                                  return (
                                    <TouchableOpacity
                                      key={m.id}
                                      style={[
                                        styles.memberChip,
                                        isSelected
                                          ? [styles.memberChipActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                          : [styles.memberChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                      ]}
                                      onPress={() => handleCardSettleFromChange(item.id, m.id)}
                                      activeOpacity={0.7}
                                    >
                                      <Text style={[styles.memberChipText, { color: isSelected ? (colors.textOnSilver || '#B5504F') : colors.text }]} numberOfLines={1}>
                                        {m.display_name}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            </View>

                            {/* Section: Who is receiving? (To) */}
                            <View style={styles.cardSectionBlock}>
                              <View style={styles.cardSectionHeader}>
                                <Ionicons name="arrow-down-circle-outline" size={12} color={colors.textSecondary} />
                                <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                                  RECEIVER (TO)
                                </Text>
                              </View>
                              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                                {tripMembers.map(m => {
                                  const isSelected = m.id === s.toMemberId;
                                  return (
                                    <TouchableOpacity
                                      key={m.id}
                                      style={[
                                        styles.memberChip,
                                        isSelected
                                          ? [styles.memberChipActive, { backgroundColor: '#10B981', borderColor: '#10B981' }]
                                          : [styles.memberChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                      ]}
                                      onPress={() => handleCardSettleToChange(item.id, m.id)}
                                      activeOpacity={0.7}
                                    >
                                      <Text style={[styles.memberChipText, { color: isSelected ? '#FFFFFF' : colors.text }]} numberOfLines={1}>
                                        {m.display_name}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            </View>

                            {/* Action Buttons: UPI vs Cash */}
                            <View style={styles.settleActionButtonsCol}>
                              <TouchableOpacity
                                style={[styles.settleUpiBtn, { backgroundColor: '#10B981' }]}
                                onPress={() => handleCardUpiPay(s)}
                                activeOpacity={0.85}
                              >
                                <Ionicons name="flash" size={15} color="#FFFFFF" />
                                <Text style={styles.settleBtnText}>
                                  Pay {settleAmount} via UPI App
                                </Text>
                              </TouchableOpacity>

                              <View style={{ flexDirection: 'row', gap: 8 }}>
                                <TouchableOpacity
                                  style={[styles.confirmBtn, { backgroundColor: colors.primary }]}
                                  onPress={async () => {
                                    if (s && !isExecutingAction) {
                                      if (item.action) item.action.status = 'confirmed';
                                      setPendingAction(null);
                                      try {
                                        setIsExecutingAction(true);
                                        await addExpense({
                                          tripId: s.tripId,
                                          amountPaise: s.amountPaise,
                                          description: `Settlement with ${toName}`,
                                          category: 'settlement',
                                          paidByMemberId: s.fromMemberId,
                                          paymentMode: 'cash',
                                          splitType: 'exact',
                                          participantMemberIds: [s.toMemberId],
                                          customSplits: [{ memberId: s.toMemberId, shareAmount: s.amountPaise }],
                                          userId: user?.id || 'local_user',
                                        });
                                        await useContactsStore.getState().fetchFriendsSummary(user?.id);
                                        useTripStore.getState().fetchTrips(user?.id);
                                        setMessages(prev => [
                                          ...prev,
                                          {
                                            id: generateUUID(),
                                            role: 'assistant',
                                            content: `Confirmed! ${settleAmount} settlement with ${toName} recorded.`,
                                            timestamp: new Date().toISOString(),
                                          },
                                        ]);
                                        speakAssistantReply('Confirmed! Settlement recorded.');
                                      } catch (e) {
                                        console.warn('Voice settle error:', e);
                                      } finally {
                                        setIsExecutingAction(false);
                                      }
                                    }
                                  }}
                                  activeOpacity={0.8}
                                  disabled={isExecutingAction}
                                >
                                  <Ionicons name="cash-outline" size={14} color="#FFFFFF" />
                                  <Text style={styles.confirmBtnText}>Record Cash</Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                  style={[styles.cancelBtn, { borderColor: colors.border }]}
                                  onPress={() => {
                                    if (item.action) item.action.status = 'info_only';
                                    setPendingAction(null);
                                    setMessages(prev => [
                                      ...prev,
                                      {
                                        id: generateUUID(),
                                        role: 'assistant',
                                        content: 'Settlement cancelled.',
                                        timestamp: new Date().toISOString(),
                                      },
                                    ]);
                                    speakAssistantReply('Cancelled.');
                                  }}
                                  activeOpacity={0.8}
                                  disabled={isExecutingAction}
                                >
                                  <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>Cancel</Text>
                                </TouchableOpacity>
                              </View>
                            </View>
                          </View>
                        );
                      })()
                    )}

                    {/* 5. CHECK_BALANCES Action Card */}
                    {isAssistant && item.action?.type === 'CHECK_BALANCES' && (
                      <View
                        style={[
                          styles.actionCard,
                          {
                            borderColor: '#8B5CF6',
                            backgroundColor: isDark ? colors.background : '#FFFFFF',
                          },
                        ]}
                      >
                        <View style={styles.actionCardHeader}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <View style={[styles.titleIconBadge, { backgroundColor: isDark ? 'rgba(139, 92, 246, 0.2)' : '#EDE9FE' }]}>
                              <Ionicons name="wallet" size={14} color="#8B5CF6" />
                            </View>
                            <Text style={[styles.actionCardTitle, { color: '#8B5CF6' }]}>
                              Balances & Hisaab
                            </Text>
                          </View>
                          <TouchableOpacity
                            onPress={() => {
                              handleModalClose();
                              router.push('/(tabs)/analyser' as any);
                            }}
                            activeOpacity={0.7}
                          >
                            <Text style={{ fontSize: scaleFont(11), color: '#8B5CF6', fontWeight: '700' }}>
                              Full Breakdown →
                            </Text>
                          </TouchableOpacity>
                        </View>

                        {/* Balance rows */}
                        {item.action.balances && item.action.balances.length > 0 ? (
                          <View style={{ gap: 8, marginTop: 4 }}>
                            {item.action.balances.map((b, bIdx) => (
                              <View
                                key={b.id || bIdx}
                                style={[
                                  styles.balanceRowCard,
                                  {
                                    backgroundColor: isDark ? colors.card : '#F8FAFC',
                                    borderColor: colors.border,
                                  },
                                ]}
                              >
                                <View style={styles.balanceRowLeft}>
                                  <View
                                    style={[
                                      styles.chipAvatarCircle,
                                      {
                                        backgroundColor:
                                          b.type === 'owes_you'
                                            ? 'rgba(16, 185, 129, 0.16)'
                                            : 'rgba(239, 68, 68, 0.16)',
                                      },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.chipAvatarText,
                                        { color: b.type === 'owes_you' ? '#10B981' : '#EF4444' },
                                      ]}
                                    >
                                      {(b.memberName || 'U').charAt(0).toUpperCase()}
                                    </Text>
                                  </View>
                                  <View style={{ flex: 1, marginRight: 6 }}>
                                    <Text style={[styles.balanceMemberName, { color: colors.text }]} numberOfLines={1}>
                                      {b.memberName}
                                    </Text>
                                    <Text style={[styles.balanceTripBadge, { color: colors.textSecondary }]} numberOfLines={1}>
                                      {b.tripName}
                                    </Text>
                                  </View>
                                </View>

                                <View style={styles.balanceRowRight}>
                                  <View style={{ alignItems: 'flex-end', marginRight: 6 }}>
                                    <Text
                                      style={[
                                        styles.balanceAmountText,
                                        { color: b.type === 'owes_you' ? '#10B981' : '#EF4444' },
                                      ]}
                                      numberOfLines={1}
                                      adjustsFontSizeToFit={true}
                                      minimumFontScale={0.72}
                                    >
                                      {b.type === 'owes_you' ? '+' : '-'}{formatCurrencyAmount(b.amountPaise, b.currency)}
                                    </Text>
                                    <Text
                                      style={[
                                        styles.balanceTypeText,
                                        { color: b.type === 'owes_you' ? '#10B981' : '#EF4444' },
                                      ]}
                                    >
                                      {b.type === 'owes_you' ? 'owes you' : 'you owe'}
                                    </Text>
                                  </View>

                                  {/* 1-Tap Action on row */}
                                  <TouchableOpacity
                                    style={[
                                      styles.balanceActionBtn,
                                      {
                                        backgroundColor:
                                          b.type === 'you_owe' ? '#10B981' : '#25D366',
                                      },
                                    ]}
                                    onPress={() => {
                                      if (b.type === 'you_owe') {
                                        handleStartSettleFromBalance(b);
                                      } else {
                                        handleCardWhatsAppReminder(b);
                                      }
                                    }}
                                    activeOpacity={0.8}
                                  >
                                    <Ionicons
                                      name={b.type === 'you_owe' ? 'card-outline' : 'logo-whatsapp'}
                                      size={12}
                                      color="#FFFFFF"
                                    />
                                    <Text style={styles.balanceActionBtnText}>
                                      {b.type === 'you_owe' ? 'Settle' : 'Remind'}
                                    </Text>
                                  </TouchableOpacity>
                                </View>
                              </View>
                            ))}
                          </View>
                        ) : (
                          <View style={styles.balancesEmptyBox}>
                            <Ionicons name="checkmark-done-circle" size={24} color="#10B981" />
                            <Text style={[styles.balancesEmptyText, { color: colors.textSecondary }]}>
                              No personal payments found in the available balances.
                            </Text>
                          </View>
                        )}
                      </View>
                    )}

                    {/* 6. Start Contact Split Action Card */}
                    {isAssistant && item.action?.type === 'START_CONTACT_SPLIT' && item.action.contactSplit && (
                      <View
                        style={[
                          styles.actionCard,
                          {
                            borderColor: item.action.status === 'confirmed' ? '#10B981' : colors.primary,
                            backgroundColor: isDark ? colors.background : '#FFFFFF',
                          },
                        ]}
                      >
                        <View style={styles.actionCardHeader}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <View style={[styles.titleIconBadge, { backgroundColor: colors.primaryLight }]}>
                              <Ionicons name="person-circle-outline" size={14} color={colors.primary} />
                            </View>
                            <Text style={[styles.actionCardTitle, { color: colors.primary }]}>
                              Split with {item.action.contactSplit.contactName}
                            </Text>
                          </View>
                          {Boolean(item.action.contactSplit.amountRupees && Number(item.action.contactSplit.amountRupees) > 0) && (
                            <Text
                              style={[styles.actionCardAmount, { color: item.action.status === 'confirmed' ? '#10B981' : colors.primary }]}
                              numberOfLines={1}
                              adjustsFontSizeToFit={true}
                              minimumFontScale={0.72}
                            >
                              ₹{item.action.contactSplit.amountRupees}
                            </Text>
                          )}
                        </View>

                        {Boolean(item.action.contactSplit.description && item.action.contactSplit.description !== 'Split') && (
                          <Text style={[styles.actionCardDesc, { color: colors.text }]}>
                            {item.action.contactSplit.description}
                          </Text>
                        )}

                        {/* Detail tags */}
                        <View style={styles.actionTagsRow}>
                          {Boolean(item.action.contactSplit.phoneNumber) && (
                            <View style={[styles.actionTagPill, { backgroundColor: isDark ? colors.card : '#F1F5F9' }]}>
                              <Ionicons name="call-outline" size={11} color={colors.primary} />
                              <Text style={[styles.actionTagText, { color: colors.text }]} numberOfLines={1}>
                                {item.action.contactSplit.phoneNumber}
                              </Text>
                            </View>
                          )}
                          {Boolean(item.action.contactSplit.category) && (
                            <View style={[styles.actionTagPill, { backgroundColor: isDark ? colors.card : '#F1F5F9' }]}>
                              <Ionicons name="pricetag-outline" size={11} color={colors.textSecondary} />
                              <Text style={[styles.actionTagText, { color: colors.text }]} numberOfLines={1}>
                                {item.action.contactSplit.category}
                              </Text>
                            </View>
                          )}
                        </View>

                        {/* Category switcher */}
                        <View style={styles.cardSectionBlock}>
                          <View style={styles.cardSectionHeader}>
                            <Ionicons name="pricetag-outline" size={12} color={colors.textSecondary} />
                            <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
                              CATEGORY
                            </Text>
                          </View>
                          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cardChipsScroll}>
                            {['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'].map(cat => {
                              const isCurrent = (item.action?.contactSplit?.category || '').toLowerCase() === cat.toLowerCase();
                              return (
                                <TouchableOpacity
                                  key={cat}
                                  style={[
                                    styles.tagChip,
                                    isCurrent
                                      ? [styles.tagChipActive, { backgroundColor: colors.primary, borderColor: colors.primary }]
                                      : [styles.tagChipInactive, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }],
                                  ]}
                                  onPress={() => handleCardCategoryChange(item.id, cat)}
                                  activeOpacity={0.7}
                                >
                                  <Text style={[styles.tagChipText, { color: isCurrent ? (colors.textOnSilver || '#B5504F') : colors.text }]}>
                                    {cat}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </ScrollView>
                        </View>

                        {item.action.status === 'pending_confirmation' ? (
                          <View style={styles.actionCardButtonsRow}>
                            <TouchableOpacity
                              style={[styles.confirmBtn, { backgroundColor: '#10B981' }]}
                              onPress={async () => {
                                const splitPayload = item.action?.contactSplit;
                                if (splitPayload && !isExecutingAction) {
                                  if (item.action) item.action.status = 'confirmed';
                                  setPendingAction(null);
                                  const res = await executeStartContactSplit(splitPayload);
                                  if (res) {
                                    setMessages(prev => [
                                      ...prev,
                                      {
                                        id: generateUUID(),
                                        role: 'assistant',
                                        content: `Split started with ${splitPayload.contactName}${splitPayload.amountRupees && Number(splitPayload.amountRupees) > 0 ? ` for ₹${splitPayload.amountRupees}` : ''}!`,
                                        timestamp: new Date().toISOString(),
                                      },
                                    ]);
                                    speakAssistantReply(`Split started with ${splitPayload.contactName}.`);
                                  }
                                }
                              }}
                              activeOpacity={0.8}
                              disabled={isExecutingAction}
                            >
                              {isExecutingAction ? (
                                <ActivityIndicator size="small" color="#FFFFFF" />
                              ) : (
                                <>
                                  <Ionicons name="checkmark" size={15} color="#FFFFFF" />
                                  <Text style={styles.confirmBtnText}>Confirm & Split</Text>
                                </>
                              )}
                            </TouchableOpacity>

                            <TouchableOpacity
                              style={[styles.cancelBtn, { borderColor: '#EF4444' }]}
                              onPress={() => {
                                if (item.action) item.action.status = 'info_only';
                                setPendingAction(null);
                                setMessages(prev => [
                                  ...prev,
                                  {
                                    id: generateUUID(),
                                    role: 'assistant',
                                    content: 'Cancelled split.',
                                    timestamp: new Date().toISOString(),
                                  },
                                ]);
                                speakAssistantReply('Cancelled.');
                              }}
                              activeOpacity={0.8}
                              disabled={isExecutingAction}
                            >
                              <Text style={styles.cancelBtnText}>Cancel</Text>
                            </TouchableOpacity>
                          </View>
                        ) : (
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
                            <View style={styles.confirmedBadgeRow}>
                              <Ionicons name="checkmark-circle" size={15} color="#10B981" />
                              <Text style={styles.confirmedBadgeText}>Split Active</Text>
                            </View>

                            <TouchableOpacity
                              style={[styles.openSplitBtn, { backgroundColor: colors.primary }]}
                              onPress={async () => {
                                const splitPayload = item.action?.contactSplit as any;
                                if (splitPayload?.tripId) {
                                  handleModalClose();
                                  router.push(`/trip/${splitPayload.tripId}` as any);
                                } else if (splitPayload) {
                                  const res = await executeStartContactSplit(splitPayload);
                                  if (res?.trip) {
                                    handleModalClose();
                                    router.push(`/trip/${res.trip.id}` as any);
                                  }
                                }
                              }}
                              activeOpacity={0.85}
                            >
                              <Text style={[styles.openSplitBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Open Split →</Text>
                            </TouchableOpacity>
                          </View>
                        )}
                      </View>
                    )}

                    {/* 6b. CHOOSE_CONTACT Ambiguous Contact Selection Card */}
                    {isAssistant && item.action?.type === 'CHOOSE_CONTACT' && item.action.contactDisambiguation && (
                      (() => {
                        const disambig = item.action.contactDisambiguation as any;
                        const isResolved = item.action.status === 'confirmed';
                        return (
                          <View
                            style={[
                              styles.actionCard,
                              {
                                borderColor: isResolved ? '#10B981' : colors.primary,
                                backgroundColor: isDark ? colors.background : '#FFFFFF',
                              },
                            ]}
                          >
                            <View style={styles.actionCardHeader}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <View style={[styles.titleIconBadge, { backgroundColor: colors.primaryLight }]}>
                                  <Ionicons name="people-outline" size={14} color={colors.primary} />
                                </View>
                                <Text style={[styles.actionCardTitle, { color: colors.primary }]}>
                                  Select Contact ({disambig.query})
                                </Text>
                              </View>
                              {Boolean(disambig.amountRupees && Number(disambig.amountRupees) > 0) && (
                                <Text
                                  style={[styles.actionCardAmount, { color: colors.primary }]}
                                  numberOfLines={1}
                                  adjustsFontSizeToFit
                                  minimumFontScale={0.72}
                                >
                                  ₹{disambig.amountRupees}
                                </Text>
                              )}
                            </View>

                            <View style={styles.contactChoiceList}>
                              {(disambig.candidates || []).map((cand: CopilotContactCandidate, cIdx: number) => {
                                const isChosen = isResolved && disambig.selectedName === cand.name;
                                return (
                                  <TouchableOpacity
                                    key={`${cand.id}_${cIdx}`}
                                    style={[
                                      styles.contactChoiceRow,
                                      {
                                        backgroundColor: isChosen
                                          ? 'rgba(16, 185, 129, 0.14)'
                                          : isDark
                                          ? colors.card
                                          : '#F8FAFC',
                                        borderColor: isChosen ? '#10B981' : colors.border,
                                      },
                                    ]}
                                    onPress={() => handleSelectDisambiguatedContact(item.id, cand)}
                                    disabled={isResolved || isExecutingAction}
                                    activeOpacity={0.75}
                                  >
                                    <View style={[styles.contactChoiceAvatar, { backgroundColor: colors.primaryLight }]}>
                                      <Text style={[styles.contactChoiceAvatarText, { color: colors.primary }]}>
                                        {cand.name.charAt(0).toUpperCase()}
                                      </Text>
                                    </View>
                                    <View style={{ flex: 1 }}>
                                      <Text style={[styles.contactChoiceName, { color: colors.text }]} numberOfLines={1}>
                                        {cand.name}
                                      </Text>
                                      <Text style={[styles.contactChoiceSub, { color: colors.textSecondary }]} numberOfLines={1}>
                                        {cand.phoneNumber || (cand.hasExistingSplit ? 'Existing 1-on-1 split' : 'Contact')}
                                      </Text>
                                    </View>
                                    <View
                                      style={[
                                        styles.contactChoiceBadge,
                                        {
                                          backgroundColor: cand.hasExistingSplit
                                            ? 'rgba(16, 185, 129, 0.15)'
                                            : colors.primaryLight,
                                        },
                                      ]}
                                    >
                                      <Text
                                        style={[
                                          styles.contactChoiceBadgeText,
                                          { color: cand.hasExistingSplit ? '#10B981' : colors.primary },
                                        ]}
                                      >
                                        {isChosen ? 'Selected' : cand.hasExistingSplit ? 'Existing' : 'Select'}
                                      </Text>
                                    </View>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          </View>
                        );
                      })()
                    )}

                    {/* 7. Navigation Action Card */}
                    {isAssistant && item.action?.type === 'NAVIGATE' && item.action.navigation?.screen && (
                      <TouchableOpacity
                        style={[styles.navActionCard, { backgroundColor: colors.primary }]}
                        onPress={() => {
                          handleModalClose();
                          router.push(item.action?.navigation?.screen as any);
                        }}
                        activeOpacity={0.85}
                      >
                        <Ionicons name="arrow-forward-circle" size={16} color={colors.textOnSilver || '#B5504F'} />
                        <Text style={[styles.navActionCardText, { color: colors.textOnSilver || '#B5504F' }]}>Open Screen →</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            })}

            {/* Live AI Thinking Shimmer / Indicator */}
            {isAnalyzing && (
              <View style={[styles.messageRow, styles.messageRowAssistant]}>
                <View style={[styles.avatarBadge, { backgroundColor: colors.primaryLight }]}>
                  <Ionicons name="sparkles" size={13} color={colors.primary} />
                </View>
                <View style={[styles.bubbleContainer, styles.bubbleAssistant, { backgroundColor: isDark ? colors.card : '#F1F5F9' }]}>
                  <View style={styles.analyzingRow}>
                    <ActivityIndicator size="small" color={colors.primary} />
                    <Text style={[styles.analyzingText, { color: colors.textSecondary }]}>
                      Copilot thinking...
                    </Text>
                  </View>
                </View>
              </View>
            )}
          </ScrollView>

          {/* Quick Suggestions Chips (when chat is new) */}
          {messages.length <= 2 && (
            <View style={styles.suggestionsWrapper}>
              <View
                style={[
                  styles.proTipBox,
                  {
                    backgroundColor: isDark ? 'rgba(99, 102, 241, 0.08)' : '#EEF2FF',
                    borderColor: isDark ? 'rgba(99, 102, 241, 0.2)' : '#C7D2FE',
                  },
                ]}
              >
                <Ionicons name="bulb-outline" size={13} color={colors.primary} />
                <Text style={[styles.proTipText, { color: colors.textSecondary }]}>
                  Tip: Speak expense amount & split sequentially for maximum accuracy (e.g. &ldquo;Add ₹150 for Burger King&rdquo; then &ldquo;Split 50-50 with Khushi&rdquo;).
                </Text>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.suggestionsScroll}>
                {SMART_VOICE_SUGGESTIONS.auto.map((item, idx) => (
                  <TouchableOpacity
                    key={idx}
                    style={[
                      styles.suggestionChip,
                      {
                        backgroundColor: isDark ? 'rgba(255, 255, 255, 0.06)' : '#F1F5F9',
                        borderColor: colors.border,
                      },
                    ]}
                    onPress={() => handleProcessUserTurn(item.text)}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.suggestionChipText, { color: colors.textSecondary }]}>
                      {item.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          )}

          {/* Speech Status Bar */}
          {Boolean(speechStatusMessage) && (
            <View style={styles.statusBox}>
              <Text style={[styles.statusBoxText, { color: speechStatusType === 'error' ? '#EF4444' : colors.textSecondary }]}>
                {speechStatusMessage}
              </Text>
            </View>
          )}

          {/* Center Microphone & Done Speaking Section */}
          <View style={styles.bottomMicSection}>
            <View style={styles.micButtonContainer}>
              {isListening && (
                <>
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.pulseRingOuter,
                      {
                        borderColor: isSpeaking ? colors.secondary : colors.primary,
                        backgroundColor: isSpeaking
                          ? 'rgba(155, 180, 161, 0.20)'
                          : isDark
                          ? 'rgba(120, 149, 183, 0.22)'
                          : 'rgba(91, 120, 154, 0.16)',
                        transform: [{ scale: pulseRing2 }],
                        opacity: opacityRing2,
                      },
                    ]}
                  />
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.pulseRingInner,
                      {
                        borderColor: isSpeaking ? colors.secondary : colors.primary,
                        backgroundColor: isSpeaking
                          ? 'rgba(155, 180, 161, 0.30)'
                          : isDark
                          ? 'rgba(120, 149, 183, 0.32)'
                          : 'rgba(91, 120, 154, 0.24)',
                        transform: [{ scale: pulseRing1 }],
                        opacity: opacityRing1,
                      },
                    ]}
                  />
                </>
              )}

              {/* Main Glowing Mic Button */}
              <TouchableOpacity
                style={[
                  styles.micButton,
                  {
                    backgroundColor: isListening
                      ? isSpeaking
                        ? '#10B981'
                        : colors.primary
                      : colors.primary,
                  },
                ]}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                onPress={() => {
                  if (isListening) {
                    stopAutomaticListening();
                  } else {
                    startAutomaticListening();
                  }
                }}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={isListening ? 'Done speaking' : 'Start speaking'}
              >
                <Ionicons
                  name={isListening ? (isSpeaking ? 'mic' : 'pause') : 'mic'}
                  size={36}
                  color="#FFFFFF"
                />
              </TouchableOpacity>
            </View>

            {/* Status Hint with Tap-to-Finish Button */}
            <View style={styles.micStatusRow}>
              {isListening ? (
                <TouchableOpacity
                  style={[styles.doneSpeakingBtn, { backgroundColor: isDark ? 'rgba(255, 255, 255, 0.12)' : '#E2E8F0' }]}
                  onPress={stopAutomaticListening}
                  activeOpacity={0.8}
                >
                  <View style={[styles.listeningDot, { backgroundColor: isSpeaking ? '#10B981' : colors.primary }]} />
                  <Text style={[styles.doneSpeakingText, { color: colors.text }]}>
                    {isSpeaking ? 'Listening... Tap when done' : 'Speaking... Tap when done'}
                  </Text>
                  <Ionicons name="checkmark-circle" size={16} color={colors.primary} />
                </TouchableOpacity>
              ) : (
                <Text style={[styles.micHintText, { color: colors.textMuted }]}>
                  Tap mic to speak at your own pace
                </Text>
              )}
            </View>
          </View>

          {/* Text Input Fallback Bar (for typing in quiet environments) */}
          <View style={[styles.inputBar, { backgroundColor: isDark ? colors.card : '#F8FAFC', borderColor: colors.border }]}>
            <TextInput
              style={[styles.textInput, { color: colors.text }]}
              placeholder="Ask Copilot or type an expense..."
              placeholderTextColor={colors.textMuted}
              value={textInput}
              onChangeText={setTextInput}
              onSubmitEditing={() => handleProcessUserTurn(textInput)}
              returnKeyType="send"
            />
            {Boolean(textInput.trim()) && (
              <TouchableOpacity
                style={[styles.sendBtn, { backgroundColor: colors.primary }]}
                onPress={() => handleProcessUserTurn(textInput)}
                activeOpacity={0.8}
              >
                <Ionicons name="arrow-up" size={16} color={colors.textOnSilver || '#B5504F'} />
              </TouchableOpacity>
            )}
          </View>
        </View>

      <ChangeEntityModal
        visible={showChangeEntityModal}
        onClose={() => {
          setShowChangeEntityModal(false);
          setSelectedExpenseToChange(null);
        }}
        onSelectEntity={handleSelectNewEntityForExpense}
        title="Change Person or Trip"
        subtitle="Select who you want to split this expense with"
      />
    </DraggableBottomSheet>
  );
}

const styles = StyleSheet.create({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(150, 150, 150, 0.2)',
    marginBottom: 8,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  titleIconBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBarTitle: {
    fontSize: scaleFont(16),
    fontWeight: '700',
  },
  topBarRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  langTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: 1,
  },
  langToggleText: {
    fontSize: scaleFont(11),
    fontWeight: '700',
  },
  ttsTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: 1,
  },
  ttsToggleText: {
    fontSize: scaleFont(11),
    fontWeight: '700',
  },
  closeIconBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatScrollView: {
    flex: 1,
    width: '100%',
  },
  chatScrollContent: {
    paddingVertical: 8,
    gap: 12,
  },
  messageRow: {
    flexDirection: 'row',
    width: '100%',
    alignItems: 'flex-start',
    gap: 8,
  },
  messageRowAssistant: {
    justifyContent: 'flex-start',
  },
  messageRowUser: {
    justifyContent: 'flex-end',
  },
  avatarBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  bubbleContainer: {
    maxWidth: '82%',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bubbleAssistant: {
    borderTopLeftRadius: 4,
    borderWidth: 1,
  },
  bubbleUser: {
    borderTopRightRadius: 4,
  },
  bubbleText: {
    fontSize: scaleFont(14),
    lineHeight: scaleFont(20),
    fontWeight: '500',
  },
  actionCard: {
    marginTop: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  actionCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  actionCardTitle: {
    fontSize: scaleFont(10),
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  actionCardAmount: {
    fontSize: scaleFont(20),
    fontWeight: '900',
  },
  actionCardDesc: {
    fontSize: scaleFont(14),
    fontWeight: '700',
  },
  actionTagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  actionTagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  actionTagText: {
    fontSize: scaleFont(11),
    fontWeight: '600',
  },
  actionCardButtonsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 8,
  },
  confirmBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 8,
  },
  confirmBtnText: {
    color: '#FFFFFF',
    fontSize: scaleFont(12),
    fontWeight: '700',
  },
  cancelBtn: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cancelBtnText: {
    color: '#EF4444',
    fontSize: scaleFont(12),
    fontWeight: '600',
  },
  navActionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginTop: 8,
  },
  navActionCardText: {
    color: '#FFFFFF',
    fontSize: scaleFont(12),
    fontWeight: '700',
  },
  analyzingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  analyzingText: {
    fontSize: scaleFont(13),
    fontStyle: 'italic',
  },
  suggestionsWrapper: {
    marginVertical: 4,
  },
  proTipBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 6,
  },
  proTipText: {
    fontSize: scaleFont(11),
    fontWeight: '500',
    flex: 1,
    lineHeight: 15,
  },
  suggestionsScroll: {
    gap: 8,
    paddingHorizontal: 2,
  },
  suggestionChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  suggestionChipText: {
    fontSize: scaleFont(11),
    fontWeight: '600',
  },
  statusBox: {
    paddingVertical: 4,
    alignItems: 'center',
  },
  statusBoxText: {
    fontSize: scaleFont(11),
    textAlign: 'center',
  },
  bottomMicSection: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 2,
    width: '100%',
  },
  micButtonContainer: {
    width: 76,
    height: 76,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulseRingOuter: {
    position: 'absolute',
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 2,
  },
  pulseRingInner: {
    position: 'absolute',
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 2,
  },
  micButton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 6,
  },
  micStatusRow: {
    marginTop: 4,
    alignItems: 'center',
  },
  doneSpeakingBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 14,
  },
  listeningDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  doneSpeakingText: {
    fontSize: scaleFont(12),
    fontWeight: '700',
  },
  micHintText: {
    fontSize: scaleFont(11),
    fontWeight: '500',
  },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === 'ios' ? 8 : 4,
    marginTop: 4,
    marginBottom: Platform.OS === 'ios' ? 8 : 4,
  },
  textInput: {
    flex: 1,
    fontSize: scaleFont(13),
    padding: 0,
  },
  sendBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 6,
  },
  confirmedCardFooter: {
    marginTop: 8,
    gap: 8,
  },
  confirmedActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  confirmedActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  confirmedActionBtnText: {
    fontSize: scaleFont(11),
    fontWeight: '700',
  },
  confirmedBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingVertical: 5,
    paddingHorizontal: 10,
    backgroundColor: 'rgba(16, 185, 129, 0.12)',
    borderRadius: 8,
    alignSelf: 'flex-start',
  },
  confirmedBadgeText: {
    fontSize: scaleFont(12),
    fontWeight: '700',
    color: '#10B981',
  },
  openSplitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  openSplitBtnText: {
    color: '#FFFFFF',
    fontSize: scaleFont(12),
    fontWeight: '700',
  },
  // Command-Specific Option Sections & Chips
  cardSectionBlock: {
    marginTop: 6,
    gap: 4,
  },
  cardSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  cardSectionTitle: {
    fontSize: scaleFont(10),
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  cardSectionSubtitle: {
    fontSize: scaleFont(10),
    fontWeight: '500',
    fontStyle: 'italic',
  },
  cardChipsScroll: {
    gap: 6,
    paddingVertical: 3,
    paddingHorizontal: 1,
  },
  memberChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 20,
    borderWidth: 1,
  },
  memberChipActive: {
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 2,
  },
  memberChipInactive: {},
  chipAvatarCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipAvatarText: {
    fontSize: scaleFont(10),
    fontWeight: '800',
  },
  memberChipText: {
    fontSize: scaleFont(11),
    fontWeight: '600',
    maxWidth: 90,
  },
  perPersonPill: {
    marginLeft: 'auto',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  perPersonPillText: {
    fontSize: scaleFont(10),
    fontWeight: '700',
    color: '#10B981',
  },
  quickPresetsRow: {
    flexDirection: 'row',
    gap: 6,
    marginVertical: 2,
  },
  presetPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  presetPillActive: {},
  presetPillInactive: {},
  presetPillText: {
    fontSize: scaleFont(10),
    fontWeight: '700',
  },
  participantChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  participantChipActive: {},
  participantChipInactive: {},
  participantChipText: {
    fontSize: scaleFont(11),
    fontWeight: '600',
    maxWidth: 90,
  },
  tagChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  tagChipActive: {},
  tagChipInactive: {},
  tagChipText: {
    fontSize: scaleFont(11),
    fontWeight: '600',
  },
  paymentModeRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  modePillActive: {},
  modePillInactive: {},
  modePillText: {
    fontSize: scaleFont(11),
    fontWeight: '700',
  },
  deleteWarningBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    padding: 8,
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 4,
  },
  deleteWarningText: {
    flex: 1,
    fontSize: scaleFont(11),
    fontWeight: '600',
    lineHeight: scaleFont(15),
  },
  settleVisualBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginVertical: 4,
  },
  settleUserCol: {
    alignItems: 'center',
    flex: 1,
    gap: 2,
  },
  settleAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settleAvatarText: {
    fontSize: scaleFont(14),
    fontWeight: '800',
  },
  settleUserName: {
    fontSize: scaleFont(11),
    fontWeight: '700',
    maxWidth: 80,
    textAlign: 'center',
  },
  settleRoleSub: {
    fontSize: scaleFont(9),
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  settleArrowCol: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: 6,
  },
  settleArrowAmt: {
    fontSize: scaleFont(13),
    fontWeight: '800',
    color: '#10B981',
  },
  settleActionButtonsCol: {
    gap: 8,
    marginTop: 8,
  },
  settleUpiBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
  },
  settleBtnText: {
    color: '#FFFFFF',
    fontSize: scaleFont(12),
    fontWeight: '800',
  },
  balanceRowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  balanceRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 8,
  },
  balanceRowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  balanceMemberName: {
    fontSize: scaleFont(12),
    fontWeight: '700',
  },
  balanceTripBadge: {
    fontSize: scaleFont(10),
    fontWeight: '500',
  },
  balanceAmountText: {
    fontSize: scaleFont(13),
    fontWeight: '800',
  },
  balanceTypeText: {
    fontSize: scaleFont(9),
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  balanceActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  balanceActionBtnText: {
    color: '#FFFFFF',
    fontSize: scaleFont(10),
    fontWeight: '800',
  },
  balancesEmptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
    gap: 6,
  },
  balancesEmptyText: {
    fontSize: scaleFont(12),
    fontWeight: '600',
  },
  inlineEditBox: {
    marginTop: 8,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    gap: 8,
  },
  inlineEditField: {
    gap: 4,
  },
  inlineEditLabel: {
    fontSize: scaleFont(11),
    fontWeight: '600',
  },
  inlineEditInput: {
    height: 36,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    fontSize: scaleFont(13),
    fontWeight: '600',
  },
  contactChoiceList: {
    marginTop: 8,
    gap: 6,
  },
  contactChoiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  contactChoiceAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contactChoiceAvatarText: {
    fontSize: scaleFont(13),
    fontWeight: '800',
  },
  contactChoiceName: {
    fontSize: scaleFont(13),
    fontWeight: '700',
  },
  contactChoiceSub: {
    fontSize: scaleFont(11),
  },
  contactChoiceBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  contactChoiceBadgeText: {
    fontSize: scaleFont(10),
    fontWeight: '700',
  },
});
