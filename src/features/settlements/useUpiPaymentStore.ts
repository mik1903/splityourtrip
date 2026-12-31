import { create } from 'zustand';
import { AppState, AppStateStatus, Linking, Alert } from 'react-native';
import { AppStorage } from '../../lib/storage';
import { accountEpoch, accountId, onAccountChange } from '../../lib/accountScope';
import { ledgerKind } from '../../services/tripIdentity';
import { supabase, isSupabaseConfigured } from '../../lib/supabase';
import { useTripStore, isValidUUID, generateUUID } from '../trips/useTripStore';
import { useAuthStore } from '../auth/useAuthStore';
import { useContactsStore } from '../contacts/useContactsStore';
import { useNotificationStore } from '../notifications/useNotificationStore';
import { formatCurrencyAmount } from '../../services/currency';
import { uploadImageToSupabase } from '../../services/imageUpload';

export interface PendingUpiPayment {
  id: string;
  ownerId?: string;
  amountPaise: number;
  receiverName: string;
  receiverPhone?: string | null;
  receiverUpiId?: string | null;
  fromMemberId: string;
  toMemberId: string;
  tripId: string;
  tripName?: string;
  currency?: string;
  requestId?: string;
  initiatedAt: number;
}

export function buildUpiUrl(params: {
  receiverName: string;
  amountPaise: number;
  receiverUpiId?: string | null;
  receiverPhone?: string | null;
  note?: string;
}): string {
  const rupees = (params.amountPaise / 100).toFixed(2);
  const queryParts: string[] = [];

  const vpa = params.receiverUpiId?.trim();
  if (vpa) {
    queryParts.push(`pa=${encodeURIComponent(vpa)}`);
  }
  queryParts.push(`pn=${encodeURIComponent(params.receiverName.trim() || 'Member')}`);
  queryParts.push(`am=${rupees}`);
  queryParts.push('cu=INR');
  const note = params.note || 'SplitYourTrip Settlement';
  queryParts.push(`tn=${encodeURIComponent(note)}`);

  return `upi://pay?${queryParts.join('&')}`;
}

// UPI links can only carry rupees and the app has no exchange rates. Check the
// ledger itself, so no caller can send another currency's number as INR.
export function checkUpiCurrency(tripId: string): boolean {
  const { trips, activeTrip, expenses } = useTripStore.getState();
  const trip = trips.find(t => t.id === tripId) ?? (activeTrip?.id === tripId ? activeTrip : undefined);
  const foreign = [trip?.currency, ...expenses.filter(e => e.trip_id === tripId).map(e => e.currency)]
    .find(code => code && code.toUpperCase() !== 'INR');
  if (trip && !foreign) return true;
  Alert.alert(
    'UPI payment unavailable',
    foreign
      ? `UPI can only send Indian rupees (INR), but this balance includes ${foreign.toUpperCase()}. Pay another way, then record it as a cash settlement.`
      : 'Could not confirm the currency of this balance. Open the trip and try again.'
  );
  return false;
}

const STORAGE_KEY = '@splityourtrip_pending_upi_payment';
let appStateSubscription: any = null;

interface UpiPaymentState {
  pendingPayment: PendingUpiPayment | null;
  showConfirmModal: boolean;
  isSubmitting: boolean;

  initUpiListener: () => void;
  startUpiPayment: (params: {
    amountPaise: number;
    receiverName: string;
    receiverPhone?: string | null;
    receiverUpiId?: string | null;
    fromMemberId: string;
    toMemberId: string;
    tripId: string;
    tripName?: string;
    requestId?: string;
  }) => Promise<boolean>;
  dismissConfirmModal: () => void;
  confirmAndSettle: (screenshotUri?: string | null, expectedPaymentId?: string) => Promise<boolean>;
}

export const useUpiPaymentStore = create<UpiPaymentState>((set, get) => ({
  pendingPayment: null,
  showConfirmModal: false,
  isSubmitting: false,

  initUpiListener: () => {
    if (appStateSubscription) return;

    const restore = async () => {
      // Session restoration can select the next storage namespace before auth publishes its user.
      const ownerId = accountId();
      if (!ownerId || ownerId !== useAuthStore.getState().user?.id || get().pendingPayment) return;
      const epoch = accountEpoch();
      const raw = await AppStorage.getItem(STORAGE_KEY);
      if (!raw || epoch !== accountEpoch() || ownerId !== useAuthStore.getState().user?.id || get().pendingPayment) return;
      try {
        const parsed: PendingUpiPayment = JSON.parse(raw);
        const age = Date.now() - parsed.initiatedAt;
        if (age >= 0 && age < 30 * 60 * 1000 && (!parsed.ownerId || parsed.ownerId === ownerId)) {
          // Upgrade older timestamp IDs once, within this account's storage.
          const id = isValidUUID(parsed.id) ? parsed.id : generateUUID();
          const pending = { ...parsed, ownerId, id };
          set({ pendingPayment: pending, showConfirmModal: true });
          if (id !== parsed.id) await AppStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
        } else {
          await AppStorage.removeItem(STORAGE_KEY);
        }
      } catch {}
    };
    onAccountChange(() => {
      set({ pendingPayment: null, showConfirmModal: false, isSubmitting: false });
    });
    useAuthStore.subscribe((next, previous) => {
      if (next.user?.id && next.user.id !== previous.user?.id) void restore();
    });
    void restore();

    let previousState: AppStateStatus = AppState.currentState;

    appStateSubscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const cameFromBackground =
        (previousState === 'background' || previousState === 'inactive') &&
        nextState === 'active';
      previousState = nextState;

      if (cameFromBackground) {
        const pending = get().pendingPayment;
        if (pending) {
          // If at least 1 second passed since opening the external UPI app
          const elapsed = Date.now() - pending.initiatedAt;
          if (elapsed > 1000) {
            set({ showConfirmModal: true });
          }
        }
      }
    });
  },

  startUpiPayment: async params => {
    const ownerId = useAuthStore.getState().user?.id;
    if (!ownerId || ownerId !== accountId() || get().isSubmitting || !Number.isSafeInteger(params.amountPaise) || params.amountPaise <= 0 ||
        !params.tripId || !params.fromMemberId || !params.toMemberId || params.fromMemberId === params.toMemberId) return false;
    if (!checkUpiCurrency(params.tripId)) return false;
    const epoch = accountEpoch();
    const pending: PendingUpiPayment = {
      id: generateUUID(),
      ownerId,
      amountPaise: params.amountPaise,
      receiverName: params.receiverName,
      receiverPhone: params.receiverPhone || null,
      receiverUpiId: params.receiverUpiId || null,
      fromMemberId: params.fromMemberId,
      toMemberId: params.toMemberId,
      tripId: params.tripId,
      tripName: params.tripName,
      currency: 'INR',
      requestId: params.requestId,
      initiatedAt: Date.now(),
    };

    set({ pendingPayment: pending, showConfirmModal: false });
    await AppStorage.setItem(STORAGE_KEY, JSON.stringify(pending)).catch(() => {});

    const stillPending = () => epoch === accountEpoch() && get().pendingPayment === pending;
    if (!stillPending()) return false;
    get().initUpiListener();

    // Construct valid UPI URL
    const upiUrl = buildUpiUrl({
      receiverName: params.receiverName,
      amountPaise: params.amountPaise,
      receiverUpiId: params.receiverUpiId,
      receiverPhone: params.receiverPhone,
      note: params.tripName ? `Settlement for ${params.tripName}` : 'SplitYourTrip Settlement',
    });

    try {
      await Linking.openURL(upiUrl);
      return true;
    } catch (err: any) {
      console.warn('Could not launch UPI app:', err?.message);
      // Even if direct launch fails, keep modal option available so user can confirm if they switched manually
      setTimeout(() => {
        if (stillPending()) set({ showConfirmModal: true });
      }, 500);
      return false;
    }
  },

  dismissConfirmModal: () => {
    if (get().isSubmitting) return;
    set({ showConfirmModal: false, pendingPayment: null });
    AppStorage.removeItem(STORAGE_KEY).catch(() => {});
  },

  confirmAndSettle: async (screenshotUri, expectedPaymentId) => {
    const { pendingPayment: pending, isSubmitting } = get();
    const authStore = useAuthStore.getState();
    const currentUserId = authStore.user?.id;
    if (!pending || !currentUserId || currentUserId !== accountId() || isSubmitting ||
        (expectedPaymentId && expectedPaymentId !== pending.id) ||
        (pending.ownerId && pending.ownerId !== currentUserId) ||
        !Number.isSafeInteger(pending.amountPaise) || pending.amountPaise <= 0 ||
        !pending.tripId || !pending.fromMemberId || !pending.toMemberId ||
        pending.fromMemberId === pending.toMemberId) return false;
    const epoch = accountEpoch();
    const stillPending = () => epoch === accountEpoch() && get().pendingPayment === pending &&
      useAuthStore.getState().user?.id === currentUserId;
    set({ isSubmitting: true });
    try {
      const tripStore = useTripStore.getState();
      const payerName = authStore.profile?.full_name || authStore.profile?.name || 'You';

      // 1. Upload proof screenshot if provided
      let cloudScreenshotUrl: string | null = null;
      if (screenshotUri && isSupabaseConfigured) {
        try {
          const ext = screenshotUri.split('.').pop()?.split('?')[0] || 'jpg';
          const storagePath = `settlements/${pending.tripId}/${Date.now()}_proof.${ext}`;
          const mimeType = ext === 'png' ? 'image/png' : 'image/jpeg';
          cloudScreenshotUrl = await uploadImageToSupabase('attachments', storagePath, screenshotUri, mimeType);
        } catch (upErr) {
          console.warn('Screenshot upload notice:', upErr);
          cloudScreenshotUrl = screenshotUri;
        }
      }

      // 2. Add settlement expense to deduct from balances mathematically
      const desc = `📱 UPI Settlement: ${payerName} paid ${pending.receiverName}`;
      if (!stillPending()) return false;
      const settlementExpenseId = pending.id;
      const saved = await tripStore.addExpense({
        expenseId: settlementExpenseId,
        tripId: pending.tripId,
        amountPaise: pending.amountPaise,
        description: desc,
        category: 'settlement',
        paidByMemberId: pending.fromMemberId,
        paymentMode: 'upi',
        splitType: 'exact',
        participantMemberIds: [pending.toMemberId],
        customSplits: [{ memberId: pending.toMemberId, shareAmount: pending.amountPaise }],
        attachmentUrl: cloudScreenshotUrl || screenshotUri || null,
        userId: currentUserId,
      });
      if (!stillPending()) return false;
      if (!saved) throw new Error('Settlement could not be saved. Check the participants and amount.');

      let syncFailed = false;
      if (isSupabaseConfigured && isValidUUID(pending.tripId)) {
        try {
          const { error } = await supabase.from('settlement_payments').insert({
            id: settlementExpenseId,
            trip_id: pending.tripId,
            from_member: pending.fromMemberId,
            to_member: pending.toMemberId,
            amount: pending.amountPaise,
            method: 'upi',
            note: 'Paid via UPI auto-settlement',
            paid_at: new Date().toISOString(),
          });
          if (error && error.code !== '23505') syncFailed = true;
        } catch (spErr) {
          syncFailed = true;
          console.log('settlement_payments insert notice:', spErr);
        }
      }

      if (!stillPending()) return false;
      const trip = tripStore.trips.find(t => t.id === pending.tripId);
      // Use the original ledger for the card, including direct friend payments.
      try {
        const payload = {
          type: 'payment_settlement',
          expenseId: settlementExpenseId,
          expense_id: settlementExpenseId,
          amountPaise: pending.amountPaise,
          payerId: pending.fromMemberId,
          payerName,
          receiverId: pending.toMemberId,
          receiverName: pending.receiverName,
          paymentMode: 'upi',
          status: 'accepted',
          settledAt: new Date().toISOString(),
          tripId: pending.tripId,
          requestId: pending.requestId,
          note: 'Paid via UPI auto-settlement',
          mediaUrl: cloudScreenshotUrl || screenshotUri || undefined,
          screenshotUrl: cloudScreenshotUrl || screenshotUri || undefined,
        };
        const queued = await tripStore.sendMessage(
          pending.tripId,
          currentUserId,
          payerName,
          JSON.stringify(payload),
          cloudScreenshotUrl || screenshotUri
            ? {
                type: 'image',
                url: (cloudScreenshotUrl || screenshotUri) as string,
                name: 'Payment_Screenshot.jpg',
              }
            : undefined,
          ledgerKind(trip) === 'friend_split' ? 'individual' : 'group'
        );
        if (!queued) syncFailed = true;
      } catch { syncFailed = true; }

      if (!stillPending()) return false;
      // The expense was recorded. Clear it before optional notifications and refreshes.
      await AppStorage.removeItem(STORAGE_KEY).catch(() => {});
      if (!stillPending()) return false;
      set({ showConfirmModal: false, pendingPayment: null, isSubmitting: false });
      useNotificationStore.getState().addNotification({
        type: 'payment_claim',
        title: `💸 UPI Settlement: ${formatCurrencyAmount(pending.amountPaise, pending.currency || 'INR')}`,
        message: `${payerName} settled ${formatCurrencyAmount(pending.amountPaise, pending.currency || 'INR')} to ${pending.receiverName} via UPI. Balances updated!`,
        tripId: pending.tripId,
      });

      // 6. Refresh data stores
      useContactsStore.getState().fetchFriendsSummary(currentUserId).catch(() => {});
      tripStore.loadTripDetails(pending.tripId).catch(() => {});
      tripStore.fetchTrips(currentUserId).catch(() => {});

      const formatted = formatCurrencyAmount(pending.amountPaise, pending.currency);
      Alert.alert(
        syncFailed ? 'Payment recorded locally' : 'Settlement recorded',
        syncFailed
          ? `The ${formatted} settlement was recorded. Some payment details could not sync. Check the ledger before trying again.`
          : `${formatted} paid to ${pending.receiverName} has been deducted from balances.`
      );
      return true;
    } catch (e: any) {
      if (!stillPending()) return false;
      console.warn('confirmAndSettle error:', e);
      set({ isSubmitting: false });
      Alert.alert('Error', e?.message || 'Could not record settlement.');
      return false;
    }
  },
}));
