import {
  canResumeMoveSplits, cloudSourceMatches, durable, expenseVersion, matchesMovedExpense,
  moveKey, removeMovedSource, saveMove, type ExpenseMove,
} from '../../services/expenseMove';
import {
  dropChange, expenseState, readChanges, removeExpenseCards, saveChange, sendChange,
  type ChangeOutcome, type ExpenseChange,
} from '../../services/expenseChanges';
import { linkedSettlement, referencesExpense, messageData, uploadedPaymentProof } from '../../services/settlementLink';
import { isSpending, spendingTotal } from '../../services/spending';
import {resolveRoute, syncRoute, type RouteBackend, type RouteChange} from '../../services/routeSync';
import {cleanBudget, hasBudgetColumn, resolveBudget} from '../../services/tripBudget';
import {cloudAttachment} from '../../services/mediaPath';
import {accountEpoch,accountId,onAccountChange} from '../../lib/accountScope';
import { create } from 'zustand';
import { AppStorage } from '../../lib/storage';
import { supabase, isSupabaseConfigured } from '../../lib/supabase';
import { useAuthStore } from '../auth/useAuthStore';
import {
  Trip,
  TripMember,
  Expense,
  ExpenseSplit,
  TripBalanceRow,
  TripMessage,
  SplitType,
  PaymentMode,
  TripRouteStop,
} from '../../types/database';
export type { Trip, TripMember, Expense, ExpenseSplit, TripRouteStop } from '../../types/database';
import { getTripRouteMeta, saveTripRouteMeta, TripRouteMeta } from '../../services/tripRouteService';
import { expenseCardSplit, reconcileShares, splitEqual, splitExact } from '../../services/split';
import {
  findLatestDisputeMessageIndex,
  getMessageDisputeKind,
} from '../../services/disputeMessage';
import { formatCurrencyAmount } from '../../services/currency';
import { getContactNameByPhone, getEffectiveContactName, normalizeNameForMatch } from '../contacts/useContactsStore';

import { uploadTripCoverImage, persistLocalAttachment, uploadExpenseAttachment } from '../../services/imageUpload';
import { chatOutbox } from '../../services/chatOutboxService';
import { sendPushNotificationToMembers } from '../../services/pushNotificationService';

import { contactPhone, includesContact } from '../../services/contactSearch';
import { ledgerKind, confirmedViewer, findMyMember, normalizePhone } from '../../services/tripIdentity';
export { findMyMember, normalizePhone };

// Helper to generate RFC4122 v4 compliant UUID
export function generateUUID(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const linkingGuests = new Set<string>();

// Helper to validate whether a string is a valid UUID
export function isValidUUID(str?: string | null): boolean {
  if (!str) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str);
}

export interface JoinTripResult {
  success: boolean;
  alreadyMember?: boolean;
  tripId?: string;
  tripName?: string;
  error?: string;
}

// User-partitioned local storage key helper to prevent cross-account data leakage
export function getUserTripsStorageKey(userId?: string | null): string {
  let targetId = userId;
  if (!targetId || !isValidUUID(targetId)) {
    try {
      const authUser = useAuthStore.getState().user;
      if (authUser?.id && isValidUUID(authUser.id)) {
        targetId = authUser.id;
      }
    } catch {}
  }
  if (targetId && isValidUUID(targetId)) {
    return `@splityourtrip_local_trips_${targetId}`;
  }
  return '@splityourtrip_local_trips_guest';
}

// SWR throttling & deduplication map
export const tripDetailsFetchTimestamps: Record<string, number> = {};
export const tripDetailsInFlightPromises: Record<string, Promise<void> | undefined> = {};
export const syncTripMessagesTimestamps: Record<string, number> = {};
export const syncTripMessagesInFlight: Record<string, Promise<void> | undefined> = {};
export const fetchTripsTimestamps: Record<string, number> = {};
const detailRefreshes = new Map<string, Promise<boolean>>();
const prefetchTimestamps = new Map<string, number>();
export const fetchTripsInFlight: Record<string, Promise<void> | undefined> = {};
export const markSeenTimestamps: Record<string, number> = {};

// Deleted expense IDs tombstone set to prevent zombie resurrection across syncs
export const deletedExpenseIdsSet = new Set<string>();

// Hydrate deleted expenses blacklist from local storage
async function hydrateExpenseDeletes(){
  deletedExpenseIdsSet.clear();
  const epoch=accountEpoch();
  try {
    const raw = await AppStorage.getItem('@splityourtrip_deleted_expense_ids');
    if (epoch===accountEpoch() && raw) {
      const ids: string[] = JSON.parse(raw);
      ids.forEach(id => {
        if (id) deletedExpenseIdsSet.add(id);
      });
    }
  } catch {}
}
onAccountChange(hydrateExpenseDeletes);
void hydrateExpenseDeletes();

export async function markExpenseDeleted(expenseId: string) {
  if (!expenseId) return;
  deletedExpenseIdsSet.add(expenseId);
  try {
    const list = Array.from(deletedExpenseIdsSet).slice(-500);
    await AppStorage.setItem('@splityourtrip_deleted_expense_ids', JSON.stringify(list));
  } catch {}
}

// Only for a deletion the server did not accept.
async function unmarkExpenseDeleted(expenseId: string) {
  deletedExpenseIdsSet.delete(expenseId);
  await AppStorage.setItem('@splityourtrip_deleted_expense_ids',
    JSON.stringify(Array.from(deletedExpenseIdsSet).slice(-500)));
}

// Deleted trip IDs tombstone set to prevent zombie resurrection across syncs and devices
export const deletedTripIdsSet = new Set<string>();

// Hydrate deleted trips blacklist from local storage
async function hydrateTripDeletes(){
  deletedTripIdsSet.clear();
  const epoch=accountEpoch();
  try {
    const raw = await AppStorage.getItem('@splityourtrip_deleted_trip_ids');
    if (epoch===accountEpoch() && raw) {
      const ids: string[] = JSON.parse(raw);
      ids.forEach(id => {
        if (id) deletedTripIdsSet.add(id);
      });
    }
  } catch {}
}
onAccountChange(hydrateTripDeletes);
void hydrateTripDeletes();

export async function markTripDeleted(tripId: string) {
  if (!tripId) return;
  deletedTripIdsSet.add(tripId);
  try {
    const list = Array.from(deletedTripIdsSet).slice(-500);
    await AppStorage.setItem('@splityourtrip_deleted_trip_ids', JSON.stringify(list));
  } catch {}
}

export async function handleRemoteTripDeleted(tripId: string) {
  if (!tripId) return;
  const epoch=accountEpoch();
  await markTripDeleted(tripId);
  if(epoch!==accountEpoch())return;
  const authUser = useAuthStore.getState().user;
  const currentTrips = useTripStore.getState().trips;
  const newTrips = currentTrips.filter(t => t.id !== tripId);
  const activeTrip = useTripStore.getState().activeTrip;

  useTripStore.setState({
    trips: newTrips,
    ...(activeTrip?.id===tripId ? {activeTrip:null,members:[],expenses:[],balances:[],messages:[]} : {}),
  });

  try {
    const storageKey = getUserTripsStorageKey(authUser?.id);
    await AppStorage.setItem(storageKey, JSON.stringify(newTrips));
    if(epoch!==accountEpoch())return;
    await AppStorage.removeItem(`@splityourtrip_local_details_${tripId}`);
    if(epoch!==accountEpoch())return;
    if (authUser?.id) {
      if(epoch!==accountEpoch())return;
    await AppStorage.removeItem(`@splityourtrip_friends_summary_${authUser.id}`);
    }
  } catch {}

  try {
    const { useContactsStore } = require('../contacts/useContactsStore');
    useContactsStore.getState().fetchFriendsSummary(authUser?.id);
  } catch {}
}

let globalTripsChannel: any = null;

export function subscribeGlobalTripsRealtime(): () => void {
  if (!isSupabaseConfigured) return () => {};
  if (globalTripsChannel) return () => {};

  globalTripsChannel = supabase
    .channel('realtime:global_trips_events')
    .on('broadcast', { event: 'trip_deleted' }, (payload: any) => {
      const tripId = payload?.payload?.tripId || payload?.tripId;
      if (tripId) {
        handleRemoteTripDeleted(tripId);
      }
    })
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'trips' },
      (payload: any) => {
        const tripId = payload?.old?.id;
        if (tripId) {
          handleRemoteTripDeleted(tripId);
        }
      }
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'trip_members' },
      () => {
        useTripStore.getState().fetchTrips(undefined, true);
      }
    )
    .subscribe();

  return () => {
    if (globalTripsChannel) {
      supabase.removeChannel(globalTripsChannel);
      globalTripsChannel = null;
    }
  };
}

interface AddExpenseInput {
  tripId: string;
  paidByMemberId: string;
  amountPaise: number;
  description: string;
  notes?: string | null;
  paidTo?: string | null;
  category?: string;
  paymentMode: PaymentMode;
  splitType: SplitType;
  participantMemberIds: string[];
  customSplits?: Array<{ memberId: string; shareAmount: number }>;
  expenseId?: string;
  upiTxnId?: string;
  location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentType?: 'image' | 'pdf' | 'doc' | null;
  userId: string;
}

interface MoveExpenseParams {
  fromTripId: string;
  toTripId: string;
  expenseId: string;
  userId?: string;
  edits?: Omit<AddExpenseInput, 'tripId' | 'userId' | 'expenseId'>;
}

const movingExpenses = new Map<string, {source: Expense; plan: ExpenseMove} | null>();

interface TripStoreState {
  trips: Trip[];
  activeTrip: Trip | null;
  members: TripMember[];
  expenses: (Expense & { splits?: ExpenseSplit[]; payerName?: string })[];
  balances: TripBalanceRow[];
  messages: TripMessage[];
  isLoading: boolean;
  isHydrated: boolean;
  error: string | null;
  isVoiceModalOpen: boolean;
  tripDetailsRevision: number;

  // Actions
  setVoiceModalOpen: (open: boolean) => void;
  clearTripStore: () => void;
  initTrips: () => Promise<void>;
  fetchTrips: (userId?: string, forceRefresh?: boolean) => Promise<void>;
  createTrip: (
    name: string,
    userId?: string,
    userName?: string,
    tripType?: 'trip' | 'group' | 'friend_split' | 'personal',
    friendId?: string,
    imageUrl?: string | null,
    description?: string | null,
    initialMembers?: { name: string; phoneNumber?: string }[],
    budgetPerPersonPaise?: number | null,
    routeMeta?: TripRouteMeta | null
  ) => Promise<Trip | null>;
  checkBudgetExceeded: (
    tripId: string,
    memberCount?: number
  ) => {
    exceeded: boolean;
    budgetPaise: number;
    budgetPerPersonPaise: number;
    totalBudgetPaise: number;
    spentPaise: number;
    perPersonSpentPaise: number;
    remainingPaise: number;
    percentage: number;
  } | null;
  changeRoute: (tripId: string, change: RouteChange) => Promise<void>;
  updateTrip: (tripId: string, updates: Partial<Trip>) => Promise<Trip | null>;
  deleteTrip: (tripId: string) => Promise<boolean>;
  loadTripDetails: (tripId: string, forceRefresh?: boolean) => Promise<void>;
  prefetchAllTripDetails: (tripIds: string[], forceRefresh?: boolean) => Promise<boolean>;
  addGuestMember: (tripId: string, displayName: string, phoneNumber?: string | null) => Promise<TripMember | null>;
  addMember: (data: {
    tripId: string;
    displayName: string;
    phoneNumber?: string | null;
    profileId?: string | null;
    isGuest?: boolean;
  }) => Promise<TripMember | null>;
  removeMember: (tripId: string, memberId: string) => Promise<boolean>;
  updateMemberRole: (tripId: string, memberId: string, role: 'admin' | 'member') => Promise<boolean>;
  leaveTrip: (tripId: string, userId: string) => Promise<boolean>;
  findContactByPhone: (
    phoneNumber: string
  ) => Promise<{
    profileId?: string;
    name: string;
    phoneNumber?: string;
    avatarUrl?: string | null;
    isAppUser: boolean;
  } | null>;
  searchRegisteredUsers: (
    query: string
  ) => Promise<Array<{ id: string; full_name: string; phone_number: string | null; avatar_url: string | null }>>;
  generateInviteCode: (tripId: string, userId: string) => Promise<string | null>;
  joinTripByCode: (code: string, userId: string, userName?: string) => Promise<JoinTripResult>;
  addExpense: (data: AddExpenseInput, move?: ExpenseMove) => Promise<boolean>;
  updateExpense: (data: {
    tripId: string;
    expenseId: string;
    amountPaise: number;
    description: string;
    notes?: string | null;
    paidTo?: string | null;
    category?: string;
    paidByMemberId?: string;
    paymentMode?: PaymentMode;
    splitType?: SplitType;
    participantMemberIds?: string[];
    customSplits?: Array<{ memberId: string; shareAmount: number }>;
    location?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    attachmentUrl?: string | null;
    attachmentName?: string | null;
    attachmentType?: 'image' | 'pdf' | 'doc' | null;
    userId: string;
    editorName: string;
  }) => Promise<boolean>;
  deleteExpense: (tripId: string, expenseId: string, deleterName?: string) => Promise<boolean>;
  moveExpenseToTrip: (params: MoveExpenseParams) => Promise<boolean>;
  reportExpense: (data: {
    tripId: string;
    expenseId: string;
    reason: string;
    reporterId: string;
    reporterName: string;
    disputedAmountPaise?: number;
    disputedDate?: string;
  }) => Promise<boolean>;
  disputeExpense: (data: {
    tripId: string;
    expenseId: string;
    reason: string;
    reporterId: string;
    reporterName: string;
    disputedAmountPaise?: number;
    disputedDate?: string;
  }) => Promise<boolean>;
  resolveExpenseDispute: (data: {
    tripId: string;
    expenseId: string;
    resolverName: string;
  }) => Promise<boolean>;
  sendMessage: (
    tripId: string,
    senderId: string,
    senderName: string,
    text: string,
    mediaData?: {
      type: 'image' | 'video' | 'document' | 'audio';
      url: string;
      localUri?: string;
      name?: string;
      size?: string;
      duration?: number;
    },
    chatType?: 'group' | 'individual'
  ) => Promise<boolean>;
  handleOutboxMessageDelivered: (
    messageId: string,
    tripId: string,
    remoteUrl?: string,
    duration?: number
  ) => void;
  markTripMessagesAsSeen: (tripId: string, currentUserId: string) => Promise<void>;
  editTripMessage: (tripId: string, messageId: string, newText: string) => Promise<boolean>;
  deleteTripMessage: (tripId: string, messageId: string) => Promise<boolean>;
  linkGuestWithContact: (data: {
    tripId?: string;
    guestMemberId?: string;
    guestName: string;
    contact: {
      id: string;
      name: string;
      phoneNumber?: string | null;
      profileId?: string | null;
      isRegistered?: boolean;
    };
  }) => Promise<boolean>;
  claimUnlinkedSplits: (userId: string, phoneNumber?: string | null) => Promise<void>;
  findOrCreateFriendSplitTrip: (friend: {
    id: string;
    name: string;
    phoneNumber?: string | null;
    profileId?: string | null;
    isGuest?: boolean;
    defaultTripId?: string;
  }) => Promise<Trip | null>;
  subscribeTripRealtime: (tripId: string) => () => void;
  syncTripMessages: (tripId: string, forceRefresh?: boolean) => Promise<void>;
  getOrCreatePersonalTrip: () => Promise<Trip | null>;
  getPersonalExpensesTotalPaise: () => number;
  personalExpensesTotalPaise: number;
  personalExpensesCount: number;
  fetchPersonalExpensesTotal: (userId?: string) => Promise<{ totalPaise: number; count: number }>;
}

// Helper to prevent any network or native call from hanging indefinitely
function withTimeout<T>(promise: PromiseLike<T>, ms = 5000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Operation timed out after ${ms}ms`));
    }, ms);
    Promise.resolve(promise)
      .then(val => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(err => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

// Helper to deduplicate trips by id
export function deduplicateTrips(trips: Trip[]): Trip[] {
  const seenIds = new Set<string>();
  const result: Trip[] = [];
  for (const t of trips) {
    if (!t || !t.id || seenIds.has(t.id)) continue;
    seenIds.add(t.id);
    result.push(t);
  }
  return result;
}

export function parseMessagePayload(rawContent: string) {
  let msgType:
    | 'text'
    | 'expense'
    | 'dispute'
    | 'system'
    | 'image'
    | 'document'
    | 'audio'
    | 'payment_settlement'
    | 'payment_claim'
    | 'payment_request'
    | 'location_suggestion' = 'text';
  let displayText = rawContent || '';
  let expData: any = undefined;
  let expId: string | undefined = undefined;
  let mediaUrl: string | undefined = undefined;
  let mediaName: string | undefined = undefined;
  let mediaSize: string | undefined = undefined;
  let duration: number | undefined = undefined;
  let chatType: 'group' | 'individual' | undefined = undefined;
  let is_sent: boolean | undefined = undefined;
  let is_seen: boolean | undefined = undefined;
  let is_edited: boolean | undefined = undefined;
  let seen_at: string | undefined = undefined;
  let amountPaise: number | undefined = undefined;
  let rawPayload: any = undefined;

  if (rawContent && rawContent.startsWith('{') && rawContent.includes('"type":')) {
    try {
      const parsed = JSON.parse(rawContent);
      rawPayload = parsed;
      if (parsed.type) msgType = parsed.type;
      if (parsed.text !== undefined) displayText = parsed.text;
      if (parsed.expense_id) expId = parsed.expense_id;
      if (parsed.expense_data) expData = parsed.expense_data;
      if (parsed.media_url) mediaUrl = parsed.media_url;
      else if (parsed.mediaUrl) mediaUrl = parsed.mediaUrl;
      else if (parsed.url) mediaUrl = parsed.url;
      else if (parsed.screenshot_url) mediaUrl = parsed.screenshot_url;
      else if (parsed.screenshotUrl) mediaUrl = parsed.screenshotUrl;
      if (parsed.media_name) mediaName = parsed.media_name;
      if (parsed.media_size) mediaSize = parsed.media_size;
      if (parsed.duration !== undefined) duration = Number(parsed.duration);
      if (parsed.amountPaise !== undefined) amountPaise = Number(parsed.amountPaise);
      else if (parsed.amount_paise !== undefined) amountPaise = Number(parsed.amount_paise);
      if (parsed.type === 'system' && parsed.source_trip && parsed.creditor && parsed.debtor &&
          amountPaise && Number.isSafeInteger(amountPaise) && amountPaise > 0) {
        displayText = `Trip payment request · ${parsed.source_trip}\n${parsed.debtor} owes ${parsed.creditor} ${formatCurrencyAmount(amountPaise, parsed.currency)}. Settle in the trip.`;
      }
      if (parsed.is_sent !== undefined) is_sent = !!parsed.is_sent;
      if (parsed.is_seen !== undefined) is_seen = !!parsed.is_seen;
      else if (parsed.seen !== undefined) is_seen = !!parsed.seen;
      if (parsed.is_edited !== undefined) is_edited = !!parsed.is_edited;
      if (parsed.seen_at) seen_at = parsed.seen_at;
      const rawChatType = parsed.chat_type || parsed.chatType;
      if (rawChatType === 'individual' || rawChatType === 'user') {
        chatType = 'individual';
      } else if (rawChatType === 'group' || rawChatType === 'trip') {
        chatType = 'group';
      }
    } catch {}
  }
  return {
    msgType,
    displayText,
    expId,
    expData,
    mediaUrl,
    mediaName,
    mediaSize,
    duration,
    chatType,
    amountPaise,
    rawPayload,
    is_sent,
    is_seen,
    is_edited,
    seen_at,
  };
}

// Read a single authoritative state. A resolved cloud row must also clear stale details.
function disputeFields(row: Partial<Expense>, metadata: Partial<Expense>, cached?: Partial<Expense>) {
  const hasState = (x: Partial<Expense>) =>
    typeof x.is_paused === 'boolean' || typeof x.is_disputed === 'boolean' ||
    ['paused', 'disputed', 'active', 'settled'].includes(x.status ?? '');
  const source = hasState(row) ? row : hasState(metadata) ? metadata : cached ?? row;
  const paused = source.is_paused === true || source.is_disputed === true ||
    source.status === 'paused' || source.status === 'disputed';
  const status: Expense['status'] = paused
    ? (source.status === 'disputed' ? 'disputed' : 'paused')
    : (source.status === 'settled' ? 'settled' : 'active');
  const details = source === row ? { ...metadata, ...row } : source;
  return {
    status, is_paused: paused, is_disputed: paused,
    dispute_reason: paused ? details.dispute_reason ?? null : null,
    disputed_by: paused ? details.disputed_by ?? null : null,
    disputed_by_name: paused ? details.disputed_by_name ?? null : null,
    disputed_at: paused ? details.disputed_at ?? null : null,
    disputed_amount_paise: paused && Number.isSafeInteger(details.disputed_amount_paise)
      ? details.disputed_amount_paise : null,
    disputed_date: paused ? details.disputed_date ?? null : null,
  };
}

// A failed or truncated query cannot establish that allocations were deleted.
async function readExpenseSplits(ids: string[], timeout: number): Promise<ExpenseSplit[]> {
  const rows: ExpenseSplit[] = [];
  for (let start = 0; start < ids.length; start += 80) {
    const batch = ids.slice(start, start + 80);
    let offset = 0;
    while (true) {
      const { data, count, error } = await withTimeout(
        supabase.from('expense_splits').select('*', { count: 'exact' })
          .in('expense_id', batch).order('id').range(offset, offset + 999), timeout);
      if (error || !data || count == null) throw new Error('Allocation read incomplete');
      rows.push(...data);
      offset += data.length;
      if (offset === count) break;
      if (!data.length || offset > count) throw new Error('Allocation count changed');
    }
  }
  return rows;
}

// Called only after a complete split read. Never treat cache length as freshness.
export function reconcileCloudShares(local: Expense | undefined, rows: ExpenseSplit[],
  embedded: ExpenseSplit[], token?: string): Pick<Expense, 'splits' | 'syncState' | 'unverifiedSplits'> {
  if (rows.length) return { splits: rows, syncState: 'confirmed' };
  const retry = local?.createToken && local.createToken === token &&
    (local.syncState === 'pending' || local.syncState === 'allocations');
  if (retry) return { splits: local.splits?.length ? local.splits : embedded, syncState: 'allocations' };
  return {
    syncState: 'missingSplits',
    splits: embedded,
    // Keep evidence for manual review without booking an unverified personal debt.
    unverifiedSplits: embedded.length ? undefined : local?.unverifiedSplits ?? local?.splits,
  };
}

// Only a locally initiated create has a retry token. A missing UUID alone can
// also mean deletion on another device, so never import an old ledger blindly.
export function unmatchedExpense(exp: Expense, complete: boolean): Expense | undefined {
  if (deletedExpenseIdsSet.has(exp.id)) return;
  if (!complete || exp.syncState === 'edited' || exp.syncState === 'pending' || exp.syncState === 'allocations') return exp;
  if (exp.syncState === 'confirmed' || exp.syncState === 'missingSplits') return;
  return { ...exp, syncState: 'unverified' };
}

async function uploadNewExpense(exp: Expense, members: TripMember[], uid: string) {
  const epoch = accountEpoch();
  const shares = exp.splits ?? [];
  if (!exp.createToken || exp.created_by !== uid || !isValidUUID(uid) ||
      !isValidUUID(exp.id) || deletedExpenseIdsSet.has(exp.id) || deletedTripIdsSet.has(exp.trip_id) ||
      !shares.length || !shares.every(s => Number.isSafeInteger(s.amount) && s.amount >= 0) ||
      shares.reduce((sum, s) => sum + s.amount, 0) !== exp.amount) return;

  const splits = shares.map(s => {
    const m = members.find(member => member.id === s.member_id);
    return {
      id: s.id, member_id: s.member_id, amount: s.amount,
      profile_id: isValidUUID(m?.profile_id) ? m?.profile_id : null,
      display_name: m?.display_name || 'Member',
    };
  });
  const merchant = JSON.stringify({
    create_token: exp.createToken, payer_name: exp.payerName, payer_id: exp.paid_by,
    split_type: exp.split_type, splits,
    notes: exp.notes || null, paid_to: exp.paid_to || null,
    ...disputeFields(exp, {}),
  });
  // Inserts never overwrite a different device's edit. Stable share IDs make
  // a retry after a lost response safe.
  if (exp.syncState === 'pending') {
    const { error } = await supabase.from('expenses').insert({
      id: exp.id, trip_id: exp.trip_id, paid_by: uid, created_by: uid,
      amount: exp.amount, description: exp.description, category: exp.category,
      merchant_name: merchant, expense_type: 'manual', upi_txn_id: exp.upi_txn_id,
      payment_mode: exp.payment_mode || 'upi', split_type: exp.split_type || 'equal',
      currency: exp.currency || 'INR', date: exp.date, expense_date: exp.date,
      attachment_url: cloudAttachment(exp.attachment_url), screenshot_path: cloudAttachment(exp.screenshot_path),
      attachment_name: exp.attachment_name, attachment_type: exp.attachment_type,
      location: exp.location, latitude: exp.latitude, longitude: exp.longitude,
    });
    if (epoch !== accountEpoch() || (error && error.code !== '23505')) return;
    exp.syncState = 'allocations';
  }
  const { data: parent, error } = await supabase.from('expenses')
    .select('merchant_name,amount,created_by').eq('id', exp.id).eq('trip_id', exp.trip_id).maybeSingle();
  if (epoch !== accountEpoch() || error || !parent || parent.created_by !== uid || parent.amount !== exp.amount ||
      deletedExpenseIdsSet.has(exp.id)) return;
  const meta = JSON.parse(parent.merchant_name || '{}');
  if (meta.create_token !== exp.createToken || !Array.isArray(meta.splits) ||
      meta.splits.length !== splits.length || !splits.every(s => meta.splits.some(
        (r: ExpenseSplit) => r.id === s.id && r.member_id === s.member_id && r.amount === s.amount
      ))) return;
  const rows = splits.map(s => ({
    id: s.id, expense_id: exp.id, profile_id: s.profile_id,
    member_id: isValidUUID(s.member_id) ? s.member_id : null,
    amount: s.amount, share_amount: s.amount, share_type: 'equal',
  }));
  const { error: splitError } = await supabase.from('expense_splits')
    .upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
  if (!splitError) exp.syncState = 'confirmed';
}

async function retryCreates(tripId: string, expenses: Expense[], members: TripMember[]) {
  const pending = expenses.filter(e => e.trip_id === tripId && e.createToken &&
    (e.syncState === 'pending' || e.syncState === 'allocations'));
  if (!pending.length) return;
  const uid = (await supabase.auth.getSession()).data.session?.user.id;
  if (!uid || uid !== useAuthStore.getState().user?.id) return;
  for (const exp of pending) {
    try { await uploadNewExpense(exp, members, uid); } catch { /* Keep queued for next refresh. */ }
  }
}

// Give the row back to the server's version unless it was edited again since.
async function releaseEdit(change: ExpenseChange, epoch: number) {
  const release = (row: Expense): Expense => row.id === change.expenseId && row.localEditId === change.id
    ? { ...row, localEditId: undefined, syncState: 'confirmed' } : row;
  useTripStore.setState(state => ({ expenses: state.expenses.map(release) }));
  const key = '@splityourtrip_local_details_' + change.tripId;
  const details = JSON.parse(await AppStorage.getItem(key) || '{}');
  if (epoch === accountEpoch() && details.expenses?.some((row: Expense) => row.localEditId === change.id)) {
    details.expenses = details.expenses.map(release);
    await AppStorage.setItem(key, JSON.stringify(details));
  }
}

function reportDroppedChange(change: ExpenseChange, outcome: ChangeOutcome) {
  if (deletedTripIdsSet.has(change.tripId)) return;
  const trip = useTripStore.getState().trips.find(t => t.id === change.tripId);
  const amount = formatCurrencyAmount(change.amount, trip?.currency || 'INR');
  const bill = `"${change.description}"`;
  const message = change.kind === 'delete'
    ? outcome === 'refused'
      ? `The server did not accept the deletion of ${bill}, so it is back in the trip.`
      : `Someone else changed ${bill} after you deleted it, so it is back in the trip. Delete it again if needed.`
    : outcome === 'missing'
      ? `${bill} was removed before your change to ${amount} could be saved.`
      : outcome === 'refused'
        ? `The server did not accept your change to ${amount} for ${bill}. The trip shows the saved version.`
        : `Someone else changed ${bill} before your change to ${amount} was sent. The trip shows their version. Edit it again if needed.`;
  try {
    const { useNotificationStore } = require('../notifications/useNotificationStore');
    useNotificationStore.getState().addNotification({
      type: 'expense', title: change.kind === 'delete' ? 'Bill not deleted' : 'Bill change not saved',
      message, tripId: change.tripId, tripName: trip?.name,
    });
  } catch {}
}

// One sender at a time, so an older edit can never land after a newer one.
let sendingChanges: Promise<unknown> = Promise.resolve();
// Resolves to what happened to `own`. A direct send skips the rest of the queue.
function sendChanges(own?: ExpenseChange, direct = false): Promise<ChangeOutcome | undefined> {
  const epoch = accountEpoch();
  const uid = useAuthStore.getState().user?.id;
  const active = () => epoch === accountEpoch() && uid === useAuthStore.getState().user?.id;
  const run = sendingChanges.then(async () => {
    if (!active()) return;
    const queue = own && direct ? [own] : Object.values(await readChanges());
    if (!queue.length || !isSupabaseConfigured || !active()) return;
    if (!direct && (!uid || (await supabase.auth.getSession()).data.session?.user.id !== uid)) return;
    let result: ChangeOutcome | undefined;
    for (const change of queue) {
      const raw = await AppStorage.getItem('@splityourtrip_local_details_' + change.tripId);
      const members: TripMember[] = (raw && JSON.parse(raw).members) ||
        useTripStore.getState().members.filter(m => m.trip_id === change.tripId);
      if (!active()) return;
      const outcome = await sendChange(change, { direct, members, normalize: normalizeExpensesForTrip, active });
      if (!active()) return;
      if (change.id === own?.id) result = outcome;
      if (outcome === 'waiting') continue;
      if (change.kind === 'edit') await releaseEdit(change, epoch);
      else if (outcome !== 'synced') await unmarkExpenseDeleted(change.expenseId);
      if (!active()) return;
      await dropChange(change.expenseId, change.id);
      if (!active()) return;
      if (outcome !== 'synced') reportDroppedChange(change, outcome);
    }
    return result;
  }).catch(() => undefined).finally(() => scheduleChangeRetry());
  sendingChanges = run;
  return run;
}

// A phone can regain its connection while the app stays on one screen, where
// nothing else would refresh. The timer exists only while a change is waiting.
let changeTimer: ReturnType<typeof setTimeout> | undefined;
let changeDelay = 0;
onAccountChange(() => {
  clearTimeout(changeTimer);
  changeTimer = undefined;
  changeDelay = 0;
  void scheduleChangeRetry();
});
async function scheduleChangeRetry() {
  const epoch = accountEpoch();
  const waiting = await readChanges().catch((): Awaited<ReturnType<typeof readChanges>> => ({}));
  if (epoch !== accountEpoch() || changeTimer) return;
  if (!Object.keys(waiting).length) { changeDelay = 0; return; }
  changeDelay = Math.min(60000, changeDelay * 2 || 10000);
  changeTimer = setTimeout(async () => {
    changeTimer = undefined;
    await sendChanges();
    const left = await readChanges().catch(() => waiting);
    const done = Object.values(waiting).filter(c => left[c.expenseId]?.id !== c.id).map(c => c.tripId);
    if (!done.length || epoch !== accountEpoch()) return;
    const store = useTripStore.getState();
    await store.prefetchAllTripDetails(done, true);
    if (store.activeTrip && done.includes(store.activeTrip.id)) await store.loadTripDetails(store.activeTrip.id, true);
    try {
      const { useContactsStore } = require('../contacts/useContactsStore');
      const uid = useAuthStore.getState().user?.id;
      useContactsStore.getState().computeFriendBalances(useTripStore.getState().trips, uid).catch(() => {});
    } catch {}
  }, changeDelay);
}

// A refresh writes back the list it started with. Keep any edit or deletion
// that was saved while it waited for the server.
async function keepNewChanges(tripId: string, rows: Expense[], started: Expense[] = []): Promise<Expense[]> {
  const raw = await AppStorage.getItem('@splityourtrip_local_details_' + tripId);
  const saved: Expense[] = (raw && JSON.parse(raw).expenses) || [];
  const edited = saved.filter(row => row.syncState === 'edited' &&
    !started.some(old => old.id === row.id && old.localEditId === row.localEditId));
  return rows.filter(row => !deletedExpenseIdsSet.has(row.id))
    .map(row => edited.find(e => e.id === row.id) ?? row);
}

// Self-healing helper that ensures every expense's paid_by and splits map to valid members of the trip
export function normalizeExpensesForTrip(
  expenses: any[],
  members: TripMember[]
): any[] {
  if (!expenses || expenses.length === 0) {
    return expenses || [];
  }

  // A name or role cannot establish who paid. Only accept an unambiguous ID.
  const byIdentity = (id?: string) => {
    if (!id) return undefined;
    const matches = (members ?? []).filter(m => m.id === id || m.profile_id === id || m.user_id === id);
    return matches.length === 1 ? matches[0] : undefined;
  };

  return expenses.map(exp => {
    const amount = Number(exp.amount) || 0;

    // 1. Check if merchant_name contains structured JSON { payer_name, payer_id, split_type, splits } or plain text
    let metadata: Partial<Expense> = {};
    let explicitPayerId: string | null = null;
    let metaSplits: any[] = [];
    let metaSplitType: string | null = null;

    if (exp.merchant_name && typeof exp.merchant_name === 'string') {
      const trimmed = exp.merchant_name.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          metadata = parsed;
          if (parsed.payer_id) explicitPayerId = parsed.payer_id;
          if (Array.isArray(parsed.splits) && parsed.splits.length > 0) metaSplits = parsed.splits;
          if (parsed.split_type) metaSplitType = parsed.split_type;
        } catch {}
      }
    }

    const dispute = disputeFields(exp, metadata);
    // paid_by can be the uploader's auth ID when the actual payer is a guest.
    const payerId = explicitPayerId || exp.paid_by;
    const payerMember = byIdentity(payerId);
    const unresolved = (issue: 'payer' | 'participants') => ({
      ...exp, ...dispute, allocationIssue: issue,
      paid_by: payerMember?.id ?? payerId,
      payerName: payerMember?.display_name ?? 'Unknown payer',
      // Keep original IDs and values so a subsequent membership load can resolve them.
      splits: exp.splits?.length ? exp.splits : metaSplits,
    });
    if (!payerMember) return unresolved('payer');
    if (!Number.isSafeInteger(amount) || amount <= 0) return unresolved('participants');

    // A legacy row with no identity is not evidence of a single participant.
    // Prefer the bill's embedded allocation when the table has no usable IDs.
    const rows = Array.isArray(exp.splits) ? exp.splits : [];
    const identified = rows.some((s: ExpenseSplit) => s.member_id || s.profile_id);
    const rawSplits = identified || !metaSplits.length ? rows : metaSplits;
    // Preserve the QA-19 two-person equal bill with a single anonymous full row.
    const legacyEqual = members.length === 2 && (exp.split_type || metaSplitType) === 'equal' &&
      rawSplits.length === 1 && !rawSplits[0].member_id && !rawSplits[0].profile_id &&
      !rawSplits[0].display_name && !rawSplits[0].name &&
      Number(rawSplits[0].amount ?? rawSplits[0].share_amount) === amount;
    if (!rawSplits.length) return unresolved('participants');
    const matchedSplits: ExpenseSplit[] = [];
    const seenMemberIds = new Set<string>();

    for (const sp of legacyEqual ? [] : rawSplits) {
      const byMember = byIdentity(sp.member_id);
      const byProfile = byIdentity(sp.profile_id);
      const sm = byMember ?? byProfile;
      if (!sm || (byMember && byProfile && byMember.id !== byProfile.id) || seenMemberIds.has(sm.id)) {
        return unresolved('participants');
      }
      seenMemberIds.add(sm.id);
      matchedSplits.push({
        ...sp,
        id: sp.id || generateUUID(),
        expense_id: exp.id,
        member_id: sm.id,
        profile_id: sm.profile_id,
        amount: Number(sp.amount ?? sp.share_amount),
      });
    }

    let finalSplits = matchedSplits;

    if (legacyEqual) {
      const equalShares = splitEqual(amount, members.map(m => m.id));
      finalSplits = equalShares.map(es => {
        const mObj = members.find(m => m.id === es.memberId);
        return {
          id: generateUUID(),
          expense_id: exp.id,
          member_id: es.memberId,
          profile_id: mObj?.profile_id,
          amount: es.shareAmount,
        };
      });
    } else {
      const amounts = reconcileShares(
        matchedSplits.map(sp => ({memberId: sp.member_id!, shareAmount: sp.amount})),
        amount, (exp.split_type || metaSplitType) === 'equal'
      );
      if (!amounts) return unresolved('participants');
      finalSplits = matchedSplits.map((sp, i) => ({
        ...sp, amount: amounts[i], share_amount: amounts[i],
      }));
    }

    return {
      ...exp,
      ...dispute,
      notes: (metadata as any).notes ?? exp.notes ?? null,
      paid_to: (metadata as any).paid_to ?? exp.paid_to ?? null,
      allocationIssue: undefined,
      paid_by: payerMember.id,
      payerName: payerMember.display_name || exp.payerName || 'Member',
      split_type: exp.split_type || metaSplitType || 'equal',
      splits: finalSplits,
    };
  });
}

// Compute member balances directly from loaded expenses and splits (ignoring paused/disputed expenses)
export function computeBalances(
  tripId: string,
  members: TripMember[],
  expenses: Expense[]
): TripBalanceRow[] {
  // Disputed/paused expenses are frozen and excluded from group debt balances
  const normalizedExps = normalizeExpensesForTrip(expenses, members).filter(e => !e.is_paused && !e.allocationIssue);
  // Credits and shares must come from the same bills, even when every bill is frozen.
  // Repayments move the net balance without counting as purchases or shares.
  const effectiveSplits = normalizedExps.flatMap(e =>
    (e.splits ?? []).map((split: ExpenseSplit) => ({ split, spending: isSpending(e) })));

  const memberBalances: Record<
    string,
    { paid: number; share: number; repaid: number; received: number }
  > = {};

  for (const m of members) {
    memberBalances[m.id] = { paid: 0, share: 0, repaid: 0, received: 0 };
  }

  for (const exp of normalizedExps) {
    const payerMember = members.find(
      m => m.id === exp.paid_by || m.profile_id === exp.paid_by || m.user_id === exp.paid_by
    );
    if (payerMember && memberBalances[payerMember.id]) {
      memberBalances[payerMember.id][isSpending(exp) ? 'paid' : 'repaid'] += Number(exp.amount) || 0;
    }
  }

  for (const { split: sp, spending } of effectiveSplits) {
    const splitMember = members.find(
      m =>
        m.id === sp.member_id ||
        (sp.profile_id && (m.profile_id === sp.profile_id || m.id === sp.profile_id || m.user_id === sp.profile_id))
    );
    if (splitMember && memberBalances[splitMember.id]) {
      memberBalances[splitMember.id][spending ? 'share' : 'received'] += Number(sp.amount) || 0;
    }
  }

  return members.map(m => {
    const data = memberBalances[m.id];
    const net = data.paid - data.share + data.repaid - data.received;
    return {
      trip_id: tripId,
      member_id: m.id,
      display_name: m.display_name,
      user_id: m.user_id || m.profile_id || null,
      role: m.role || 'member',
      status: 'accepted',
      is_guest: Boolean(m.is_guest),
      total_paid: data.paid,
      total_share: data.share,
      total_repaid: data.repaid,
      total_received: data.received,
      net_balance: net,
    };
  });
}

// Sent apart from other trip fields so a server without the budget column still accepts those.
async function syncBudget(tripId: string) {
  const { trips, activeTrip } = useTripStore.getState();
  const trip = trips.find(t => t.id === tripId) ?? (activeTrip?.id === tripId ? activeTrip : null);
  if (!isSupabaseConfigured || !isValidUUID(tripId) || !trip?.budget_pending) return;
  const session = tripSession;
  const value = trip.budget_per_person_paise ?? null;
  const res = await withTimeout(
    supabase.from('trips').update({ budget_per_person_paise: value }).eq('id', tripId).select('id'),
    3500
  ).catch(() => null);
  if (session !== tripSession || !res || res.error) return;
  // No row means the trip is not uploaded yet, or this member may not edit it.
  // In the second case stop retrying, so the next refresh shows the server's budget.
  if (!res.data?.length && (trip as any)._pendingSync) return;
  const confirm = (t: Trip) => t.id === tripId && (t.budget_per_person_paise ?? null) === value
    ? { ...t, budget_pending: false } : t;
  useTripStore.setState(state => ({
    trips: state.trips.map(confirm),
    activeTrip: state.activeTrip && confirm(state.activeTrip),
  }));
  await AppStorage.setItem(getUserTripsStorageKey(), JSON.stringify(useTripStore.getState().trips)).catch(() => {});
}

let tripSession = 0;
let activeStoreUserId: string | null = null;

export const useTripStore = create<TripStoreState>((set, get) => ({
  trips: [],
  activeTrip: null,
  members: [],
  expenses: [],
  balances: [],
  messages: [],
  isLoading: false,
  isHydrated: false,
  error: null,
  isVoiceModalOpen: false,
  tripDetailsRevision: 0,
  personalExpensesTotalPaise: 0,
  personalExpensesCount: 0,

  setVoiceModalOpen: (open: boolean) => set({ isVoiceModalOpen: open }),

  clearTripStore: () => {
    tripSession++;
    for(const key of Object.keys(tripDetailsFetchTimestamps))delete tripDetailsFetchTimestamps[key];
    for(const key of Object.keys(tripDetailsInFlightPromises))delete tripDetailsInFlightPromises[key];
    detailRefreshes.clear();
    prefetchTimestamps.clear();
    activeStoreUserId = null;
    set({
      trips: [],
      activeTrip: null,
      members: [],
      expenses: [],
      balances: [],
      messages: [],
      isLoading: false,
      isHydrated: false,
      error: null,
      tripDetailsRevision: 0,
      personalExpensesTotalPaise: 0,
      personalExpensesCount: 0,
    });
  },

  initTrips: async () => {
    subscribeGlobalTripsRealtime();
    try {
      const session = tripSession;
      const targetUserId = useAuthStore.getState().user?.id;
      const candidateKeys = [getUserTripsStorageKey(targetUserId)];

      let localTrips: Trip[] = [];
      for (const k of candidateKeys) {
        try {
          const raw = await AppStorage.getItem(k);
          if (raw) {
            const parsed: Trip[] = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              localTrips = deduplicateTrips([...localTrips, ...parsed]);
            }
          }
        } catch {}
      }

      if (session !== tripSession || useAuthStore.getState().user?.id !== targetUserId) return;
      if (localTrips.length > 0) {
        set({ trips: localTrips, isHydrated: true });
      } else {
        set({ isHydrated: true });
      }
    } catch (e) {
      console.log('initTrips local read notice:', e);
      set({ isHydrated: true });
    }
    // Also trigger fetch to sync with cloud if auth session exists
    get().fetchTrips().catch(() => {});
    get().fetchPersonalExpensesTotal().catch(() => {});
  },

  fetchTrips: async (userId?: string, forceRefresh = false) => {
    const sessionId = tripSession;
    const accountId = useAuthStore.getState().user?.id;
    if (userId && accountId !== userId) return;
    const targetUserId = accountId;
    const active = () => sessionId === tripSession && useAuthStore.getState().user?.id === accountId;

    // If active user ID switched, reset the store for the new account
    if (activeStoreUserId && targetUserId && activeStoreUserId !== targetUserId) {
      set({ trips: [], isLoading: true });
    }
    activeStoreUserId = targetUserId || null;

    const storageKey = getUserTripsStorageKey(targetUserId);

    // 2. Load user-partitioned local trips immediately if current store is empty (like contacts)
    let localTrips: Trip[] = [];
    try {
      const localTripsRaw = await AppStorage.getItem(storageKey);
      if (localTripsRaw) {
        const parsed = JSON.parse(localTripsRaw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          localTrips = deduplicateTrips(parsed);
        }
      }
    } catch (e) {
      console.log('fetchTrips local storage read notice:', e);
    }

    // 3. One-time safe migration & cleanup for legacy unpartitioned storage key
    try {
      const legacyRaw = await AppStorage.getItem('@splityourtrip_local_trips');
      if (legacyRaw) {
        const parsedLegacy = JSON.parse(legacyRaw);
        if (Array.isArray(parsedLegacy) && parsedLegacy.length > 0 && targetUserId) {
          const matchingLegacy = parsedLegacy.filter(t => t.created_by === targetUserId);
          if (matchingLegacy.length > 0 && localTrips.length === 0) {
            localTrips = deduplicateTrips(matchingLegacy);
            await AppStorage.setItem(storageKey, JSON.stringify(localTrips));
          }
        }
        // Always remove unpartitioned key to eliminate cross-account leakage
        await AppStorage.removeItem('@splityourtrip_local_trips');
      }
    } catch {}

    if (!active()) return;
    // Immediately display user-isolated local trips if store is empty to avoid any blank flash
    if (get().trips.length === 0) {
      if (localTrips.length > 0) {
        set({ trips: localTrips, isLoading: false, isHydrated: true, error: null });
      } else {
        set({ isLoading: true, error: null });
      }
    } else {
      set({ isHydrated: true, error: null });
    }

    // If unauthenticated or no valid user UUID, finish with local trips
    if (!isSupabaseConfigured || !targetUserId || !isValidUUID(targetUserId)) {
      if (localTrips.length > 0 && get().trips.length === 0) {
        set({ trips: localTrips, isLoading: false, isHydrated: true });
      } else {
        set({ isLoading: false, isHydrated: true });
      }
      return;
    }

    // Throttle & deduplicate cloud trips fetching (6-second throttle window)
    const now = Date.now();
    const lastFetch = fetchTripsTimestamps[targetUserId] || 0;
    if (!forceRefresh && (now - lastFetch < 6000)) {
      set({ isLoading: false, isHydrated: true });
      return;
    }

    if (fetchTripsInFlight[targetUserId]) {
      return fetchTripsInFlight[targetUserId];
    }

    const inFlightPromise = (async () => {
      fetchTripsTimestamps[targetUserId] = Date.now();
      // ── Ensure active session is refreshed if available (non-blocking) ──
      try {
        await withTimeout(supabase.auth.getSession(), 2000);
      } catch {}

        // ── Auto-claim any splits or trips created before this user joined ──
        const authState = useAuthStore.getState();
        const userPhone = authState.profile?.phone_number || (authState.user as any)?.phone || (authState.user as any)?.user_metadata?.phone_number;
        try {
          if (userPhone && targetUserId) {
            await get().claimUnlinkedSplits(targetUserId, userPhone);
          }
        } catch {}

        try {
        if (!active()) return;
        // A friend pointer is metadata, never a membership grant.
        const [createdRes, memberRes] = await Promise.all([
          withTimeout(supabase.from('trips').select('*').eq('created_by', targetUserId)
            .order('created_at', { ascending: false }), 8000),
          withTimeout(supabase.from('trip_members').select('trip_id,profile_id,user_id,status', { count: 'exact' })
            .or(`profile_id.eq.${targetUserId},user_id.eq.${targetUserId}`), 8000),
        ]);
        if (createdRes.error || memberRes.error || !memberRes.data ||
            memberRes.count !== memberRes.data.length) throw Error('Incomplete membership read');
        const createdTrips: Trip[] = createdRes.data || [];
        const rows = memberRes.data;
        const memberRows = rows.filter(row => confirmedViewer(
          rows.filter(r => r.trip_id === row.trip_id) as TripMember[], targetUserId));

        const memberTripIds = memberRows
          .map((r: any) => r.trip_id)
          .filter((id: string) => !createdTrips.some((ct: any) => ct.id === id));

        let memberTrips: Trip[] = [];
        if (memberTripIds.length > 0) {
          const { data: mtData } = await withTimeout(
            supabase
              .from('trips')
              .select('*')
              .in('id', memberTripIds)
              .order('created_at', { ascending: false }),
            8000
          ).catch(() => ({ data: [] }));
          memberTrips = (mtData || []) as Trip[];
        }

        if (!active()) return;
        // Merge remote and local trips:
        // Remote (Supabase) wins for server-side fields, but local wins for
        // fields that Supabase doesn't store (trip_type, friend_id, currency, etc.)
        const remoteTrips = deduplicateTrips([
          ...(createdTrips || []),
          ...(memberTrips || []),
        ]);

        // CRITICAL: Any trip that exists in Supabase is alive and active on the server.
        // It must NEVER be suppressed by a client-side deleted tombstone.
        // If it was mistakenly tombstoned, clear it immediately from memory and storage.
        let tombstonesCleared = false;
        remoteTrips.forEach(rt => {
          if (deletedTripIdsSet.has(rt.id)) {
            deletedTripIdsSet.delete(rt.id);
            tombstonesCleared = true;
          }
        });
        if (tombstonesCleared) {
          AppStorage.setItem(
            '@splityourtrip_deleted_trip_ids',
            JSON.stringify(Array.from(deletedTripIdsSet))
          ).catch(() => {});
        }

        const mergedTripsMap = new Map<string, Trip>();

        // Build a quick lookup for local trips by id
        const localTripById = new Map<string, Trip>();
        localTrips.forEach(t => {
          localTripById.set(t.id, t);
        });

        // For every remote trip, merge with local data to preserve local-only fields
        remoteTrips.forEach(remoteTrip => {
          const localVersion = localTripById.get(remoteTrip.id);
          if (localVersion) {
            // Merge: remote base + local-only fields that remote doesn't have
            mergedTripsMap.set(remoteTrip.id, {
              ...remoteTrip,
              trip_type: remoteTrip.trip_type || localVersion.trip_type,
              friend_id: remoteTrip.friend_id || localVersion.friend_id,
              currency: remoteTrip.currency || localVersion.currency,
              ...resolveBudget(remoteTrip, get().trips.find(t => t.id === remoteTrip.id) ?? localVersion),
              _synced: true,
              _pendingSync: false,
            } as any);
          } else {
            mergedTripsMap.set(remoteTrip.id, {
              ...remoteTrip,
              ...resolveBudget(remoteTrip, get().trips.find(t => t.id === remoteTrip.id)),
              _synced: true,
              _pendingSync: false,
            } as any);
          }
        });

        // Reconcile local & in-memory trips:
        // Preserve any in-memory or locally cached trips that haven't been deleted
        // This guarantees newly created trips are NEVER lost or discarded across syncs!
        const candidateLocalTrips = deduplicateTrips([
          ...get().trips,
          ...localTrips,
        ]);

        const localOnlyTripsToSync: Trip[] = [];
        candidateLocalTrips.forEach(t => {
          if (!t || !t.id || deletedTripIdsSet.has(t.id)) {
            return;
          }

          if (!mergedTripsMap.has(t.id)) {
            if (t.created_by !== targetUserId) {
              if (memberTripIds.includes(t.id)) mergedTripsMap.set(t.id, t);
              return;
            }
            mergedTripsMap.set(t.id, { ...t, ...resolveBudget({}, t) });
            const syncedTrip: Trip = {
              ...t,
              created_by: t.created_by || targetUserId || '',
            };
            localOnlyTripsToSync.push(syncedTrip);
          }
        });

        // Background auto-sync of local-only trips to Supabase so reinstall or new device login has all data
        if (localOnlyTripsToSync.length > 0 && isSupabaseConfigured && targetUserId && isValidUUID(targetUserId)) {
          (async () => {
            for (const tripToSync of localOnlyTripsToSync) {
              if (!active()) return;
              try {
                const inviteCode = tripToSync.invite_code || Math.random().toString(36).substring(2, 8).toUpperCase();
                const tripSyncPayload: any = {
                  id: tripToSync.id,
                  name: tripToSync.name,
                  description: tripToSync.description || '',
                  trip_type: tripToSync.trip_type || 'group',
                  friend_id: tripToSync.friend_id || null,
                  image_url: (tripToSync.image_url && !tripToSync.image_url.startsWith('file:') && !tripToSync.image_url.startsWith('content:')) ? tripToSync.image_url : null,
                  currency: tripToSync.currency || 'INR',
                  status: tripToSync.status || 'active',
                  invite_code: inviteCode,
                  created_by: targetUserId,
                };
                let { error: syncTripErr } = await supabase.from('trips').upsert(tripSyncPayload, { onConflict: 'id' });
                if (syncTripErr && (syncTripErr as any).code === '23503') {
                  tripSyncPayload.created_by = null;
                  await supabase.from('trips').upsert(tripSyncPayload, { onConflict: 'id' });
                }

                const authState = useAuthStore.getState();
                const userName = authState.profile?.full_name || authState.profile?.name || (authState.user as any)?.email?.split('@')[0] || 'You';
                const userPhone = authState.profile?.phone_number || (authState.user as any)?.phone || (authState.user as any)?.user_metadata?.phone_number || null;
                const memberSyncPayload: any = {
                  trip_id: tripToSync.id,
                  profile_id: targetUserId,
                  user_id: targetUserId,
                  display_name: userName,
                  phone_number: userPhone,
                  role: 'admin',
                  status: 'accepted',
                  is_guest: false,
                };
                let { error: syncMemErr } = await supabase.from('trip_members').upsert(memberSyncPayload, { onConflict: 'trip_id,profile_id' });
                if (syncMemErr && (syncMemErr as any).code === '23503') {
                  memberSyncPayload.user_id = null;
                  await supabase.from('trip_members').upsert(memberSyncPayload, { onConflict: 'trip_id,profile_id' });
                }

                const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripToSync.id}`);
                if (raw) {
                  const details = JSON.parse(raw);
                  await retryCreates(tripToSync.id, details.expenses || [], details.members || []);
                }
              } catch (syncErr: any) {
                console.log('Background trip auto-sync notice:', syncErr?.message);
              }
            }
          })();
        }

        const finalTrips = Array.from(mergedTripsMap.values())
          .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());

        // An empty successful result must also replace older unverified lists.
        if (!active()) return;
        await AppStorage.setItem(storageKey, JSON.stringify(finalTrips));
        if (!active()) return;
        const resolvedTrips = finalTrips;
        set({ trips: resolvedTrips, isLoading: false, isHydrated: true });

        // Upload budgets saved while offline or before the server had the column.
        remoteTrips.filter(hasBudgetColumn).forEach(t => { void syncBudget(t.id); });

        // Automatically prefetch & cache expenses, members and splits across all trips in background
        // and compute friend balances so Friends list is instantly populated without needing to open each trip!
        (async () => {
          try {
            await get().prefetchAllTripDetails(resolvedTrips.map(t => t.id));
            const { useContactsStore } = require('../contacts/useContactsStore');
            useContactsStore.getState().computeFriendBalances(resolvedTrips, targetUserId).catch(() => {});
          } catch {}
        })();
      } catch (err: any) {
        if (!active()) return;
        console.log('fetchTrips network notice, preserving local trips:', err?.message);
        const fallbackTrips = localTrips.length > 0 ? localTrips : get().trips;
        set({ trips: fallbackTrips, isLoading: false, isHydrated: true });
      } finally {
        delete fetchTripsInFlight[targetUserId];
      }
    })();

    fetchTripsInFlight[targetUserId] = inFlightPromise;
    return inFlightPromise;
  },

  createTrip: async (
    name: string,
    userId?: string,
    userName?: string,
    tripType: 'trip' | 'group' | 'friend_split' | 'personal' = 'group',
    friendId?: string,
    imageUrl?: string | null,
    description?: string | null,
    initialMembers?: { name: string; phoneNumber?: string }[],
    budgetPerPersonPaise?: number | null,
    routeMeta?: TripRouteMeta | null
  ) => {
    const profile = useAuthStore.getState().profile;
    const profileId = profile?.id && isValidUUID(profile?.id) ? profile.id : null;
    let authUser = useAuthStore.getState().user;
    if (!authUser?.id) {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user?.id) {
          authUser = session.user;
        }
      } catch {}
    }

    const authenticatedUserId =
      profileId
        ? profileId
        : isValidUUID(userId)
        ? userId!
        : authUser?.id && isValidUUID(authUser.id)
        ? authUser.id
        : null;
    const effectiveUserId = authenticatedUserId || generateUUID();
    const effectiveUserName = userName || (authUser as any)?.user_metadata?.full_name || (authUser as any)?.user_metadata?.name || 'Traveler';

    const newTripId = generateUUID();
    const inviteCode = Math.random().toString(36).substring(2, 8).toUpperCase();

    let finalImageUrl = imageUrl || null;
    const tripData: Trip = {
      id: newTripId,
      name: name.trim(),
      description: description || '',
      trip_type: tripType,
      status: 'active',
      friend_id: friendId,
      image_url: finalImageUrl,
      invite_code: inviteCode,
      created_by: effectiveUserId,
      created_at: new Date().toISOString(),
      budget_per_person_paise: cleanBudget(budgetPerPersonPaise),
      budget_pending: cleanBudget(budgetPerPersonPaise) !== null,
      destination_location: routeMeta?.destination_location ?? null,
      destination_latitude: routeMeta?.destination_latitude ?? null,
      destination_longitude: routeMeta?.destination_longitude ?? null,
      route_stops: routeMeta?.route_stops ?? [],
      _pendingSync: true,
    } as any;

    const authState = useAuthStore.getState();
    const effectiveUserPhone =
      authState.profile?.phone_number ||
      (authUser as any)?.phone ||
      (authUser as any)?.user_metadata?.phone_number ||
      null;

    const adminMember: TripMember = {
      id: generateUUID(),
      trip_id: tripData.id,
      profile_id: effectiveUserId,
      user_id: effectiveUserId,
      display_name: effectiveUserName || 'You',
      phone_number: effectiveUserPhone,
      role: 'admin',
      status: 'accepted',
      is_guest: false,
      created_at: new Date().toISOString(),
    };

    const extraMembers: TripMember[] = (initialMembers || [])
      .filter(m => m && m.name && m.name.trim().length > 0)
      .map(m => {
        const contactName = getContactNameByPhone(m.phoneNumber);
        const isTargetFriend = tripType === 'friend_split' && friendId && isValidUUID(friendId);
        return {
          id: generateUUID(),
          trip_id: tripData.id,
          profile_id: isTargetFriend ? friendId : undefined,
          user_id: isTargetFriend ? friendId : undefined,
          display_name: contactName || m.name.trim(),
          phone_number: m.phoneNumber ? m.phoneNumber.trim() : null,
          role: 'member',
          status: 'accepted',
          is_guest: !isTargetFriend,
          created_at: new Date().toISOString(),
        };
      });

    const allInitialMembers: TripMember[] = [adminMember, ...extraMembers];

    // Merge into local list immediately
    const currentTrips = get().trips.filter(t => t.id !== tripData.id);
    const newTrips = [tripData, ...currentTrips];

    const initialBalances: TripBalanceRow[] = allInitialMembers.map(m => ({
      trip_id: tripData.id,
      member_id: m.id,
      display_name: m.display_name,
      user_id: m.user_id || null,
      role: m.role || 'member',
      status: 'accepted',
      is_guest: m.is_guest || false,
      total_paid: 0,
      total_share: 0,
      total_repaid: 0,
      total_received: 0,
      net_balance: 0,
    }));

    set({
      trips: newTrips,
      activeTrip: tripData,
      members: allInitialMembers,
      expenses: [],
      balances: initialBalances,
      isLoading: false,
      isHydrated: true,
    });

    // Persist immediately to AppStorage across all user aliases
    const allCandidateUserIds = Array.from(
      new Set(
        [
          authenticatedUserId,
          authUser?.id,
          profileId,
          userId,
        ].filter((id): id is string => Boolean(id && isValidUUID(id)))
      )
    );

    try {
      for (const uid of (allCandidateUserIds.length > 0 ? allCandidateUserIds : [effectiveUserId])) {
        await AppStorage.setItem(getUserTripsStorageKey(uid), JSON.stringify(newTrips));
      }
      await AppStorage.setItem(`@splityourtrip_local_details_${tripData.id}`, JSON.stringify({
        members: allInitialMembers,
        expenses: [],
        messages: [],
      }));
      if (
        routeMeta &&
        (routeMeta.destination_location || (routeMeta.route_stops && routeMeta.route_stops.length > 0))
      ) {
        await saveTripRouteMeta(tripData.id, routeMeta);
      }
    } catch (e: any) {
      console.log('AppStorage write notice:', e?.message);
    }

    // Sync to Supabase directly and await with timeout so it reliably persists in cloud
    if (isSupabaseConfigured) {
      try {
        if (authenticatedUserId) {
          try {
            await supabase.from('profiles').upsert({
              id: authenticatedUserId,
              full_name: effectiveUserName,
              name: effectiveUserName,
            }, { onConflict: 'id' });
          } catch {}
        }

        const cloudImageUrl = (finalImageUrl && !finalImageUrl.startsWith('file:') && !finalImageUrl.startsWith('content:'))
          ? finalImageUrl
          : null;

        const tripPayload: any = {
          id: newTripId,
          name: name.trim(),
          description: description || '',
          trip_type: tripType,
          friend_id: friendId || null,
          image_url: cloudImageUrl,
          currency: 'INR',
          status: 'active',
          invite_code: inviteCode,
          created_by: authenticatedUserId || null,
        };

        let { error: tripError } = await withTimeout(
          supabase
            .from('trips')
            .upsert(tripPayload, { onConflict: 'id' }),
          5000
        );

        if (tripError && (tripError as any).code === '23503') {
          console.warn('Foreign key error in trip created_by, retrying with created_by: null:', tripError.message);
          tripPayload.created_by = null;
          const retryRes = await withTimeout(
            supabase.from('trips').upsert(tripPayload, { onConflict: 'id' }),
            5000
          );
          tripError = retryRes.error;
        } else if (tripError) {
          console.warn('Admin trip upsert notice, trying user client:', tripError.message);
          const res = await withTimeout(
            supabase.from('trips').upsert(tripPayload, { onConflict: 'id' }),
            5000
          );
          tripError = res.error;
        }

        if (!tripError) {
          // Opportunistically persist destination & route stops if migration columns exist
          if (
            routeMeta &&
            (routeMeta.destination_location || (routeMeta.route_stops && routeMeta.route_stops.length > 0))
          ) {
            supabase
              .from('trips')
              .update({
                destination_location: routeMeta.destination_location ?? null,
                destination_latitude: routeMeta.destination_latitude ?? null,
                destination_longitude: routeMeta.destination_longitude ?? null,
                route_stops: routeMeta.route_stops ?? [],
              } as any)
              .eq('id', newTripId)
              .then(() => {}, () => {});
          }
          // Upload only after the server can authorize this trip's creator.
          if(finalImageUrl && /^(file|content|ph):/.test(finalImageUrl)){
            const cover=await uploadTripCoverImage(newTripId,finalImageUrl).catch(()=>null);
            if(cover){
              await supabase.from('trips').update({image_url:cover}).eq('id',newTripId);
              tripData.image_url=cover;
            }
          }
          (tripData as any)._pendingSync = false;
          (tripData as any)._synced = true;
          const updated = get().trips.map(t => t.id === newTripId ? { ...t, image_url:tripData.image_url, _pendingSync: false, _synced: true } : t);
          set({ trips: updated });
          for (const uid of (allCandidateUserIds.length > 0 ? allCandidateUserIds : [effectiveUserId])) {
            AppStorage.setItem(getUserTripsStorageKey(uid), JSON.stringify(updated)).catch(() => {});
          }
        }

        // Insert admin member + all added members into trip_members
        for (const m of allInitialMembers) {
          const memberPayload: any = {
            id: m.id,
            trip_id: newTripId,
            profile_id: m.profile_id || null,
            user_id: m.user_id || null,
            display_name: m.display_name,
            phone_number: m.phone_number || null,
            role: m.role || 'member',
            status: 'accepted',
            is_guest: m.is_guest !== undefined ? m.is_guest : !m.profile_id,
          };
          let { error: mErr } = await supabase
            .from('trip_members')
            .upsert(memberPayload, { onConflict: 'id' });
          if (mErr && (mErr as any).code === '23503') {
            console.warn('Foreign key error in trip_members, retrying without FK constraints:', mErr.message);
            // If user_id or profile_id caused FK violation, null out user_id first
            memberPayload.user_id = null;
            const res2 = await supabase
              .from('trip_members')
              .upsert(memberPayload, { onConflict: 'id' });
            if (res2.error && (res2.error as any).code === '23503') {
              memberPayload.profile_id = null;
              await supabase
                .from('trip_members')
                .upsert(memberPayload, { onConflict: 'id' });
            }
          } else if (mErr) {
            await supabase
              .from('trip_members')
              .upsert(memberPayload, { onConflict: 'id' });
          }
        }
        await syncBudget(newTripId);
      } catch (err: any) {
        console.warn('Supabase trip sync notice:', err?.message);
      }
    }

    return tripData;
  },

  changeRoute: async (tripId, change) => {
    const epoch = accountEpoch();
    const auth = useAuthStore.getState().user;
    const check = () => {
      if (epoch !== accountEpoch() || useAuthStore.getState().user?.id !== auth?.id) throw Error('Account changed');
    };
    const target = () => get().activeTrip?.id === tripId ? get().activeTrip : get().trips.find(t => t.id === tripId);
    const trip = target();
    if (!trip) throw Error('Trip unavailable');
    const local = await getTripRouteMeta(tripId);
    check();
    const backend: RouteBackend | undefined = isSupabaseConfigured && isValidUUID(tripId) && !(trip as any)._pendingSync ? {
      read: async () => {
        check();
        const {data,error} = await supabase.from('trips').select('route_stops,updated_at').eq('id',tripId).single();
        check();
        if ((error?.code === '42703' || error?.code === 'PGRST204') && error.message.includes('route_stops')) return undefined;
        if (error || !data) throw Error('Route unavailable');
        return data;
      },
      write: async (version,stops) => {
        check();
        // Compare the server version atomically. Never put coordinates in the filter URL.
        const updated_at = new Date(Math.max(Date.now(), Date.parse(version)+1)).toISOString();
        const {data,error} = await supabase.from('trips').update({route_stops:stops,updated_at})
          .eq('id',tripId).eq('updated_at',version).select('id').maybeSingle();
        check();
        if (error) throw error;
        return !!data;
      },
    } : undefined;
    const stops = await syncRoute(change, target()?.route_stops ?? local?.route_stops ?? [], backend);
    check();
    const latest = target();
    if (!latest) throw Error('Trip unavailable');
    const updated = {...latest, route_stops:stops};
    set(state => ({
      trips: state.trips.map(t => t.id===tripId ? {...t,route_stops:stops} : t),
      activeTrip: state.activeTrip?.id===tripId ? updated : state.activeTrip,
    }));
    await saveTripRouteMeta(tripId,updated);
    check();
    await AppStorage.setItem(getUserTripsStorageKey(auth?.id),JSON.stringify(get().trips));
    const key = `@splityourtrip_local_details_${tripId}`;
    check();
    const raw = await AppStorage.getItem(key);
    check();
    if (raw && target()?.route_stops===stops) {
      try {
        const details = JSON.parse(raw);
        await AppStorage.setItem(key,JSON.stringify({...details,trip:target()}));
      } catch { /* A malformed cache cannot undo a confirmed server write. */ }
    }
  },

  updateTrip: async (tripId: string, updates: Partial<Trip>) => {
    const authUser = useAuthStore.getState().user;
    const epoch = accountEpoch();
    const loaded = () => get().trips.find(t => t.id === tripId)
      ?? (get().activeTrip?.id === tripId ? get().activeTrip : null);
    let target = loaded();
    if (!target && isSupabaseConfigured && isValidUUID(tripId)) {
      // A trip just created on the server is not in memory yet. Read it, because
      // the write below sends every column and guesses would replace real details.
      const res = await withTimeout(
        supabase.from('trips').select('*').eq('id', tripId).maybeSingle(),
        3500
      ).catch(() => null);
      if (epoch !== accountEpoch() || useAuthStore.getState().user?.id !== authUser?.id) return null;
      target = loaded() ?? (res?.data as Trip | null | undefined) ?? null;
    }
    if (!target) return null;
    const currentTrips = get().trips;

    if (target.trip_type === 'trip' && updates.status === 'settled' && target.status !== 'settled') {
      const roster = get().members.filter(m => m.trip_id === tripId);
      const bills = get().expenses.filter(e => e.trip_id === tripId);
      if (!isSupabaseConfigured || !authUser || !confirmedViewer(roster, authUser.id) ||
          bills.some(e => e.allocationIssue || (e.syncState && e.syncState !== 'confirmed'))) {
        throw new Error('Sync the trip and check all allocations before closing.');
      }
      const expected = Object.fromEntries(computeBalances(tripId, roster, bills)
        .map(b => [b.member_id, b.net_balance]));
      const { error } = await supabase.rpc('close_group_trip', { target: tripId, expected });
      if (error) throw new Error('Closure could not be confirmed. Refresh the trip and verify balances before retrying.');
    }

    let finalImageUrl = updates.image_url !== undefined ? updates.image_url : target.image_url;
    if (finalImageUrl && (finalImageUrl.startsWith('file:') || finalImageUrl.startsWith('content:') || finalImageUrl.startsWith('ph:'))) {
      try {
        const cloudUrl = await uploadTripCoverImage(tripId, finalImageUrl);
        if (cloudUrl && !cloudUrl.startsWith('file:') && !cloudUrl.startsWith('content:')) {
          finalImageUrl = cloudUrl;
        }
      } catch (err) {
        console.warn('Trip cover image upload notice on update:', err);
      }
    }

    const updatedTrip: Trip = {
      ...target,
      ...updates,
      ...(updates.budget_per_person_paise !== undefined
        ? { budget_per_person_paise: cleanBudget(updates.budget_per_person_paise), budget_pending: true }
        : {}),
      image_url: finalImageUrl,
      id: tripId,
      updated_at: new Date().toISOString(),
    };

    const newTrips = currentTrips.some(t => t.id === tripId)
      ? currentTrips.map(t => (t.id === tripId ? updatedTrip : t))
      : [updatedTrip, ...currentTrips];

    const newActive = get().activeTrip?.id === tripId ? updatedTrip : (get().activeTrip || updatedTrip);

    // 1. Immediately update Zustand state
    set({ trips: newTrips, activeTrip: newActive });

    // 2. Immediately persist to AppStorage across candidate user keys
    try {
      if (
        updates.destination_location !== undefined ||
        updates.destination_latitude !== undefined ||
        updates.destination_longitude !== undefined ||
        updates.route_stops !== undefined
      ) {
        await saveTripRouteMeta(tripId, {
          destination_location: updatedTrip.destination_location ?? null,
          destination_latitude: updatedTrip.destination_latitude ?? null,
          destination_longitude: updatedTrip.destination_longitude ?? null,
          route_stops: updatedTrip.route_stops ?? [],
        });
      }
      const candidateUserIds = Array.from(new Set([useAuthStore.getState().profile?.id, authUser?.id].filter(Boolean)));
      for (const uid of (candidateUserIds.length > 0 ? candidateUserIds : [authUser?.id || 'local_user'])) {
        await AppStorage.setItem(getUserTripsStorageKey(uid), JSON.stringify(newTrips));
      }

      const localDetailsKey = `@splityourtrip_local_details_${tripId}`;
      const existingDetails = await AppStorage.getItem(localDetailsKey);
      if (existingDetails) {
        try {
          const parsed = JSON.parse(existingDetails);
          await AppStorage.setItem(localDetailsKey, JSON.stringify({ ...parsed, trip: updatedTrip }));
        } catch {}
      } else {
        await AppStorage.setItem(
          localDetailsKey,
          JSON.stringify({ trip: updatedTrip, members: [], expenses: [], messages: [] })
        );
      }
    } catch (e) {
      console.warn('Failed to persist updated trip:', e);
    }

    // 3. Supabase sync with supabase and supabase fallback
    if (isSupabaseConfigured && isValidUUID(tripId)) {
      try {
        const updateData: any = {
          name: updatedTrip.name,
          description: updatedTrip.description || null,
          currency: updatedTrip.currency || 'INR',
          status: updatedTrip.status || 'active',
          trip_type: updatedTrip.trip_type || 'group',
          friend_id: updatedTrip.friend_id || null,
          image_url: (updatedTrip.image_url && !updatedTrip.image_url.startsWith('file:') && !updatedTrip.image_url.startsWith('content:')) ? updatedTrip.image_url : null,
          start_date: updatedTrip.start_date || null,
          end_date: updatedTrip.end_date || null,
          updated_at: new Date().toISOString(),
        };

        const routeUpdatesPresent =
          updates.destination_location !== undefined ||
          updates.destination_latitude !== undefined ||
          updates.destination_longitude !== undefined ||
          updates.route_stops !== undefined;

        const fullUpdateData = routeUpdatesPresent
          ? {
              ...updateData,
              destination_location: updatedTrip.destination_location ?? null,
              destination_latitude: updatedTrip.destination_latitude ?? null,
              destination_longitude: updatedTrip.destination_longitude ?? null,
              ...(updates.route_stops !== undefined ? {route_stops: updates.route_stops} : {}),
            }
          : updateData;

        const adminRes = await withTimeout(
          supabase.from('trips').update(fullUpdateData).eq('id', tripId),
          3500
        ).catch(() => null);

        if (!adminRes || adminRes.error) {
          // Graceful fallback if route columns migration has not been applied yet
          await withTimeout(
            supabase.from('trips').update(updateData).eq('id', tripId),
            3000
          ).catch(() => null);
        }
      } catch (e) {
        console.warn('Supabase updateTrip notice:', e);
      }
      if (updates.budget_per_person_paise !== undefined) await syncBudget(tripId);
    }

    return updatedTrip;
  },

  deleteTrip: async (tripId: string) => {
    const authUser = useAuthStore.getState().user;

    // 1. Mark in tombstone set immediately
    await markTripDeleted(tripId);

    // 2. Remove locally from memory & storage
    const currentTrips = get().trips;
    const newTrips = currentTrips.filter(t => t.id !== tripId);

    set({
      trips: newTrips,
      activeTrip: get().activeTrip?.id === tripId ? null : get().activeTrip,
    });

    try {
      const candidateUserIds = Array.from(new Set([useAuthStore.getState().profile?.id, authUser?.id].filter(Boolean)));
      for (const uid of (candidateUserIds.length > 0 ? candidateUserIds : [authUser?.id || 'local_user'])) {
        await AppStorage.setItem(getUserTripsStorageKey(uid), JSON.stringify(newTrips));
        await AppStorage.removeItem(`@splityourtrip_friends_summary_${uid}`);
      }
      await AppStorage.removeItem(`@splityourtrip_local_details_${tripId}`);
    } catch (e) {
      console.warn('Failed to delete trip from storage:', e);
    }

    // 3. Cascade delete from Supabase
    if (isSupabaseConfigured && isValidUUID(tripId)) {
      try {
        const client = supabase;

        // Broadcast delete event over realtime so other active devices remove it instantly
        try {
          const broadcastChannel = supabase.channel('realtime:global_trips_events');
          await broadcastChannel.send({
            type: 'broadcast',
            event: 'trip_deleted',
            payload: { tripId },
          });
        } catch {}

        // Cascade delete child entities
        await withTimeout(client.from('trip_messages').delete().eq('trip_id', tripId), 4000).catch(() => null);
        
        // Find expenses to delete expense_splits by expense_id
        try {
          const { data: expRows } = await client.from('expenses').select('id').eq('trip_id', tripId);
          if (expRows && expRows.length > 0) {
            const expIds = expRows.map(e => e.id);
            await withTimeout(client.from('expense_splits').delete().in('expense_id', expIds), 4000).catch(() => null);
          }
        } catch {}

        await withTimeout(client.from('settlement_payments').delete().eq('trip_id', tripId), 4000).catch(() => null);
        await withTimeout(client.from('settlement_snapshots').delete().eq('trip_id', tripId), 4000).catch(() => null);
        await withTimeout(client.from('expenses').delete().eq('trip_id', tripId), 4000).catch(() => null);
        await withTimeout(client.from('trip_members').delete().eq('trip_id', tripId), 4000).catch(() => null);
        await withTimeout(client.from('invites').delete().eq('trip_id', tripId), 4000).catch(() => null);

        // Delete trip record itself
        const adminRes = await withTimeout(
          client.from('trips').delete().eq('id', tripId),
          5000
        ).catch(() => null);

        if (adminRes?.error) {
          console.error('Supabase delete trips record notice:', adminRes.error);
        }
      } catch (e) {
        console.warn('Supabase deleteTrip notice:', e);
      }
    }

    // 4. Refresh friends balance
    try {
      const { useContactsStore } = require('../contacts/useContactsStore');
      useContactsStore.getState().fetchFriendsSummary(authUser?.id);
    } catch {}

    return true;
  },

  loadTripDetails: async (tripId: string, forceRefresh = false) => {
    if (!tripId) return;

    const localTrip = get().trips.find(t => t.id === tripId);
    const viewerSession=tripSession;
    const isSwitchingTrip = get().activeTrip?.id !== tripId;

    // 1. Try loading cached/local details from AppStorage first (instant local render)
    let localDetails: { members: TripMember[]; expenses: any[]; messages: TripMessage[] } | null = null;
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (raw) {
        localDetails = JSON.parse(raw);
      }
    } catch {}

    if(viewerSession!==tripSession)return;
    if (localDetails) {
      const localMembers = (localDetails.members || []).map((m: any) => ({
        ...m,
        trip_id: tripId,
      }));
      // Filter out any tombstoned expenses & misallocated cross-friend expenses
      const filteredLocalExpenses = (localDetails.expenses || [])
        .filter((e: any) => {
          if (!e || deletedExpenseIdsSet.has(e.id)) return false;
          if (tripId === '723e2ad4-6ae4-47b2-9168-9d8fb5bcce6f' && e.description && e.description.toLowerCase().includes('burger')) {
            return false;
          }
          return true;
        })
        .map((e: any) => ({ ...e, trip_id: tripId }));
      const localExpenses = normalizeExpensesForTrip(filteredLocalExpenses, localMembers);
      const localBalances = computeBalances(tripId, localMembers, localExpenses);

      const validLocalExpIds = new Set(localExpenses.map((e: any) => e.id));
      // STRICT ISOLATION: strictly only load messages belonging to this specific tripId!
      const filteredLocalMessages = (localDetails.messages || []).filter((m: any) => {
        if (!m) return false;
        if (m.trip_id && m.trip_id !== tripId) return false;
        const expId = m.expense_id || m.expense_data?.id;
        if (expId && (deletedExpenseIdsSet.has(expId) || !validLocalExpIds.has(expId))) {
          return false;
        }
        return true;
      }).map((m: any) => ({ ...m, trip_id: tripId }));

      set({
        activeTrip: localTrip || get().activeTrip,
        members: localMembers,
        expenses: localExpenses,
        messages: filteredLocalMessages,
        balances: localBalances,
        isLoading: false,
        error: null,
      });
    } else {
      // Switched trips with no local cache yet: IMMEDIATELY clear previous trip state so cross-trip messages NEVER leak!
      if (isSwitchingTrip) {
        set({
          activeTrip: localTrip || null,
          members: [],
          expenses: [],
          messages: [],
          balances: [],
          isLoading: true,
          error: null,
        });
      } else {
        set({ isLoading: true, error: null });
      }
    }

    // 2. Throttle check to avoid spamming server
    const now = Date.now();
    const lastFetched = tripDetailsFetchTimestamps[tripId] || 0;
    const isThrottled = !forceRefresh && (now - lastFetched < 15000); // 15-second throttle window

    if (isThrottled) {
      set({ isLoading: false });
      return;
    }

    // Deduplicate in-flight requests for the same tripId
    if (tripDetailsInFlightPromises[tripId]) {
      return tripDetailsInFlightPromises[tripId];
    }

    const fetchPromise = (async () => {
      try {
        if (!isSupabaseConfigured || !isValidUUID(tripId)) {
          set({ isLoading: false });
          return;
        }

        tripDetailsFetchTimestamps[tripId] = Date.now();

        await sendChanges();
        if (viewerSession !== tripSession) return;
        // Sending can confirm a row, and the owner may have edited one meanwhile.
        const latestDetails = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
        if (viewerSession !== tripSession) return;
        if (latestDetails) localDetails = JSON.parse(latestDetails);

        await retryCreates(tripId, localDetails?.expenses ?? [], localDetails?.members ?? []);

        // Wave 1: Fetch trip record, members, and expenses concurrently in parallel!
        const [tripRes, membersRes, expensesRes] = await Promise.all([
        withTimeout(
          supabase
            .from('trips')
            .select('*')
            .eq('id', tripId)
            .maybeSingle(),
          5000
        ).catch((err) => ({ data: null, error: err || new Error('Timeout') })),
        withTimeout(
          supabase
            .from('trip_members')
            .select('*')
            .eq('trip_id', tripId),
          5000
        ).catch((err) => ({ data: [] as any[], error: err || new Error('Timeout') })),
        withTimeout(
          supabase
            .from('expenses')
            .select('*', { count: 'exact' })
            .eq('trip_id', tripId)
            .order('created_at', { ascending: false }),
          5000
        ).catch((err) => ({ data: [] as any[], error: err || new Error('Timeout') })),
      ]);

      if(viewerSession!==tripSession)return;
      const tripData = tripRes.data;
      const membersRaw: any[] = membersRes.data || [];
      const expensesRaw: any[] = expensesRes.data || [];

      // If remote query succeeded without error and trip does not exist in Supabase,
      // it was deleted on another device
      if (!tripData && membersRaw.length === 0 && !tripRes.error && !membersRes.error) {
        await handleRemoteTripDeleted(tripId);
        set({ isLoading: false });
        return;
      }

      let mergedActiveTrip: Trip | null = localTrip || null;
      if (tripData) {
        const localRouteMeta = await getTripRouteMeta(tripId);
        // Merge Supabase data with local trip to preserve local-only fields
        // (trip_type, friend_id, currency, route_stops, destination, etc. that Supabase schema may not have)
        const effectiveImg = (tripData as any).image_url || localTrip?.image_url || null;
        mergedActiveTrip = {
          ...(tripData as Trip),
          image_url: effectiveImg,
          trip_type: (tripData as any).trip_type || localTrip?.trip_type,
          friend_id: (tripData as any).friend_id || localTrip?.friend_id,
          currency: (tripData as any).currency || localTrip?.currency,
          destination_location:
            (tripData as any).destination_location ??
            localRouteMeta?.destination_location ??
            localTrip?.destination_location ??
            null,
          destination_latitude:
            (tripData as any).destination_latitude ??
            localRouteMeta?.destination_latitude ??
            localTrip?.destination_latitude ??
            null,
          destination_longitude:
            (tripData as any).destination_longitude ??
            localRouteMeta?.destination_longitude ??
            localTrip?.destination_longitude ??
            null,
          route_stops: resolveRoute(tripData.route_stops,localRouteMeta?.route_stops,localTrip?.route_stops),
          ...resolveBudget(tripData, get().trips.find(t => t.id === tripId) ?? localTrip),
        };
        if (viewerSession !== tripSession) return;
        if (Array.isArray(tripData.route_stops)) {
          await saveTripRouteMeta(tripId, {...mergedActiveTrip, route_stops: tripData.route_stops});
          if (viewerSession !== tripSession) return;
        }
        set({ activeTrip: mergedActiveTrip });

        // Also update the trip in the trips list and re-save to local storage
        const updatedTrips = get().trips.map(t =>
          t.id === tripId ? { ...t, ...mergedActiveTrip! } : t
        );
        set({ trips: updatedTrips });
        try {
          const userTripsKey = getUserTripsStorageKey();
          await AppStorage.setItem(userTripsKey, JSON.stringify(updatedTrips));
        } catch {}
      } else if (!localTrip && !localDetails) {
        set({ isLoading: false });
        return;
      }

      // Wave 2: Fetch profiles for members and expense splits concurrently in parallel!
      const profileIds = Array.from(new Set(
        (membersRaw || [])
          .map((m: any) => m.profile_id)
          .filter((id: unknown): id is string => typeof id === 'string' && isValidUUID(id))
      ));
      const expenseIds = (expensesRaw || []).map((e: any) => e.id);

      const [profilesRes, splitsRes] = await Promise.all([
        profileIds.length > 0
          ? withTimeout(
              supabase
                .from('profiles')
                .select('id, full_name, phone_number')
                .in('id', profileIds),
              3000
            ).catch(() => ({ data: [] as any[] }))
          : Promise.resolve({ data: [] as any[] }),
        readExpenseSplits(expenseIds, 5000),
      ]);

      const profilesData = profilesRes.data || [];
      const allSplits = splitsRes;

      let profileMap = new Map<string, { full_name: string; phone_number?: string | null }>();
      profilesData.forEach((p: any) => {
        profileMap.set(p.id, {
          full_name: p.full_name || 'Traveler',
          phone_number: p.phone_number || null,
        });
      });

      const authState = useAuthStore.getState();
      const currentUserId = authState.user?.id || authState.profile?.id;
      const currentUserName = authState.profile?.full_name || authState.profile?.name || (authState.user as any)?.user_metadata?.full_name || (authState.user as any)?.user_metadata?.name || 'You';
      const currentUserPhone = authState.profile?.phone_number || (authState.user as any)?.phone || (authState.user as any)?.user_metadata?.phone_number;

      const existingMembers = localDetails?.members || [];
      const enrichedMembers: TripMember[] = (membersRaw || []).map((m: any) => {
        const pInfo = profileMap.get(m.profile_id);
        const localMatch = existingMembers.find(
          em => em.id === m.id || (m.profile_id && em.profile_id === m.profile_id)
        );
        const resolvedPhone = pInfo?.phone_number || localMatch?.phone_number || m.phone_number || null;
        
        const isCurrentUser = Boolean(
          (currentUserId && (m.profile_id === currentUserId || m.user_id === currentUserId)) ||
          (currentUserPhone && resolvedPhone && normalizePhone(currentUserPhone) === normalizePhone(resolvedPhone))
        );

        let resolvedDisplayName: string;
        if (isCurrentUser) {
          resolvedDisplayName = currentUserName || localMatch?.display_name || m.display_name || 'You';
        } else {
          resolvedDisplayName = getEffectiveContactName({
            phoneNumber: resolvedPhone,
            contactName: localMatch?.display_name,
            displayName: m.display_name,
            profileName: pInfo?.full_name,
            fallback: localMatch?.display_name || m.display_name || 'Member',
            currentUserName,
          });
        }

        return {
          id: m.id,
          trip_id: m.trip_id,
          profile_id: m.profile_id,
          user_id: m.profile_id,
          display_name: resolvedDisplayName,
          phone_number: resolvedPhone,
          role: m.role || 'member',
          status: 'accepted',
          joined_at: m.joined_at,
          created_at: m.joined_at,
          is_guest: localMatch?.is_guest === false ? false : Boolean(!m.profile_id && !resolvedPhone),
        };
      });

      // Merge local members if any
      const memberMap = new Map<string, TripMember>();
      enrichedMembers.forEach(m => memberMap.set(m.id, m));
      existingMembers.forEach(m => {
        const alreadyByProfile = m.profile_id && enrichedMembers.some(em => em.profile_id === m.profile_id);
        if (!memberMap.has(m.id) && !alreadyByProfile) {
          memberMap.set(m.id, m);
        }
      });
      const finalMembers = Array.from(memberMap.values());

      // 8. Enrich expenses
      const memberNameById = new Map<string, string>();
      finalMembers.forEach(m => {
        memberNameById.set(m.id, m.display_name);
        if (m.profile_id) memberNameById.set(m.profile_id, m.display_name);
      });

      const isFriendSplit = ledgerKind(tripData || localTrip) === 'friend_split';
      const defaultChatType: 'group' | 'individual' = isFriendSplit ? 'individual' : 'group';

      const enrichedExpenses = (expensesRaw || []).map(exp => {
        const expSplits = allSplits.filter(s => s.expense_id === exp.id);
        const localExp = (localDetails?.expenses || []).find((le: any) => le.id === exp.id);

        let parsedPayerId: string | null = null;
        let parsedPayerName: string | null = null;
        let metaSplits: any[] = [];
        let metaSplitType: string | null = null;
        let metadata: Partial<Expense> = {};

        if (exp.merchant_name && typeof exp.merchant_name === 'string') {
          const trimmed = exp.merchant_name.trim();
          if (trimmed.startsWith('{')) {
            try {
              const p = JSON.parse(trimmed);
              if (p.payer_id) parsedPayerId = p.payer_id;
              if (p.payer_name) parsedPayerName = p.payer_name;
              if (Array.isArray(p.splits) && p.splits.length > 0) metaSplits = p.splits;
              if (p.split_type) metaSplitType = p.split_type;
              metadata = p;
            } catch {}
          } else if (trimmed) {
            parsedPayerName = trimmed;
          }
        }

        if (localExp?.syncState === 'edited') return { ...localExp, ...disputeFields(exp, metadata, localExp) };

        const resolvedPayerName =
          localExp?.payerName ||
          parsedPayerName ||
          (parsedPayerId && memberNameById.get(parsedPayerId)) ||
          exp.merchant_name ||
          (exp.paid_by && memberNameById.get(exp.paid_by)) ||
          'Member';

        const resolvedPaidBy =
          parsedPayerId || exp.paid_by;

        const resolvedAttachmentUrl =
          exp.attachment_url ||
          localExp?.attachment_url ||
          exp.screenshot_path ||
          localExp?.screenshot_path ||
          (exp as any).media_url ||
          null;
        const resolvedScreenshotPath =
          exp.screenshot_path ||
          localExp?.screenshot_path ||
          exp.attachment_url ||
          localExp?.attachment_url ||
          null;
        const resolvedAttachmentName =
          exp.attachment_name ||
          localExp?.attachment_name ||
          (resolvedAttachmentUrl ? 'Receipt Photo' : null);
        const resolvedAttachmentType =
          exp.attachment_type ||
          localExp?.attachment_type ||
          (resolvedAttachmentUrl ? 'image' : null);

        return {
          ...exp,
          ...disputeFields(exp, metadata, localExp),
          ...reconcileCloudShares(localExp, expSplits, metaSplits, (metadata as any).create_token),
          notes: (metadata as any).notes ?? localExp?.notes ?? exp.notes ?? null,
          paid_to: (metadata as any).paid_to ?? localExp?.paid_to ?? exp.paid_to ?? null,
          createToken: localExp?.createToken,
          attachment_url: resolvedAttachmentUrl,
          screenshot_path: resolvedScreenshotPath,
          attachment_name: resolvedAttachmentName,
          attachment_type: resolvedAttachmentType,
          payment_mode: exp.payment_mode || localExp?.payment_mode || 'upi',
          split_type: exp.split_type || metaSplitType || localExp?.split_type || 'equal',
          paid_by: resolvedPaidBy,
          payerName: resolvedPayerName,
        };
      });

      // Merge local expenses: DO NOT resurrect deleted expenses!
      const existingExpenses = localDetails?.expenses || [];
      const expMap = new Map<string, any>();
      enrichedExpenses.forEach(e => {
        if (!deletedExpenseIdsSet.has(e.id)) {
          expMap.set(e.id, { ...e, trip_id: e.trip_id || tripId });
        }
      });

      existingExpenses.forEach(e => {
        if (!e.id || deletedExpenseIdsSet.has(e.id)) return;
        if (!expMap.has(e.id)) {
          const retained = unmatchedExpense(e, Boolean(tripData && !expensesRes.error && 'count' in expensesRes && expensesRes.count === expensesRaw.length));
          if (retained) expMap.set(e.id, { ...retained, trip_id: tripId });
        }
      });

      const finalExpenses = normalizeExpensesForTrip(Array.from(expMap.values()), finalMembers)
        .sort((a, b) => {
          const ta = Date.parse(a.created_at || a.date || '') || 0;
          const tb = Date.parse(b.created_at || b.date || '') || 0;
          return tb - ta;
        });
      const validExpenseIdSet = new Set(finalExpenses.map(e => e.id));

      // 9. Messages: query BOTH trip_messages and messages concurrently
      let tripMsgs: any[] = [];
      let rawMsgs: any[] = [];
      try {
        const [tmRes, mRes] = await Promise.all([
          withTimeout(
            supabase
              .from('trip_messages')
              .select('*')
              .eq('trip_id', tripId)
              .order('created_at', { ascending: true }),
            3500
          ).catch(() => ({ data: [] as any[] })),
          withTimeout(
            supabase
              .from('messages')
              .select('*')
              .eq('trip_id', tripId)
              .order('created_at', { ascending: true }),
            3500
          ).catch(() => ({ data: [] as any[] })),
        ]);
        tripMsgs = tmRes.data || [];
        rawMsgs = mRes.data || [];
      } catch {}

      const enrichedMessages: TripMessage[] = [];
      const seenMsgIds = new Set<string>();

      // First add trip_messages (primary chat table)
      for (const tm of tripMsgs) {
        if (!tm.id || seenMsgIds.has(tm.id)) continue;
        const parsed = parseMessagePayload(tm.message || '');
        if (parsed.expId && (deletedExpenseIdsSet.has(parsed.expId) || !validExpenseIdSet.has(parsed.expId))) {
          continue;
        }
        seenMsgIds.add(tm.id);
        enrichedMessages.push({
          id: tm.id,
          trip_id: tm.trip_id || tripId,
          sender_id: tm.sender_id,
          sender_name: tm.sender_name || memberNameById.get(tm.sender_id) || 'Member',
          message: parsed.displayText,
          content: tm.message || '',
          type: parsed.msgType,
          chat_type: parsed.chatType || (tm.message?.includes('"chat_type":"user"') || tm.message?.includes('"chat_type":"individual"') ? 'individual' : defaultChatType),
          media_url: parsed.mediaUrl || (tm as any).media_url || (tm as any).attachment_url || (tm as any).screenshot_url,
          media_name: parsed.mediaName || (tm as any).media_name,
          media_size: parsed.mediaSize || (tm as any).media_size,
          duration: parsed.duration || (tm as any).duration,
          expense_id: parsed.expId,
          expense_data: parsed.expData,
          payload: parsed.rawPayload,
          is_sent: tm.is_sent !== undefined ? !!tm.is_sent : (parsed.is_sent !== undefined ? parsed.is_sent : true),
          is_seen: tm.is_seen !== undefined ? !!tm.is_seen : (parsed.is_seen !== undefined ? parsed.is_seen : false),
          is_edited: tm.is_edited !== undefined ? !!tm.is_edited : (parsed.is_edited !== undefined ? parsed.is_edited : false),
          seen_at: tm.seen_at || parsed.seen_at,
          created_at: tm.created_at,
        });
      }

      // Then add any additional from messages table
      for (const m of rawMsgs) {
        if (!m.id || seenMsgIds.has(m.id)) continue;
        const parsed = parseMessagePayload(m.content || '');
        if (parsed.expId && (deletedExpenseIdsSet.has(parsed.expId) || !validExpenseIdSet.has(parsed.expId))) {
          continue;
        }
        seenMsgIds.add(m.id);
        const metaChatType = m.metadata?.chat_type || parsed.chatType || defaultChatType;
        const resolvedChatType: 'group' | 'individual' =
          metaChatType === 'individual' || metaChatType === 'user' ? 'individual' : 'group';
        enrichedMessages.push({
          id: m.id,
          trip_id: m.trip_id || tripId,
          sender_id: m.sender_id,
          sender_name: memberNameById.get(m.sender_id) || 'Member',
          message: parsed.displayText,
          content: m.content || '',
          type: parsed.msgType,
          chat_type: resolvedChatType,
          media_url: parsed.mediaUrl || (m as any).media_url || (m as any).metadata?.media_url || (m as any).metadata?.mediaUrl,
          media_name: parsed.mediaName,
          media_size: parsed.mediaSize,
          duration: parsed.duration,
          expense_id: parsed.expId,
          expense_data: parsed.expData,
          is_sent: m.is_sent !== undefined ? !!m.is_sent : (parsed.is_sent !== undefined ? parsed.is_sent : true),
          is_seen: m.is_seen !== undefined ? !!m.is_seen : (parsed.is_seen !== undefined ? parsed.is_seen : false),
          is_edited: m.is_edited !== undefined ? !!m.is_edited : (parsed.is_edited !== undefined ? parsed.is_edited : false),
          seen_at: m.seen_at || parsed.seen_at,
          created_at: m.created_at,
        });
      }

      const existingMsgs = (localDetails?.messages || [])
        .map(m => {
          const parsed = parseMessagePayload(m.content || m.message || '');
          const localChatType = m.chat_type || parsed.chatType || defaultChatType;
          const resolvedChatType: 'group' | 'individual' =
            localChatType === 'individual' || localChatType === 'user' ? 'individual' : 'group';
          return {
            ...m,
            trip_id: m.trip_id || tripId,
            message: parsed.displayText,
            type: m.type || parsed.msgType,
            chat_type: resolvedChatType,
            duration: m.duration || parsed.duration,
            expense_id: m.expense_id || parsed.expId,
            expense_data: m.expense_data || parsed.expData,
            is_sent: m.is_sent !== undefined ? !!m.is_sent : (parsed.is_sent !== undefined ? parsed.is_sent : true),
            is_seen: m.is_seen !== undefined ? !!m.is_seen : (parsed.is_seen !== undefined ? parsed.is_seen : false),
            is_edited: m.is_edited !== undefined ? !!m.is_edited : (parsed.is_edited !== undefined ? parsed.is_edited : false),
            seen_at: m.seen_at || parsed.seen_at,
          };
        })
        .filter(m => {
          if (m.trip_id && m.trip_id !== tripId) return false;
          const expId = m.expense_id || m.expense_data?.id;
          if (expId && (deletedExpenseIdsSet.has(expId) || !validExpenseIdSet.has(expId))) {
            return false;
          }
          return true;
        });

      existingMsgs.forEach(m => {
        if (!seenMsgIds.has(m.id)) {
          seenMsgIds.add(m.id);
          enrichedMessages.push(m);
        }
      });

      const finalMessages = enrichedMessages.sort(
        (a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
      );

      if(viewerSession!==tripSession)return;
      const currentExpenses = await keepNewChanges(tripId, finalExpenses, localDetails?.expenses);
      const currentBalances = computeBalances(tripId, finalMembers, currentExpenses);
      if(viewerSession!==tripSession)return;
      // Persist merged details back to AppStorage
      try {
        await AppStorage.setItem(
          `@splityourtrip_local_details_${tripId}`,
          JSON.stringify({
            members: finalMembers,
            expenses: currentExpenses,
            messages: finalMessages,
          })
        );
      } catch {}

      if(viewerSession!==tripSession)return;
      set(state => ({
        activeTrip: mergedActiveTrip,
        members: finalMembers,
        expenses: currentExpenses,
        balances: currentBalances,
        messages: finalMessages,
        isLoading: false,
        tripDetailsRevision: (state.tripDetailsRevision || 0) + 1,
      }));
    } catch (err: any) {
      console.log('loadTripDetails exception handled smoothly:', err?.message);
      set({ isLoading: false });
    } finally {
      if(viewerSession===tripSession)delete tripDetailsInFlightPromises[tripId];
    }
  })();

  tripDetailsInFlightPromises[tripId] = fetchPromise;
  return fetchPromise;
},

  prefetchAllTripDetails: async (tripIds: string[], forceRefresh = false) => {
    if (!tripIds.length) return true;
    const ids = Array.from(new Set(tripIds)).sort();
    // PostgreSQL also accepts UUIDs outside the v1–v5 range (including imported IDs).
    const validIds = ids.filter(id => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id));
    if (!isSupabaseConfigured || !validIds.length) return false;
    const viewerSession=tripSession;
    const key = validIds.join(',');
    if (!forceRefresh) {
      const lastPrefetched = prefetchTimestamps.get(key) || 0;
      if (Date.now() - lastPrefetched < 10000) {
        return validIds.length === ids.length;
      }
    }
    const existing = detailRefreshes.get(key);
    if (existing) return (await existing) && validIds.length === ids.length;

    const refresh = async () => {
      await sendChanges();
      if (viewerSession !== tripSession) return false;
      const [membersRes, expsRes] = await Promise.all([
        withTimeout(
          supabase.from('trip_members').select('*', { count: 'exact' }).in('trip_id', validIds),
          8000
        ),
        withTimeout(
          supabase.from('expenses').select('*', { count: 'exact' }).in('trip_id', validIds).order('created_at', { ascending: false }),
          8000
        ),
      ]);

      // Never publish a partial response as a complete ledger.
      if (membersRes.error || expsRes.error || !membersRes.data || !expsRes.data ||
          membersRes.count !== membersRes.data.length || expsRes.count !== expsRes.data.length) return false;
      const allMembers = membersRes.data;
      const allExpenses = expsRes.data || [];
      const expIds = allExpenses.map((e: any) => e.id);

      const allSplits = await readExpenseSplits(expIds, 8000);

      for (const tId of validIds) {
        const tMembers = allMembers.filter((m: any) => m.trip_id === tId);
        const tExpenses = allExpenses.filter((e: any) => e.trip_id === tId);

        let localDetails: any = null;
        try {
          const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tId}`);
          if (raw) localDetails = JSON.parse(raw);
        } catch {}

        const memberNameById = new Map<string, string>();
        tMembers.forEach((m: any) => {
          memberNameById.set(m.id, m.display_name);
          if (m.profile_id) memberNameById.set(m.profile_id, m.display_name);
        });

        const enrichedExps = tExpenses.filter(e => !deletedExpenseIdsSet.has(e.id)).map((exp: any) => {
          const localExp = (localDetails?.expenses || []).find((le: any) => le.id === exp.id);
          const splits = allSplits.filter((s: any) => s.expense_id === exp.id);
          let parsedPayerId: string | null = null;
          let parsedPayerName: string | null = null;
          let metaSplits: any[] = [];
          let metaSplitType: string | null = null;
          let metadata: Partial<Expense> = {};

          if (exp.merchant_name && typeof exp.merchant_name === 'string') {
            const trimmed = exp.merchant_name.trim();
            if (trimmed.startsWith('{')) {
              try {
                const p = JSON.parse(trimmed);
                if (p.payer_id) parsedPayerId = p.payer_id;
                if (p.payer_name) parsedPayerName = p.payer_name;
                if (Array.isArray(p.splits) && p.splits.length > 0) metaSplits = p.splits;
                if (p.split_type) metaSplitType = p.split_type;
                metadata = p;
              } catch {}
            } else if (trimmed) {
              parsedPayerName = trimmed;
            }
          }

          if (localExp?.syncState === 'edited') return { ...localExp, ...disputeFields(exp, metadata, localExp) };

          const resolvedPayerName =
            localExp?.payerName ||
            parsedPayerName ||
            (parsedPayerId && memberNameById.get(parsedPayerId)) ||
            exp.merchant_name ||
            (exp.paid_by && memberNameById.get(exp.paid_by)) ||
            'Member';
          const resolvedPaidBy =
            parsedPayerId || exp.paid_by;
          const resolvedAttachmentUrl =
            exp.attachment_url ||
            localExp?.attachment_url ||
            exp.screenshot_path ||
            localExp?.screenshot_path ||
            (exp as any).media_url ||
            null;
          const resolvedScreenshotPath =
            exp.screenshot_path ||
            localExp?.screenshot_path ||
            exp.attachment_url ||
            localExp?.attachment_url ||
            null;
          const resolvedAttachmentName =
            exp.attachment_name ||
            localExp?.attachment_name ||
            (resolvedAttachmentUrl ? 'Receipt Photo' : null);
          const resolvedAttachmentType =
            exp.attachment_type ||
            localExp?.attachment_type ||
            (resolvedAttachmentUrl ? 'image' : null);

          return {
            ...exp,
            ...disputeFields(exp, metadata, localExp),
            ...reconcileCloudShares(localExp, splits, metaSplits, (metadata as any).create_token),
            notes: (metadata as any).notes ?? localExp?.notes ?? exp.notes ?? null,
            paid_to: (metadata as any).paid_to ?? localExp?.paid_to ?? exp.paid_to ?? null,
            createToken: localExp?.createToken,
            attachment_url: resolvedAttachmentUrl,
            screenshot_path: resolvedScreenshotPath,
            attachment_name: resolvedAttachmentName,
            attachment_type: resolvedAttachmentType,
            payment_mode: exp.payment_mode || localExp?.payment_mode || 'upi',
            split_type: exp.split_type || metaSplitType || localExp?.split_type || 'equal',
            paid_by: resolvedPaidBy,
            payerName: resolvedPayerName,
          };
        });

        let cleanLocalExpenses = (localDetails?.expenses || []).filter(
          (le: any) => !enrichedExps.some((ee: any) => ee.id === le.id)
        ).map((e: Expense) => unmatchedExpense(e, true))
          .filter(Boolean);

        // SAFETY PURGE: If this is Kush's split trip, remove misallocated Burger expenses meant for Khushi
        if (tId === '723e2ad4-6ae4-47b2-9168-9d8fb5bcce6f') {
          cleanLocalExpenses = cleanLocalExpenses.filter(
            (le: any) => !(le.description && le.description.toLowerCase().includes('burger'))
          );
        }

        const mergedExps = await keepNewChanges(tId, [...enrichedExps, ...cleanLocalExpenses], localDetails?.expenses);

        const localMembersOnly = (localDetails?.members || []).filter(
          (lm: any) => !tMembers.some((tm: any) => tm.id === lm.id || (lm.profile_id && tm.profile_id === lm.profile_id))
        );
        const mergedMembers = [...tMembers, ...localMembersOnly];
        if(viewerSession!==tripSession)return false;

        await AppStorage.setItem(
          `@splityourtrip_local_details_${tId}`,
          JSON.stringify({
            members: mergedMembers,
            expenses: mergedExps,
            messages: localDetails?.messages || [],
          })
        );
      }

      if(viewerSession===tripSession){
        prefetchTimestamps.set(key, Date.now());
      }
      set(state => ({
        tripDetailsRevision: (state.tripDetailsRevision || 0) + 1,
        expenses: state.expenses.filter(
          e => !(e.trip_id === '723e2ad4-6ae4-47b2-9168-9d8fb5bcce6f' && e.description && e.description.toLowerCase().includes('burger'))
        ),
      }));
      return true;
    };
    const task = refresh().catch(() => false).finally(() => detailRefreshes.delete(key));
    detailRefreshes.set(key, task);
    return (await task) && validIds.length === ids.length;
  },

  addGuestMember: async (tripId: string, displayName: string, phoneNumber?: string | null) => {
    return get().addMember({
      tripId,
      displayName,
      phoneNumber,
      isGuest: true,
    });
  },

  addMember: async (data: {
    tripId: string;
    displayName: string;
    phoneNumber?: string | null;
    profileId?: string | null;
    isGuest?: boolean;
  }) => {
    const memberId = generateUUID();
    let finalProfileId = data.profileId || null;
    const finalPhone = data.phoneNumber ? data.phoneNumber.trim() : null;
    const contactName = getContactNameByPhone(finalPhone);
    let finalDisplayName = contactName || data.displayName.trim();

    // Database lookup: If phoneNumber provided without profileId, check if already in database
    if (finalPhone && !finalProfileId && isSupabaseConfigured) {
      try {
        const dbLookup = await get().findContactByPhone(finalPhone);
        if (dbLookup) {
          if (dbLookup.profileId) {
            finalProfileId = dbLookup.profileId;
          }
          if (!contactName && dbLookup.name && (!finalDisplayName || finalDisplayName === finalPhone || finalDisplayName.toLowerCase() === 'guest' || finalDisplayName.toLowerCase() === 'member')) {
            finalDisplayName = dbLookup.name;
          }
        }
      } catch {}
    }

    const isGuest =
      data.isGuest !== undefined
        ? Boolean(data.isGuest && !finalProfileId)
        : Boolean(!finalProfileId && !finalPhone);

    const newMember: TripMember = {
      id: memberId,
      trip_id: data.tripId,
      profile_id: finalProfileId || undefined,
      user_id: finalProfileId || null,
      display_name: finalDisplayName,
      phone_number: finalPhone,
      role: 'member',
      status: 'accepted',
      is_guest: isGuest,
      created_at: new Date().toISOString(),
    };

    // Read existing members for THIS specific tripId from AppStorage + active state
    let existingTripMembers = get().members.filter(m => m.trip_id === data.tripId);
    let storedDetails: any = {};
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${data.tripId}`);
      if (raw) {
        storedDetails = JSON.parse(raw);
        if (Array.isArray(storedDetails.members) && storedDetails.members.length > existingTripMembers.length) {
          existingTripMembers = storedDetails.members;
        }
      }
    } catch {}

    // Filter out if duplicate already exists
    const isDuplicate = existingTripMembers.some(m =>
      m.id === newMember.id ||
      (finalProfileId
        ? m.profile_id === finalProfileId || m.user_id === finalProfileId
        : finalPhone && m.phone_number && contactPhone(m.phone_number) === contactPhone(finalPhone))
    );
    if (isDuplicate) {
      return null;
    }

    const otherMembers = get().members.filter(m => m.trip_id !== data.tripId);
    const currentMembers = [...existingTripMembers, newMember];
    const currentExpenses = normalizeExpensesForTrip(
      storedDetails.expenses || get().expenses.filter(e => e.trip_id === data.tripId),
      currentMembers
    );
    const newBalances = computeBalances(data.tripId, currentMembers, currentExpenses);

    set({ members: [...otherMembers, ...currentMembers], expenses: currentExpenses, balances: newBalances });

    // Persist locally immediately
    try {
      storedDetails.members = currentMembers;
      storedDetails.expenses = currentExpenses;
      await AppStorage.setItem(`@splityourtrip_local_details_${data.tripId}`, JSON.stringify(storedDetails));
    } catch {}

    // Sync to Supabase directly and await with timeout
    if (isSupabaseConfigured && isValidUUID(data.tripId)) {
      try {
        const validProfileId = finalProfileId && isValidUUID(finalProfileId) ? finalProfileId : null;
        const memberPayload = {
          id: memberId,
          trip_id: data.tripId,
          profile_id: validProfileId,
          user_id: validProfileId,
          display_name: finalDisplayName,
          phone_number: finalPhone,
          role: 'member',
          status: 'accepted',
          is_guest: isGuest,
        };

        const adminRes = await withTimeout(
          supabase.from('trip_members').upsert(memberPayload, { onConflict: 'id' }),
          3500
        ).catch(() => null);

        if (!adminRes || adminRes.error) {
          await withTimeout(
            supabase.from('trip_members').upsert(memberPayload, { onConflict: 'id' }),
            3000
          ).catch(() => null);
        }
      } catch (err: any) {
        console.log('addMember Supabase notice:', err?.message);
      }
    }

    // Save or update contact in useContactsStore
    if (finalPhone) {
      try {
        const { useContactsStore } = require('../contacts/useContactsStore');
        useContactsStore.getState().addManualFriend(
          finalDisplayName,
          finalPhone,
          finalProfileId || undefined,
          Boolean(finalProfileId)
        );
      } catch {}
    }

    return newMember;
  },

  removeMember: async (tripId: string, memberId: string) => {
    let currentMembers = get().members.filter(m => m.id !== memberId);
    let storedDetails: any = {};
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (raw) {
        storedDetails = JSON.parse(raw);
        if (Array.isArray(storedDetails.members)) {
          storedDetails.members = storedDetails.members.filter((m: any) => m.id !== memberId);
        }
      }
    } catch {}

    const currentExpenses = normalizeExpensesForTrip(
      storedDetails.expenses || get().expenses.filter(e => e.trip_id === tripId),
      currentMembers
    );
    const newBalances = computeBalances(tripId, currentMembers, currentExpenses);

    set({ members: currentMembers, expenses: currentExpenses, balances: newBalances });

    try {
      storedDetails.members = currentMembers;
      storedDetails.expenses = currentExpenses;
      await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(storedDetails));
    } catch {}

    if (isSupabaseConfigured) {
      try {
        const client = supabase;
        if (isValidUUID(memberId)) {
          await withTimeout(
            client.from('trip_members').delete().eq('id', memberId),
            3500
          ).catch(() => null);
        }
        await withTimeout(
          client.from('trip_members').delete().match({ trip_id: tripId, profile_id: memberId }),
          3500
        ).catch(() => null);
      } catch (e) {
        console.warn('removeMember Supabase notice:', e);
      }
    }

    return true;
  },

  updateMemberRole: async (tripId: string, memberId: string, role: 'admin' | 'member') => {
    const allMembers = get().members;
    const updatedMembers = allMembers.map(m => (m.id === memberId ? { ...m, role } : m));
    set({ members: updatedMembers });

    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (raw) {
        const details = JSON.parse(raw);
        if (Array.isArray(details.members)) {
          details.members = details.members.map((m: any) => (m.id === memberId ? { ...m, role } : m));
          await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
        }
      }
    } catch {}

    if (isSupabaseConfigured) {
      try {
        const client = supabase;
        if (isValidUUID(memberId)) {
          await client.from('trip_members').update({ role }).eq('id', memberId);
        } else {
          await client.from('trip_members').update({ role }).match({ trip_id: tripId, profile_id: memberId });
        }
      } catch (e) {
        console.warn('updateMemberRole Supabase notice:', e);
      }
    }

    return true;
  },

  leaveTrip: async (tripId: string, userId: string) => {
    const currentMembers = get().members.filter(m => m.trip_id === tripId);
    const myMember = findMyMember(currentMembers, userId);
    if (!myMember) return false;

    await get().removeMember(tripId, myMember.id);
    const newTrips = get().trips.filter(t => t.id !== tripId);
    set({
      trips: newTrips,
      activeTrip: get().activeTrip?.id === tripId ? null : get().activeTrip,
    });

    const authUser = useAuthStore.getState().user;
    try {
      const userTripsKey = getUserTripsStorageKey(authUser?.id);
      await AppStorage.setItem(userTripsKey, JSON.stringify(newTrips));
      await AppStorage.removeItem(`@splityourtrip_local_details_${tripId}`);
    } catch {}

    return true;
  },

  findContactByPhone: async (rawPhone: string) => {
    const number = contactPhone(rawPhone);
    if (number.length < 10 || number.length > 15) return null;
    const epoch = accountEpoch();
    const { user, profile } = useAuthStore.getState();
    if (!user?.id || (profile?.id && profile.id !== user.id) ||
        contactPhone(profile?.phone_number) === number) return null;
    const active = () => epoch === accountEpoch() && useAuthStore.getState().user?.id === user.id;
    const savedName = getContactNameByPhone(rawPhone);
    const { useContactsStore } = require('../contacts/useContactsStore') as typeof import('../contacts/useContactsStore');
    const cached = useContactsStore.getState().contacts.filter(c =>
      contactPhone(c.phoneNumber || c.cleanPhone) === number && c.profileId !== user.id);
    const profiles = new Set(cached.map(c => c.profileId).filter(Boolean));
    if (profiles.size > 1) return null;

    // The server search supplies candidates only. A suffix, another country's
    // number or a previous trip membership must not select a registered user.
    if (isSupabaseConfigured) {
      try {
        const result = await withTimeout(supabase.from('profiles')
          .select('id,full_name,phone_number,avatar_url', {count:'exact'})
          .ilike('phone_number', '%' + number.slice(-10) + '%').limit(20), 3000);
        if (!active()) return null;
        if (!result.error && result.data) {
          if (result.count !== result.data.length) return null;
          const exact = result.data.filter(p => p.id && contactPhone(p.phone_number) === number);
          if (exact.length > 1) return null;
          const found = exact[0];
          if (found) {
            if (found.id === user.id || (profiles.size && !profiles.has(found.id))) return null;
            return {
              profileId: found.id, name: savedName || found.full_name?.trim() || 'Split Your Trip User',
              phoneNumber: found.phone_number || rawPhone, avatarUrl: found.avatar_url || null, isAppUser: true,
            };
          }
        }
      } catch {
        // A unique contact already saved for this account can be used offline.
      }
    }
    if (!active()) return null;
    if (cached.length === 1) {
      const c = cached[0];
      return {
        profileId: c.profileId, name: savedName || c.name, phoneNumber: c.phoneNumber || rawPhone,
        avatarUrl: c.avatarUrl || null, isAppUser: !!c.profileId,
      };
    }
    return savedName ? { name: savedName, phoneNumber: rawPhone, isAppUser: false } : null;
  },

  searchRegisteredUsers: async (query: string) => {
    if (!isSupabaseConfigured || !query || query.trim().length < 2) return [];
    const cleanQuery = query.trim();
    const cleanDigits = cleanQuery.replace(/[^0-9]/g, '');

    try {
      let queryBuilder = supabase
        .from('profiles')
        .select('id, full_name, phone_number, avatar_url')
        .limit(10);

      if (cleanDigits.length >= 3) {
        queryBuilder = queryBuilder.or(`full_name.ilike.%${cleanQuery}%,phone_number.ilike.%${cleanDigits}%`);
      } else {
        queryBuilder = queryBuilder.ilike('full_name', `%${cleanQuery}%`);
      }

      const { data, error } = await queryBuilder;
      if (error) {
        console.log('searchRegisteredUsers error:', error.message);
        return [];
      }
      return (data || []).map(p => ({
        id: p.id,
        full_name: p.full_name || 'Split Your Trip User',
        phone_number: p.phone_number || null,
        avatar_url: p.avatar_url || null,
      }));
    } catch (e: any) {
      console.log('searchRegisteredUsers exception:', e?.message);
      return [];
    }
  },

  generateInviteCode: async (tripId: string, _userId: string) => {
    const trip = get().trips.find(t => t.id === tripId) || (get().activeTrip?.id === tripId ? get().activeTrip : null);
    if (trip && trip.invite_code) {
      return trip.invite_code;
    }
    if (isSupabaseConfigured && isValidUUID(tripId)) {
      try {
        const client = supabase;
        const { data } = await client.from('trips').select('invite_code').eq('id', tripId).maybeSingle();
        if (data?.invite_code) {
          return data.invite_code;
        }
      } catch {}
    }
    return tripId.replace(/-/g, '').substring(0, 6).toUpperCase();
  },

  joinTripByCode: async (code: string, userId: string, _userName?: string): Promise<JoinTripResult> => {
    let clean = (code || '').trim();
    if (!clean) {
      return { success: false, error: 'Please enter an invite code.' };
    }

    // Extract code if a full URL or join path was pasted
    if (clean.includes('/join/')) {
      const parts = clean.split('/join/');
      clean = parts[1].split(/[?#/]/)[0] || '';
    }
    // Clean unwanted characters
    clean = clean.replace(/[^a-zA-Z0-9-]/g, '').trim();

    if (!clean) {
      return { success: false, error: 'Invalid invite code format.' };
    }

    const authState = useAuthStore.getState();
    const effectiveUserId = (userId && isValidUUID(userId)) ? userId : authState.user?.id || authState.profile?.id;
    const resolvedName = _userName || authState.profile?.full_name || authState.profile?.name || 'Traveler';
    const userPhone =
      authState.profile?.phone_number ||
      (authState.user as any)?.phone ||
      (authState.user as any)?.user_metadata?.phone_number ||
      null;

    if (!isSupabaseConfigured || !effectiveUserId || !isValidUUID(effectiveUserId)) {
      // Offline fallback: check in-memory local trips
      const localTrip = get().trips.find(
        t => (t.invite_code && t.invite_code.toUpperCase() === clean.toUpperCase()) ||
             t.id.replace(/-/g, '').substring(0, clean.length).toUpperCase() === clean.toUpperCase() ||
             t.id === clean
      );
      if (localTrip) {
        return {
          success: true,
          alreadyMember: true,
          tripId: localTrip.id,
          tripName: localTrip.name,
        };
      }
      return { success: false, error: 'Trip not found. Please sign in to sync with cloud.' };
    }

    try {
      const client = supabase;
      const { data: joinedRows, error: joinError } = await client.rpc('join_trip_by_code', {
        p_code: clean,
        p_display_name: resolvedName,
        p_phone: userPhone,
      });
      if (joinError) throw joinError;
      const joined = Array.isArray(joinedRows) ? joinedRows[0] : joinedRows;
      if (joined?.trip_id) {
        await get().fetchTrips(effectiveUserId, true);
        return {
          success: true,
          alreadyMember: false,
          tripId: joined.trip_id,
          tripName: joined.trip_name,
        };
      }
      let targetTrip: { id: string; name: string; invite_code?: string } | null = null;

      // 1. Check by invite_code (case-insensitive)
      const { data: byInvite } = await client
        .from('trips')
        .select('id, name, invite_code')
        .ilike('invite_code', clean)
        .maybeSingle();

      if (byInvite) {
        targetTrip = byInvite;
      } else if (isValidUUID(clean)) {
        // 2. Check by exact trip UUID
        const { data: byId } = await client
          .from('trips')
          .select('id, name, invite_code')
          .eq('id', clean)
          .maybeSingle();
        if (byId) targetTrip = byId;
      } else if (clean.length >= 6) {
        // 3. Fallback: check matching id prefix against local trips
        const localMatch = get().trips.find(
          t => t.id.replace(/-/g, '').substring(0, clean.length).toUpperCase() === clean.toUpperCase()
        );
        if (localMatch) {
          targetTrip = localMatch;
        }
      }

      if (!targetTrip) {
        return { success: false, error: `No trip found with invite code "${code.trim()}".` };
      }

      const targetTripId = targetTrip.id;

      // Check if user is already an accepted member
      const { data: existingMember } = await client
        .from('trip_members')
        .select('id, role, status')
        .eq('trip_id', targetTripId)
        .eq('profile_id', effectiveUserId)
        .maybeSingle();

      if (existingMember) {
        // User is already a member, refresh trips immediately
        await get().fetchTrips(effectiveUserId, true);
        return {
          success: true,
          alreadyMember: true,
          tripId: targetTripId,
          tripName: targetTrip.name,
        };
      }

      // Check if user has an unlinked guest member entry by phone number
      let guestLinked = false;
      if (userPhone) {
        const cleanDigits = (userPhone as string).replace(/[^0-9]/g, '');
        const last10 = cleanDigits.slice(-10);
        if (last10.length >= 6) {
          const { data: guestMembers } = await client
            .from('trip_members')
            .select('id, phone_number, profile_id')
            .eq('trip_id', targetTripId)
            .is('profile_id', null);

          const matchingGuest = guestMembers?.find(gm => {
            const gDigits = (gm.phone_number || '').replace(/[^0-9]/g, '');
            return gDigits.endsWith(last10);
          });

          if (matchingGuest) {
            await client
              .from('trip_members')
              .update({
                profile_id: effectiveUserId,
                user_id: effectiveUserId,
                display_name: resolvedName,
                is_guest: false,
                status: 'accepted',
              })
              .eq('id', matchingGuest.id);
            guestLinked = true;
          }
        }
      }

      if (!guestLinked) {
        await client.from('trip_members').upsert(
          {
            trip_id: targetTripId,
            profile_id: effectiveUserId,
            user_id: effectiveUserId,
            display_name: resolvedName,
            phone_number: userPhone,
            role: 'member',
            status: 'accepted',
            is_guest: false,
          },
          { onConflict: 'trip_id,profile_id' }
        );
      }

      // Auto-claim any unlinked splits for this user
      try {
        await get().claimUnlinkedSplits(effectiveUserId, userPhone);
      } catch {}

      // Force refresh so newly joined trip immediately shows up in trips list
      await get().fetchTrips(effectiveUserId, true);

      return {
        success: true,
        alreadyMember: false,
        tripId: targetTripId,
        tripName: targetTrip.name,
      };
    } catch (err: any) {
      console.warn('joinTripByCode error:', err);
      return {
        success: false,
        error: err?.message || 'Failed to join trip. Please try again.',
      };
    }
  },

  addExpense: async (data, move) => {
    // Attachment, session and storage reads can outlive sign-out, even if
    // the same account signs back in while they are still running.
    const epoch = accountEpoch();
    const {
      tripId,
      paidByMemberId,
      amountPaise,
      description,
      category = 'General',
      paymentMode,
      splitType,
      participantMemberIds,
      customSplits,
      userId,
    } = data;

    // Calculate splits
    let computedSplits: Array<{ memberId: string; shareAmount: number }> = [];
    if (splitType === 'equal') {
      computedSplits = splitEqual(amountPaise, participantMemberIds);
    } else if (customSplits) {
      computedSplits = customSplits;
    }

    if (!splitExact(computedSplits, amountPaise).valid) return false;

    const ledger = get().trips.find(t=>t.id===tripId);
    if (ledger?.trip_type === 'trip' && ledger.status === 'settled' && category !== 'settlement') return false;
    let tripScopeMembers = get().members.filter(m => m.trip_id === tripId);
    if (!tripScopeMembers.length) {
      const raw = await AppStorage.getItem('@splityourtrip_local_details_' + tripId);
      if (raw) tripScopeMembers = (JSON.parse(raw).members || []).filter((m:TripMember)=>m.trip_id===tripId);
    }
    if (epoch !== accountEpoch()) return false;
    const payerMember = tripScopeMembers.find(m => m.id === paidByMemberId || m.profile_id === paidByMemberId);
    if (!payerMember || computedSplits.some(s=>!tripScopeMembers.some(m=>m.id===s.memberId))) return false;
    const payerName = payerMember?.display_name || 'Member';
    const payerProfileId = payerMember?.profile_id || userId;

    const newExpenseId = data.expenseId || generateUUID();
    const creatorId = useAuthStore.getState().user?.id || userId || payerProfileId || payerMember?.id || 'local_user';

    // Persist local file to documentDirectory so it is never purged by OS cache cleaners
    const permanentAttachmentUri = await persistLocalAttachment(data.attachmentUrl);
    if (epoch !== accountEpoch()) return false;
    const resolvedAttachmentUrl = permanentAttachmentUri || data.attachmentUrl || null;
    const resolvedAttachmentName = data.attachmentName || (resolvedAttachmentUrl ? 'Receipt Photo' : null);
    const resolvedAttachmentType = data.attachmentType || (resolvedAttachmentUrl ? 'image' : null);

    const localExpense: Expense = {
      syncState: 'pending', createToken: move?.token ?? generateUUID(), upi_txn_id: data.upiTxnId || null,
      id: newExpenseId,
      trip_id: tripId,
      paid_by: payerMember?.id || paidByMemberId,
      created_by: creatorId,
      amount: amountPaise,
      description: description.trim(),
      notes: data.notes ? data.notes.trim() : null,
      paid_to: data.paidTo ? data.paidTo.trim() : null,
      category: category || 'General',
      payment_mode: paymentMode,
      split_type: splitType,
      currency: (ledger ?? (get().activeTrip?.id === tripId ? get().activeTrip : undefined))?.currency || 'INR',
      date: new Date().toISOString(),
      created_at: new Date().toISOString(),
      location: data.location || null,
      latitude: data.latitude || null,
      longitude: data.longitude || null,
      attachment_url: resolvedAttachmentUrl,
      screenshot_path: resolvedAttachmentUrl,
      attachment_name: resolvedAttachmentName,
      attachment_type: resolvedAttachmentType,
      splits: computedSplits.map((s, i) => ({
        id: move?.splits[i].id ?? generateUUID(),
        expense_id: newExpenseId,
        member_id: s.memberId,
        amount: s.shareAmount,
      })),
      payerName,
    };



    // Cloud insert if configured
    if (isSupabaseConfigured && isValidUUID(tripId)) {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (epoch !== accountEpoch()) return false;
        if (move?.cloud && session?.user?.id !== move.ownerId) return false;
        const activeUserId =
          session?.user?.id ||
          (userId && isValidUUID(userId) ? userId : null) ||
          useAuthStore.getState().user?.id;

        if (activeUserId) {
          // 1. Verify trip exists in Supabase, auto-sync if missing
          const { data: tripExists, error: tripLookupError } = await supabase
            .from('trips')
            .select('id')
            .eq('id', tripId)
            .maybeSingle();

          if (epoch !== accountEpoch()) return false;
          if (tripLookupError) throw tripLookupError;
          if (!tripExists) {
            const localTrip = get().trips.find(t => t.id === tripId && (t as any)._pendingSync);
            if (localTrip) {
              const tripInvite = (localTrip as any).invite_code || Math.random().toString(36).substring(2, 8).toUpperCase();
              await supabase.from('trips').upsert({
                id: tripId,
                name: localTrip.name,
                description: localTrip.description || '',
                trip_type: localTrip.trip_type || 'group',
                friend_id: localTrip.friend_id || null,
                image_url: localTrip.image_url || null,
                currency: localTrip.currency || 'INR',
                status: 'active',
                invite_code: tripInvite,
                created_by: activeUserId,
              }, { onConflict: 'id' });

              if (epoch !== accountEpoch()) return false;
              const authState = useAuthStore.getState();
              const userName = authState.profile?.full_name || authState.profile?.name || (authState.user as any)?.email?.split('@')[0] || 'Member';
              await supabase.from('trip_members').upsert({
                trip_id: tripId,
                profile_id: activeUserId,
                user_id: activeUserId,
                display_name: userName,
                role: 'admin',
                status: 'accepted',
                is_guest: false,
              }, { onConflict: 'id' });
            }
          }

          if (epoch !== accountEpoch()) return false;
          await uploadNewExpense(localExpense, tripScopeMembers, activeUserId);
        }
      } catch (e: any) {
        console.log('Expense cloud insert fallback locally:', e?.message);
      }
    }

    if (epoch !== accountEpoch()) return false;
    if (move?.cloud && localExpense.syncState !== 'confirmed') return false;
    // Read existing details for THIS specific tripId so we never mix expenses across different trips
    let storedDetails: any = {};
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`, move ? durable : undefined);
      if (raw) {
        storedDetails = JSON.parse(raw);
      }
    } catch { if (move) return false; }

    if (epoch !== accountEpoch()) return false;
    const tripMembers: TripMember[] =
      (Array.isArray(storedDetails.members) && storedDetails.members.length > 0
        ? storedDetails.members
        : get().members.filter(m => m.trip_id === tripId));

    const prevTripExpenses: any[] =
      Array.isArray(storedDetails.expenses)
        ? storedDetails.expenses
        : get().expenses.filter(e => e.trip_id === tripId);

    const updatedExpenses = normalizeExpensesForTrip(
      [localExpense, ...prevTripExpenses.filter(e => e.id !== newExpenseId)],
      tripMembers
    );

    const updatedBalances = computeBalances(tripId, tripMembers, updatedExpenses);

    const updated = { members: tripMembers, expenses: updatedExpenses, balances: updatedBalances };
    if (move && (!updatedExpenses[0] || !matchesMovedExpense(move, updatedExpenses[0]))) return false;
    if (!move) set(updated);
    try {
      storedDetails.members = tripMembers;
      storedDetails.expenses = updatedExpenses;
      if (move) storedDetails.balances = updatedBalances;
      await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(storedDetails), move ? durable : undefined);
    } catch { if (move) return false; }

    if (epoch !== accountEpoch()) return false;
    if (move) set(updated);

    const currentTripObj = get().trips.find(t => t.id === tripId) || get().activeTrip;
    if (ledgerKind(currentTripObj) === 'personal') {
      const newTotal = updatedExpenses.reduce((sum, e) => sum + (e.amount || 0), 0);
      set({ personalExpensesTotalPaise: newTotal, personalExpensesCount: updatedExpenses.length });
    }

    // Automatically send an expense notification chat message from the user (skip for settlements)
    if (category !== 'settlement') {
      try {
        const trip = get().trips.find(t => t.id === tripId);
        const formattedAmount = formatCurrencyAmount(amountPaise, trip?.currency || 'INR');
        const summaryText = `💰 Added expense: "${description.trim()}" for ${formattedAmount} (Paid by ${payerName})`;

        const isFriend = trip?.trip_type === 'friend_split';
        const expensePayload = JSON.stringify({
          type: 'expense',
          text: summaryText,
          chat_type: isFriend ? 'user' : 'trip',
          expense_id: newExpenseId,
          expense_data: {
            id: newExpenseId,
            description: description.trim(),
            notes: localExpense.notes || null,
            paid_to: localExpense.paid_to || null,
            amount: amountPaise,
            currency: trip?.currency || 'INR',
            paid_by_name: payerName,
            paid_by_id: payerMember?.id || paidByMemberId,
            created_by: creatorId,
            split_count: expenseCardSplit(localExpense).split_count,
            category: category || 'General',
            location: data.location || null,
            latitude: data.latitude || null,
            longitude: data.longitude || null,
            attachment_url: cloudAttachment(resolvedAttachmentUrl),
            screenshot_path: cloudAttachment(resolvedAttachmentUrl),
            attachment_name: resolvedAttachmentName,
            attachment_type: resolvedAttachmentType,
            date: new Date().toISOString(),
          },
        });

        // Always send notification as the current user who is creating the expense.
        // The "paid by" info is already embedded in expense_data for display purposes.
        const authState = useAuthStore.getState();
        const creatorName = authState.profile?.full_name || authState.profile?.name || payerName;
        await get().sendMessage(tripId, creatorId, creatorName, expensePayload);

        if (epoch !== accountEpoch()) return false;
        // --- Push Notification to all other trip members ---
        const senderUserId = authState.user?.id || userId || payerProfileId || '';
        const perPersonPaise = participantMemberIds.length > 0
          ? Math.round(amountPaise / participantMemberIds.length)
          : amountPaise;
        const perPersonFormatted = formatCurrencyAmount(perPersonPaise, trip?.currency || 'INR');
        const pushTitle = `${payerName} added ${formattedAmount}`;
        const pushBody = `"${description.trim()}" · Your share: ${perPersonFormatted}`;
        sendPushNotificationToMembers(tripId, senderUserId, pushTitle, pushBody, {
          type: 'expense_added',
          expenseId: newExpenseId,
        }).catch(() => {});

        // --- Budget Exceeded Check & Alert ---
        if (trip && trip.budget_per_person_paise && trip.budget_per_person_paise > 0) {
          const budgetResult = get().checkBudgetExceeded(tripId, participantMemberIds.length || 1);
          if (budgetResult?.exceeded) {
            const budgetFormatted = formatCurrencyAmount(trip.budget_per_person_paise, trip.currency || 'INR');
            const spentFormatted = formatCurrencyAmount(budgetResult.perPersonSpentPaise, trip.currency || 'INR');
            const alertText = `⚠️ Budget Alert: Per-person spending is ${spentFormatted}, exceeding the set budget of ${budgetFormatted} per person!`;

            const alertPayload = JSON.stringify({
              type: 'system',
              text: alertText,
              chat_type: isFriend ? 'user' : 'trip',
            });
            get().sendMessage(tripId, 'system', 'Budget Alert', alertPayload).catch(() => {});

            sendPushNotificationToMembers(
              tripId,
              '',
              '⚠️ Budget Exceeded!',
              `Trip "${trip.name}" exceeded budget! Spent: ${spentFormatted}/person (Budget: ${budgetFormatted})`,
              { type: 'budget_exceeded', tripId }
            ).catch(() => {});
          }
        }
      } catch (e: any) {
        console.log('Auto-chat notification error handled:', e?.message);
      }
    }

    if (epoch !== accountEpoch()) return false;
    // Background upload attachment to Supabase storage if it's a local file
    if (resolvedAttachmentUrl && (resolvedAttachmentUrl.startsWith('file:') || resolvedAttachmentUrl.startsWith('content:'))) {
      uploadExpenseAttachment(tripId, newExpenseId, resolvedAttachmentUrl)
        .then(async (remoteUrl) => {
          if (epoch === accountEpoch() && remoteUrl && remoteUrl.startsWith('http')) {
            if (isSupabaseConfigured && isValidUUID(tripId)) {
              await supabase.from('expenses').update({
                attachment_url: remoteUrl,
                screenshot_path: remoteUrl,
              }).eq('id', newExpenseId);
            }
            if (epoch !== accountEpoch()) return;
            const currentExps = get().expenses.map(e =>
              e.id === newExpenseId ? { ...e, attachment_url: remoteUrl, screenshot_path: remoteUrl } : e
            );
            set({ expenses: currentExps });
          }
        })
        .catch(() => {});
    }

    // Recompute friend balances in background so Friends list is always synchronized
    try {
      const { useContactsStore } = require('../contacts/useContactsStore');
      const allTrips = get().trips;
      useContactsStore.getState().computeFriendBalances(allTrips, userId).catch(() => {});
      useContactsStore.getState().fetchFriendsSummary(userId).catch(() => {});
    } catch {}

    return true;
  },

  updateExpense: async data => {
    const {
      tripId,
      expenseId,
      amountPaise,
      description,
      category = 'General',
      paidByMemberId,
      paymentMode = 'upi',
      splitType = 'equal',
      participantMemberIds = [],
      customSplits,
      userId,
      editorName,
    } = data;
    const epoch = accountEpoch();

    const currentExpenses = get().expenses;
    const existingExpense = currentExpenses.find(e => e.id === expenseId && e.trip_id === tripId);
    if (!existingExpense) return false;

    const targetPaidBy = paidByMemberId || existingExpense.paid_by;
    const targetParticipants: string[] =
      participantMemberIds && participantMemberIds.length > 0
        ? participantMemberIds
        : (existingExpense.splits?.map(s => s.member_id).filter(Boolean) as string[]) ||
          get().members.map(m => m.id);

    let computedSplits: Array<{ memberId: string; shareAmount: number }> = [];
    if (splitType === 'equal') {
      computedSplits = splitEqual(amountPaise, targetParticipants);
    } else if (customSplits && customSplits.length > 0) {
      computedSplits = customSplits;
    } else {
      return false;
    }
    if (!splitExact(computedSplits, amountPaise).valid) return false;

    const tripScopeMembers = get().members.filter(m => m.trip_id === tripId);
    let allCandidateMembers = tripScopeMembers;
    let payerMember = allCandidateMembers.find(
      m => m.id === targetPaidBy || m.profile_id === targetPaidBy
    );
    if (!payerMember) {
      try {
        const rawCached = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
        if (rawCached) {
          const parsedCached = JSON.parse(rawCached);
          if (Array.isArray(parsedCached.members) && parsedCached.members.length > 0) {
            allCandidateMembers = parsedCached.members.filter((m:TripMember)=>m.trip_id===tripId);
            payerMember = allCandidateMembers.find(
              (m: any) => m.id === targetPaidBy || m.profile_id === targetPaidBy
            );
          }
        }
      } catch {}
    }
    if (!payerMember || computedSplits.some(s=>!allCandidateMembers.some(m=>m.id===s.memberId))) return false;
    const resolvedPayerId = payerMember.id;
    const payerName = payerMember?.display_name || existingExpense.payerName || 'Member';
    const payerProfileId = payerMember?.profile_id || userId;

    const resolvedNotes =
      data.notes !== undefined
        ? (data.notes ? data.notes.trim() : null)
        : (existingExpense.notes ?? null);
    const resolvedPaidTo =
      data.paidTo !== undefined
        ? (data.paidTo ? data.paidTo.trim() : null)
        : (existingExpense.paid_to ?? null);

    const editId = generateUUID();
    const editedSplits = computedSplits.map(s => ({
      id: generateUUID(), expense_id: expenseId, member_id: s.memberId, amount: s.shareAmount,
    }));

    // Build updated structured merchant_name to keep payer_id and splits perfectly in sync
    const structuredMerchantJson = JSON.stringify({
      ...disputeFields(existingExpense, {}),
      edit_id: editId,
      payer_name: payerName,
      payer_id: resolvedPayerId,
      split_type: splitType,
      notes: resolvedNotes,
      paid_to: resolvedPaidTo,
      splits: editedSplits.map(s => {
        const participant = allCandidateMembers.find(m => m.id === s.member_id);
        return {
          id: s.id,
          member_id: s.member_id,
          profile_id: participant?.profile_id || null,
          display_name: participant?.display_name || 'Member',
          amount: s.amount,
        };
      }),
    });

    // Persist local file to documentDirectory so it is never purged by OS cache cleaners
    let permanentAttachmentUri: string | null | undefined = undefined;
    if (data.attachmentUrl !== undefined) {
      permanentAttachmentUri = data.attachmentUrl ? await persistLocalAttachment(data.attachmentUrl) : null;
      if (epoch !== accountEpoch()) return false;
    }
    const resolvedAttachmentUrl =
      permanentAttachmentUri !== undefined
        ? permanentAttachmentUri
        : (existingExpense.attachment_url || existingExpense.screenshot_path || null);
    const attachmentChanged = data.attachmentUrl !== undefined &&
      resolvedAttachmentUrl !== (existingExpense.attachment_url || existingExpense.screenshot_path || null);
    const resolvedAttachmentName =
      data.attachmentName !== undefined
        ? data.attachmentName
        : (existingExpense.attachment_name || (resolvedAttachmentUrl ? 'Receipt Photo' : null));
    const resolvedAttachmentType =
      data.attachmentType !== undefined
        ? data.attachmentType
        : (existingExpense.attachment_type || (resolvedAttachmentUrl ? 'image' : null));

    const creatorId = existingExpense.created_by || userId || payerProfileId || 'local_user';

    const updatedExpense: Expense = {
      ...existingExpense,
      syncState: existingExpense.syncState === 'pending' ? 'pending' : 'edited',
      localEditId: editId,
      allocationIssue: undefined,
      created_by: creatorId,
      amount: amountPaise,
      description: description.trim(),
      notes: resolvedNotes,
      paid_to: resolvedPaidTo,
      category,
      paid_by: resolvedPayerId,
      payment_mode: paymentMode,
      split_type: splitType,
      payerName,
      merchant_name: structuredMerchantJson,
      location: data.location !== undefined ? data.location : existingExpense.location,
      latitude: data.latitude !== undefined ? data.latitude : existingExpense.latitude,
      longitude: data.longitude !== undefined ? data.longitude : existingExpense.longitude,
      attachment_url: resolvedAttachmentUrl,
      screenshot_path: resolvedAttachmentUrl,
      attachment_name: resolvedAttachmentName,
      attachment_type: resolvedAttachmentType,
      splits: editedSplits,
    };

    // Save the change for later before showing it as done.
    let change: ExpenseChange | undefined;
    let direct = true;
    if (existingExpense.syncState !== 'pending' && isSupabaseConfigured && isValidUUID(tripId) && isValidUUID(expenseId)) {
      const tripObj = get().trips.find(t => t.id === tripId) || get().activeTrip;
      const guaranteedAuthUserId =
        (useAuthStore.getState().user?.id && isValidUUID(useAuthStore.getState().user?.id)
          ? useAuthStore.getState().user?.id
          : null) ||
        (tripObj?.created_by && isValidUUID(tripObj.created_by) ? tripObj.created_by : null) ||
        'c190b7ba-767d-4c0e-9ec5-53ecd91d06c5';

      const validPaidBy =
        (payerMember?.profile_id && isValidUUID(payerMember.profile_id) ? payerMember.profile_id : null) ||
        (isValidUUID(resolvedPayerId) ? resolvedPayerId : null) ||
        guaranteedAuthUserId;
      try {
        const earlier = (await readChanges())[expenseId];
        // Another member may have changed the bill since that first offline edit.
        direct = !earlier;
        change = {
          id: editId, kind: 'edit', tripId, expenseId, amount: amountPaise, description: description.trim(),
          base: earlier?.base ?? expenseState(normalizeExpensesForTrip([existingExpense], allCandidateMembers)[0]),
          editIds: [...(earlier?.editIds ?? []), editId],
          createToken: earlier?.createToken ??
            (existingExpense.syncState === 'allocations' ? existingExpense.createToken : undefined),
          // Only what this edit set. An unsent photo or place from the earlier one stays.
          fields: { ...earlier?.fields, ...JSON.parse(JSON.stringify({
            amount: amountPaise,
            description: description.trim(),
            category,
            paid_by: validPaidBy,
            merchant_name: structuredMerchantJson,
            expense_type: 'manual',
            payment_mode: paymentMode,
            split_type: splitType,
            location: data.location,
            latitude: data.latitude,
            longitude: data.longitude,
            ...(attachmentChanged ? {
              attachment_url: cloudAttachment(resolvedAttachmentUrl),
              screenshot_path: cloudAttachment(resolvedAttachmentUrl),
              attachment_name: resolvedAttachmentName,
              attachment_type: resolvedAttachmentType,
            } : {}),
          })) },
          shares: editedSplits.map(s => {
            const profileId = allCandidateMembers.find(m => m.id === s.member_id)?.profile_id;
            return {
              id: s.id,
              expense_id: expenseId,
              profile_id: isValidUUID(profileId) ? profileId : null,
              member_id: isValidUUID(s.member_id) ? s.member_id : null,
              amount: s.amount,
              share_amount: s.amount,
              share_type: 'equal',
            };
          }),
          localFile: !attachmentChanged ? earlier?.localFile
            : resolvedAttachmentUrl && !cloudAttachment(resolvedAttachmentUrl) ? resolvedAttachmentUrl : undefined,
        };
        await saveChange(change, epoch);
      } catch {
        return false;
      }
      if (epoch !== accountEpoch()) return false;
    }

    // A refresh may have replaced the list while the change was being saved.
    const latestExpenses = get().expenses;
    const newExpenses = (latestExpenses.some(e => e.id === expenseId) ? latestExpenses : currentExpenses)
      .map(e => (e.id === expenseId ? updatedExpense : e));
    const newBalances = computeBalances(tripId, get().members, newExpenses);

    set({ expenses: newExpenses, balances: newBalances });

    // Persist locally
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (epoch !== accountEpoch()) return false;
      const details = raw ? JSON.parse(raw) : {};
      details.expenses = newExpenses;
      await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
    } catch {}

    if (epoch !== accountEpoch()) return false;
    const delTripObj = get().trips.find(t => t.id === tripId) || get().activeTrip;
    if (ledgerKind(delTripObj) === 'personal') {
      const newTotal = newExpenses.reduce((sum, e) => sum + (e.amount || 0), 0);
      set({ personalExpensesTotalPaise: newTotal, personalExpensesCount: newExpenses.length });
    }

    let postCard: (() => Promise<unknown>) | undefined;
    // Update existing chat message for this expense in place (do not send a new message!)
    try {
      const trip = get().trips.find(t => t.id === tripId);
      const currentMessages = get().messages;
      const existingMsgIndex = currentMessages.findIndex(
        m =>
          !getMessageDisputeKind(m) &&
          (m.expense_id === expenseId ||
            m.expense_data?.id === expenseId ||
            (m.message && (m.message.includes(`"expense_id":"${expenseId}"`) || m.message.includes(`"id":"${expenseId}"`))))
      );

      const formattedAmount = formatCurrencyAmount(amountPaise, trip?.currency || 'INR');
      const updateSummary = `✏️ ${editorName} updated bill: "${description.trim()}" (${formattedAmount})`;

      const updatedExpenseData = {
        id: expenseId,
        trip_id: tripId,
        trip_name: trip?.name || 'Trip',
        description: description.trim(),
        notes: resolvedNotes,
        paid_to: resolvedPaidTo,
        amount: amountPaise,
        currency: trip?.currency || 'INR',
        paid_by_name: payerName,
        paid_by_id: targetPaidBy,
        split_count: new Set(computedSplits.map(s => s.memberId)).size,
        category,
        location: data.location !== undefined ? data.location : existingExpense.location,
        latitude: data.latitude !== undefined ? data.latitude : existingExpense.latitude,
        longitude: data.longitude !== undefined ? data.longitude : existingExpense.longitude,
        attachment_url: cloudAttachment(resolvedAttachmentUrl),
        screenshot_path: cloudAttachment(resolvedAttachmentUrl),
        attachment_name: resolvedAttachmentName,
        attachment_type: resolvedAttachmentType,
        date: existingExpense.date || new Date().toISOString(),
      };

      const isFriend = trip?.trip_type === 'friend_split';
      const updatedPayload = JSON.stringify({
        type: 'expense',
        text: updateSummary,
        chat_type: isFriend ? 'user' : 'trip',
        expense_id: expenseId,
        expense_data: updatedExpenseData,
      });

      if (existingMsgIndex >= 0) {
        const existingMsg = currentMessages[existingMsgIndex];
        const updatedMsg: TripMessage = {
          ...existingMsg,
          message: updatedPayload,
          content: updatedPayload,
          chat_type: isFriend ? 'user' : 'trip',
          expense_id: expenseId,
          expense_data: updatedExpenseData,
        };

        const newMessages = [...currentMessages];
        newMessages[existingMsgIndex] = updatedMsg;
        set({ messages: newMessages });

        // Update local storage
        try {
          const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
          if (epoch !== accountEpoch()) return false;
          if (raw) {
            const details = JSON.parse(raw);
            details.messages = newMessages;
            await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
          }
        } catch {}

        // Cloud update if configured. With a saved change, the card follows its bill.
        if (change && isValidUUID(existingMsg.id)) {
          change.card = { id: existingMsg.id, payload: updatedPayload };
          await saveChange(change, epoch).catch(() => {});
        } else if (isSupabaseConfigured && isValidUUID(existingMsg.id)) {
          try {
            await supabase
              .from('trip_messages')
              .update({
                message: updatedPayload,
              })
              .eq('id', existingMsg.id);
            await supabase
              .from('messages')
              .update({
                content: updatedPayload,
              })
              .eq('id', existingMsg.id);
          } catch {}
        }
      } else {
        // Fallback: only if no message previously existed
        postCard = () => get().sendMessage(tripId, userId, editorName, updatedPayload);
      }
    } catch (e) {
      console.log('updateExpense message sync notice:', e);
    }

    if (epoch !== accountEpoch()) return false;
    if (change) {
      const outcome = await sendChanges(change, direct);
      if (epoch !== accountEpoch()) return false;
      if (outcome === 'changed' || outcome === 'missing' || outcome === 'refused') {
        await get().loadTripDetails(tripId, true);
        return false;
      }
    }
    try { await postCard?.(); } catch {}

    // Recompute friend balances so Friends list stays in sync
    try {
      const { useContactsStore } = require('../contacts/useContactsStore');
      useContactsStore.getState().computeFriendBalances(get().trips, userId).catch(() => {});
      useContactsStore.getState().fetchFriendsSummary(userId).catch(() => {});
    } catch {}

    // Background upload attachment to Supabase storage if it's a local file
    if (!change && permanentAttachmentUri && (permanentAttachmentUri.startsWith('file:') || permanentAttachmentUri.startsWith('content:'))) {
      uploadExpenseAttachment(tripId, expenseId, permanentAttachmentUri)
        .then(async (remoteUrl) => {
          if (remoteUrl && remoteUrl.startsWith('http')) {
            if (isSupabaseConfigured && isValidUUID(tripId) && isValidUUID(expenseId)) {
              await supabase.from('expenses').update({
                attachment_url: remoteUrl,
                screenshot_path: remoteUrl,
              }).eq('id', expenseId);
            }
            const currentExps = get().expenses.map(e =>
              e.id === expenseId ? { ...e, attachment_url: remoteUrl, screenshot_path: remoteUrl } : e
            );
            set({ expenses: currentExps });
          }
        })
        .catch(() => {});
    }

    return true;
  },

  deleteExpense: async (tripId, expenseId) => {
    const context = movingExpenses.get(expenseId);
    if (context === null) return false;
    const movedSource = context?.source;
    const plan = context?.plan;
    const epoch = accountEpoch();
    // A successful destination write replaces the active list. Only a move has
    // a previously verified source snapshot. Ordinary deletes still require a visible row.
    const matches = (row: Expense) => row.trip_id === tripId && row.id === expenseId;
    const currentExpenses = get().expenses;
    const visible = currentExpenses.find(matches);
    const targetExpense = visible ?? movedSource;
    if (!targetExpense || !matches(targetExpense)) return false;
    if (movedSource) movingExpenses.set(expenseId, null);
    // Save an ordinary deletion for later before showing it as done. A move has
    // its own recovery record and already removed the server's row.
    let change: ExpenseChange | undefined;
    let direct = true;
    if (isSupabaseConfigured && isValidUUID(expenseId)) {
      try {
        if (plan) await dropChange(expenseId);
        else {
          const earlier = (await readChanges())[expenseId];
          direct = !earlier;
          change = {
            id: generateUUID(), kind: 'delete', tripId, expenseId,
            amount: targetExpense.amount, description: targetExpense.description,
            base: earlier?.base ?? expenseState(normalizeExpensesForTrip([targetExpense],
              get().members.filter(m => m.trip_id === tripId))[0]),
            editIds: earlier?.editIds ?? [],
            createToken: earlier?.createToken ?? (['pending', 'allocations'].includes(targetExpense.syncState ?? '')
              ? targetExpense.createToken : undefined),
            messageIds: get().messages.filter(row => isValidUUID(row.id) &&
              referencesExpense(row, tripId, expenseId)).map(row => row.id),
            settlement: targetExpense.category === 'settlement',
          };
          await saveChange(change, epoch);
        }
      } catch {
        if (!plan) return false;
      }
      if (epoch !== accountEpoch()) return false;
    }

    const isSettlement = targetExpense.category === 'settlement';
    const linkedMessageIds = new Set<string>();
    const keepMessage = (row: TripMessage) => {
      if (!referencesExpense(row, tripId, expenseId)) return true;
      if (isValidUUID(row.id)) linkedMessageIds.add(row.id);
      return false;
    };

    // Only remove the source row and linked cards. Preserve the destination
    // ledger and its current balances when deleting after a move.
    const key = '@splityourtrip_local_details_' + tripId;
    try {
      const raw = await AppStorage.getItem(key, plan ? durable : undefined);
      if (epoch !== accountEpoch() || (plan && !raw)) return false;
      if (raw) {
        const details = JSON.parse(raw);
        if (plan) {
          const source: Expense | undefined = details.expenses?.find(matches);
          if (!source || expenseVersion(source) !== plan.sourceVersion || disputeFields(source, {}).is_paused) return false;
        }
        if (Array.isArray(details.expenses)) {
          details.expenses = details.expenses.filter((row: Expense) => !matches(row));
          if (Array.isArray(details.members)) {
            details.balances = computeBalances(tripId, details.members, details.expenses);
          }
        }
        if (Array.isArray(details.messages)) {
          details.messages = details.messages.filter(keepMessage);
        }
        await AppStorage.setItem(key, JSON.stringify(details), plan ? durable : undefined);
        if (plan) {
          if (epoch !== accountEpoch()) return false;
          const check = await AppStorage.getItem(key, durable);
          const remaining = check && JSON.parse(check).expenses;
          if (!Array.isArray(remaining) || remaining.some(matches)) return false;
        }
      }
    } catch {
      if (movedSource) return false;
    }
    if (epoch !== accountEpoch()) return false;
    await markExpenseDeleted(expenseId);
    if (epoch !== accountEpoch()) return false;
    const latest = get();
    if (latest.expenses.some(matches)) {
      const remaining = latest.expenses.filter(row => !matches(row));
      set({ expenses: remaining, balances: computeBalances(tripId, latest.members, remaining) });
    }
    set({ messages: latest.messages.filter(keepMessage) });
    for (const id of linkedMessageIds) {
      if (chatOutbox.getItem?.(id)?.tripId === tripId) await chatOutbox.remove(id);
    }
    if (epoch !== accountEpoch()) return false;

    if (change) {
      const outcome = await sendChanges(change, direct);
      if (epoch !== accountEpoch()) return false;
      if (outcome === 'changed' || outcome === 'refused') {
        await get().loadTripDetails(tripId, true);
        return false;
      }
    } else if (plan && isSupabaseConfigured && isValidUUID(expenseId)) {
      // A move already removed the verified parent and its cascading shares.
      try {
        await removeExpenseCards(tripId, expenseId, Array.from(linkedMessageIds), isSettlement,
          () => epoch === accountEpoch());
      } catch (err: any) {
        console.log('deleteExpense cloud notice:', err?.message);
      }
    }

    // Recompute friend balances so Friends list stays in sync
    try {
      const { useContactsStore } = require('../contacts/useContactsStore');
      const { useAuthStore } = require('../auth/useAuthStore');
      const activeId = useAuthStore.getState().user?.id;
      useContactsStore.getState().computeFriendBalances(get().trips, activeId).catch(() => {});
      useContactsStore.getState().fetchFriendsSummary(activeId).catch(() => {});
    } catch {}

    return true;
  },

  moveExpenseToTrip: async ({ fromTripId, toTripId, expenseId, userId, edits }) => {
    if (!fromTripId || !toTripId || !expenseId || fromTripId === toTripId ||
        movingExpenses.has(expenseId) || deletedExpenseIdsSet.has(expenseId)) return false;
    const epoch = accountEpoch();
    movingExpenses.set(expenseId, null);
    try {
      const matches = (row: Expense) => row.id === expenseId && row.trip_id === fromTripId;
      let existingExpense = get().expenses.find(matches);
      if (!existingExpense) {
        const raw = await AppStorage.getItem('@splityourtrip_local_details_' + fromTripId);
        if (raw) existingExpense = JSON.parse(raw).expenses?.find(matches);
      }
      if (!existingExpense || existingExpense.category === 'settlement' ||
          disputeFields(existingExpense, {}).is_paused) return false;

      let toTripMembers = get().members.filter(m => m.trip_id === toTripId);
      if (!toTripMembers.length) {
        const raw = await AppStorage.getItem('@splityourtrip_local_details_' + toTripId);
        if (raw) toTripMembers = (JSON.parse(raw).members || []).filter((m: TripMember) => m.trip_id === toTripId);
      }
      if (!toTripMembers.length && isSupabaseConfigured && isValidUUID(toTripId)) {
        const { data } = await supabase.from('trip_members').select('*').eq('trip_id', toTripId);
        toTripMembers = (data || []) as TripMember[];
      }
      const auth = useAuthStore.getState();
      const currentUserId = auth.user?.id || auth.profile?.id || userId || 'local_user';
      if (userId && userId !== currentUserId) return false;
      const me = confirmedViewer(toTripMembers, currentUserId);
      if (!me || epoch !== accountEpoch() || deletedExpenseIdsSet.has(expenseId)) return false;
      const participants = toTripMembers.filter(m => m.status !== 'declined').map(m => m.id);
      if (edits && (!participants.includes(edits.paidByMemberId) ||
          edits.participantMemberIds.some(id => !participants.includes(id)))) return false;

      // Apply the form's reviewed values in the one destination insert. The
      // source ID cannot be used to edit the new bill after the move.
      const values = edits ?? {
        paidByMemberId: me.id, amountPaise: existingExpense.amount, description: existingExpense.description,
        notes: existingExpense.notes, paidTo: existingExpense.paid_to,
        upiTxnId: existingExpense.upi_txn_id || undefined, category: existingExpense.category || 'General',
        paymentMode: existingExpense.payment_mode || 'upi', splitType: 'equal' as const,
        participantMemberIds: participants, location: existingExpense.location,
        latitude: existingExpense.latitude, longitude: existingExpense.longitude,
        attachmentUrl: existingExpense.attachment_url, attachmentName: existingExpense.attachment_name,
        attachmentType: existingExpense.attachment_type,
      };
      const shares = values.splitType === 'equal'
        ? splitEqual(values.amountPaise, values.participantMemberIds) : values.customSplits ?? [];
      if (values.category === 'settlement' || !splitExact(shares, values.amountPaise).valid ||
          shares.some(s => !participants.includes(s.memberId))) return false;
      const targetTrip = get().trips.find(t => t.id === toTripId);
      if (targetTrip?.trip_type === 'trip' && targetTrip.status === 'settled') return false;
      const active = () => epoch === accountEpoch() && useAuthStore.getState().user?.id === currentUserId &&
        (!accountId() || accountId() === currentUserId);
      if (!active()) return false;

      // Use persisted data for the handoff. Volatile fallback rows can be lost on restart.
      const sourceKey = '@splityourtrip_local_details_' + fromTripId;
      const destinationKey = '@splityourtrip_local_details_' + toTripId;
      const sourceVersion = expenseVersion(existingExpense);
      const sourceUnchanged = async () => {
        const raw = await AppStorage.getItem(sourceKey, durable);
        const source: Expense | undefined = raw ? JSON.parse(raw).expenses?.find(matches) : undefined;
        return active() && source && expenseVersion(source) === sourceVersion &&
          !disputeFields(source, {}).is_paused && !deletedExpenseIdsSet.has(expenseId);
      };
      if (!await sourceUnchanged()) return false;

      const key = moveKey(expenseId);
      const saved = await AppStorage.getItem(key, durable);
      if (!active()) return false;
      const cloud = isSupabaseConfigured && isValidUUID(toTripId);
      if (isSupabaseConfigured && isValidUUID(expenseId) && !cloud) return false;
      const request = JSON.stringify([values.paidByMemberId, values.amountPaise, values.description.trim(),
        values.category, values.paymentMode, values.splitType, values.notes, values.paidTo, values.upiTxnId,
        values.location, values.latitude, values.longitude, values.attachmentUrl, values.attachmentName,
        values.attachmentType, shares.map(s => [s.memberId, s.shareAmount])]);
      const plan: ExpenseMove = saved ? JSON.parse(saved) : {
        ownerId: currentUserId, fromTripId, sourceId: expenseId, sourceVersion,
        toTripId, request, cloud, id: generateUUID(), token: generateUUID(),
        amount: values.amountPaise, payer: values.paidByMemberId, description: values.description.trim(),
        splits: shares.map(s => ({ ...s, id: generateUUID() })), stage: 'prepared',
      };
      if (plan.ownerId !== currentUserId || plan.fromTripId !== fromTripId || plan.toTripId !== toTripId ||
          plan.sourceId !== expenseId || plan.sourceVersion !== sourceVersion || plan.request !== request ||
          plan.cloud !== cloud || !isValidUUID(plan.id) || !isValidUUID(plan.token) ||
          deletedExpenseIdsSet.has(plan.id) || deletedTripIdsSet.has(toTripId)) return false;

      const readDestination = async (): Promise<Expense | undefined> => {
        const raw = await AppStorage.getItem(destinationKey, durable);
        return raw ? JSON.parse(raw).expenses?.find((row: Expense) => row.id === plan.id) : undefined;
      };
      let copy = await readDestination();
      if (!active()) return false;
      if (!copy || canResumeMoveSplits(plan, copy)) {
        if (plan.stage !== 'prepared') return false;
        if (cloud && isValidUUID(expenseId) && !await cloudSourceMatches(plan, existingExpense, epoch)) return false;
        if (!saved && !await saveMove(plan, epoch)) return false;
        if (!get().members.some(m => m.trip_id === toTripId)) {
          set(state => ({ members: [...state.members, ...toTripMembers] }));
        }
        const ok = await get().addExpense({
          ...values, tripId: toTripId, expenseId: plan.id, userId: currentUserId,
        }, plan);
        if (!ok || !active()) return false;
        copy = await readDestination();
      }
      if (!active() || !copy || !matchesMovedExpense(plan, copy)) return false;
      if (plan.stage === 'prepared') {
        plan.stage = 'saved';
        if (!await saveMove(plan, epoch)) return false;
      }
      if (!await sourceUnchanged()) return false;
      if (cloud && isValidUUID(expenseId) && plan.stage !== 'sourceRemoved') {
        if (!await removeMovedSource(plan, existingExpense, epoch)) return false;
        plan.stage = 'sourceRemoved';
        if (!await saveMove(plan, epoch)) return false;
      }
      if (!active()) return false;
      movingExpenses.set(expenseId, {source: existingExpense, plan});
      if (!await get().deleteExpense(fromTripId, expenseId) || !active()) return false;
      await AppStorage.removeItem(key).catch(() => {});
      if (!active()) return false;

      // 6. Refresh summary and trips
      try {
        const { useContactsStore } = require('../contacts/useContactsStore');
        if (currentUserId) {
          useContactsStore.getState().fetchFriendsSummary(currentUserId).catch(() => {});
          get().fetchTrips(currentUserId);
        }
      } catch {}

      return true;
    } catch (err) {
      console.warn('[moveExpenseToTrip] Error moving expense:', err);
      return false;
    } finally {
      movingExpenses.delete(expenseId);
    }
  },

  disputeExpense: async data => {
    const { tripId, expenseId, reason, reporterId, reporterName, disputedAmountPaise, disputedDate } = data;
    const currentExpenses = get().expenses;
    const exp = currentExpenses.find(e => e.id === expenseId);
    if (!exp) return false;
    const trip = get().trips.find(t => t.id === tripId);
    const nowIso = new Date().toISOString();
    const effectiveDisputedDate = disputedDate || nowIso;

    // 1. Mark expense as paused and disputed in local state
    const updatedExpenses = currentExpenses.map(e => {
      if (e.id === expenseId) {
        return {
          ...e,
          is_paused: true,
          is_disputed: true,
          status: 'paused' as const,
          dispute_reason: reason.trim(),
          disputed_by: reporterId,
          disputed_by_name: reporterName,
          disputed_at: nowIso,
          disputed_amount_paise: disputedAmountPaise,
          disputed_date: effectiveDisputedDate,
        };
      }
      return e;
    });

    // Recompute balances with active expenses only (computeBalances filters paused expenses)
    const tripMembers = get().members.filter(m => !m.trip_id || m.trip_id === tripId);
    const newBalances = computeBalances(tripId, tripMembers, updatedExpenses);

    set({
      expenses: updatedExpenses,
      balances: newBalances,
    });

    // 2. Persist to AppStorage local details cache
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (raw) {
        const details = JSON.parse(raw);
        details.expenses = (details.expenses || []).map((e: any) =>
          e.id === expenseId
            ? {
                ...e,
                is_paused: true,
                is_disputed: true,
                status: 'paused',
                dispute_reason: reason.trim(),
                disputed_by: reporterId,
                disputed_by_name: reporterName,
                disputed_at: nowIso,
                disputed_amount_paise: disputedAmountPaise,
                disputed_date: effectiveDisputedDate,
              }
            : e
        );
        details.balances = newBalances;
        await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
      }
    } catch (err) {
      console.warn('[disputeExpense] Local cache notice:', err);
    }

    // 3. Persist to Supabase
    if (isSupabaseConfigured && isValidUUID(expenseId)) {
      try {
        const client = supabase;
        let merchantObj: any = {};
        if (exp.merchant_name && typeof exp.merchant_name === 'string') {
          try {
            merchantObj = JSON.parse(exp.merchant_name);
          } catch {
            merchantObj = { payer_name: exp.merchant_name };
          }
        }
        merchantObj.is_paused = true;
        merchantObj.is_disputed = true;
        merchantObj.status = 'paused';
        merchantObj.dispute_reason = reason.trim();
        merchantObj.disputed_by = reporterId;
        merchantObj.disputed_by_name = reporterName;
        merchantObj.disputed_at = nowIso;
        merchantObj.disputed_amount_paise = disputedAmountPaise ?? null;
        merchantObj.resolved_by = null;
        merchantObj.resolved_at = null;
        if (effectiveDisputedDate) merchantObj.disputed_date = effectiveDisputedDate;

        const updateData: any = {
          is_paused: true,
          is_disputed: true,
          status: 'paused',
          dispute_reason: reason.trim(),
          disputed_by_name: reporterName,
          disputed_at: nowIso,
          merchant_name: JSON.stringify(merchantObj),
        };
        if (isValidUUID(reporterId)) {
          updateData.disputed_by = reporterId;
        }

        const { error: updateErr } = await client
          .from('expenses')
          .update(updateData)
          .eq('id', expenseId);

        if (updateErr) {
          try {
            await client
              .from('expenses')
              .update({ merchant_name: JSON.stringify(merchantObj) })
              .eq('id', expenseId);
          } catch {}
        }
      } catch (dbErr) {
        console.warn('[disputeExpense] Supabase notice:', dbErr);
      }
    }

    // 4. Update existing dispute message in place (or create one if none exists yet)
    const formattedTotal = formatCurrencyAmount(exp.amount, trip?.currency || 'INR');
    const disputedAmtStr = disputedAmountPaise
      ? ` (Disputed: ${formatCurrencyAmount(disputedAmountPaise, trip?.currency || 'INR')})`
      : ` (${formattedTotal})`;
    const disputeText = `⏸️ Payment Paused: ${reporterName} disagreed on "${exp.description || 'Expense'}"${disputedAmtStr} - Reason: "${reason.trim()}"`;

    const updatedDisputeData = {
      id: expenseId,
      trip_id: tripId,
      description: exp.description || 'Expense',
      notes: exp.notes || null,
      paid_to: exp.paid_to || null,
      amount: exp.amount || 0,
      currency: trip?.currency || 'INR',
      paid_by_name: exp.payerName || 'Member',
      paid_by_id: exp.paid_by || '',
      split_count: expenseCardSplit(exp).split_count,
      is_paused: true,
      is_disputed: true,
      status: 'paused' as const,
      dispute_reason: reason.trim(),
      disputed_by: reporterName,
      disputed_by_id: reporterId,
      disputed_at: nowIso,
      disputed_amount_paise: disputedAmountPaise,
      disputed_date: effectiveDisputedDate,
      resolved_by: null,
      resolved_at: null,
    };

    const disputePayload = JSON.stringify({
      type: 'dispute',
      text: disputeText,
      expense_id: expenseId,
      resolved_by: null,
      resolved_at: null,
      expense_data: updatedDisputeData,
    });

    const currentMessagesForDispute = get().messages;
    const existingDisputeIdx = findLatestDisputeMessageIndex(currentMessagesForDispute, tripId, expenseId);

    if (existingDisputeIdx >= 0) {
      const existingMsg = currentMessagesForDispute[existingDisputeIdx];
      const updatedMsg: TripMessage = {
        ...existingMsg,
        type: 'dispute',
        message: disputePayload,
        content: disputePayload,
        expense_id: expenseId,
        expense_data: updatedDisputeData,
      };
      const newMessages = [...currentMessagesForDispute];
      newMessages[existingDisputeIdx] = updatedMsg;
      set({ messages: newMessages });

      try {
        const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
        if (raw) {
          const details = JSON.parse(raw);
          const storedMsgs: TripMessage[] = Array.isArray(details.messages) ? details.messages : [];
          const storedIdx = findLatestDisputeMessageIndex(storedMsgs, tripId, expenseId);
          if (storedIdx >= 0) {
            storedMsgs[storedIdx] = { ...storedMsgs[storedIdx], ...updatedMsg };
            details.messages = storedMsgs;
          } else {
            details.messages = newMessages.filter(m => m.trip_id === tripId);
          }
          await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
        }
      } catch {}

      if (isSupabaseConfigured && isValidUUID(existingMsg.id)) {
        try {
          await supabase.from('trip_messages').update({ message: disputePayload }).eq('id', existingMsg.id);
          await supabase.from('messages').update({ content: disputePayload }).eq('id', existingMsg.id);
        } catch {}
      }
    } else {
      await get().sendMessage(tripId, reporterId, reporterName, disputePayload);
    }

    // 5. Update friend balances if needed
    try {
      const { useContactsStore } = require('../contacts/useContactsStore');
      const { useAuthStore } = require('../auth/useAuthStore');
      const activeId = useAuthStore.getState().user?.id;
      useContactsStore.getState().computeFriendBalances(get().trips, activeId).catch(() => {});
      useContactsStore.getState().fetchFriendsSummary(activeId).catch(() => {});
    } catch {}

    return true;
  },

  reportExpense: async data => {
    return get().disputeExpense(data);
  },

  resolveExpenseDispute: async data => {
    const { tripId, expenseId, resolverName } = data;
    const currentExpenses = get().expenses;
    const exp = currentExpenses.find(e => e.id === expenseId);
    if (!exp) return false;
    const trip = get().trips.find(t => t.id === tripId);
    const nowIso = new Date().toISOString();

    // 1. Mark expense as active (unpaused) in local state
    const updatedExpenses = currentExpenses.map(e => {
      if (e.id === expenseId) {
        return {
          ...e,
          is_paused: false,
          is_disputed: false,
          status: 'active' as const,
          dispute_reason: null,
          disputed_by: null,
          disputed_by_name: null,
          disputed_at: null,
          disputed_amount_paise: null,
          disputed_date: null,
        };
      }
      return e;
    });

    const tripMembers = get().members.filter(m => !m.trip_id || m.trip_id === tripId);
    const newBalances = computeBalances(tripId, tripMembers, updatedExpenses);

    set({
      expenses: updatedExpenses,
      balances: newBalances,
    });

    // 2. Persist to AppStorage
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (raw) {
        const details = JSON.parse(raw);
        details.expenses = (details.expenses || []).map((e: any) =>
          e.id === expenseId
            ? {
                ...e,
                is_paused: false,
                is_disputed: false,
                status: 'active',
                dispute_reason: null,
                disputed_by: null,
                disputed_by_name: null,
                disputed_at: null,
                disputed_amount_paise: null,
                disputed_date: null,
              }
            : e
        );
        details.balances = newBalances;
        await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
      }
    } catch (err) {
      console.warn('[resolveExpenseDispute] Local cache notice:', err);
    }

    // 3. Persist to Supabase
    if (isSupabaseConfigured && isValidUUID(expenseId)) {
      try {
        const client = supabase;
        let merchantObj: any = {};
        if (exp.merchant_name && typeof exp.merchant_name === 'string') {
          try {
            merchantObj = JSON.parse(exp.merchant_name);
          } catch {
            merchantObj = { payer_name: exp.merchant_name };
          }
        }
        merchantObj.is_paused = false;
        merchantObj.is_disputed = false;
        merchantObj.status = 'active';
        merchantObj.dispute_reason = null;
        merchantObj.disputed_by = null;
        merchantObj.disputed_by_name = null;
        merchantObj.disputed_at = null;
        merchantObj.disputed_amount_paise = null;
        merchantObj.disputed_date = null;
        merchantObj.resolved_by = resolverName;
        merchantObj.resolved_at = nowIso;

        const updateData: any = {
          is_paused: false,
          is_disputed: false,
          status: 'active',
          dispute_reason: null,
          disputed_by: null,
          disputed_by_name: null,
          disputed_at: null,
          merchant_name: JSON.stringify(merchantObj),
        };

        const { error: updateErr } = await client
          .from('expenses')
          .update(updateData)
          .eq('id', expenseId);

        if (updateErr) {
          try {
            await client
              .from('expenses')
              .update({ merchant_name: JSON.stringify(merchantObj) })
              .eq('id', expenseId);
          } catch {}
        }
      } catch (dbErr) {
        console.warn('[resolveExpenseDispute] Supabase notice:', dbErr);
      }
    }

    // 4. Update the existing dispute message in place with resolved status (never spawn a duplicate card)
    const formattedAmount = formatCurrencyAmount(exp.amount, trip?.currency || 'INR');
    const resolveText = `▶️ Dispute Resolved: "${exp.description || 'Expense'}" (${formattedAmount}) was resumed by ${resolverName} and added back to active balances.`;

    const currentMessagesForResolve = get().messages;
    const existingDisputeIdx = findLatestDisputeMessageIndex(currentMessagesForResolve, tripId, expenseId);

    if (existingDisputeIdx >= 0) {
      const existingMsg = currentMessagesForResolve[existingDisputeIdx];
      let prevPayload: any = {};
      for (const raw of [existingMsg.content, existingMsg.message]) {
        if (typeof raw === 'string' && raw.trim().startsWith('{')) {
          try { prevPayload = JSON.parse(raw); break; } catch {}
        }
      }
      const prevExpData: any = existingMsg.expense_data || prevPayload?.expense_data || {};

      const updatedResolvedData = {
        ...prevExpData,
        id: expenseId,
        trip_id: tripId,
        description: exp.description || prevExpData.description || 'Expense',
        notes: exp.notes ?? prevExpData.notes ?? null,
        paid_to: exp.paid_to ?? prevExpData.paid_to ?? null,
        amount: exp.amount || prevExpData.amount || 0,
        currency: trip?.currency || prevExpData.currency || 'INR',
        paid_by_name: exp.payerName || prevExpData.paid_by_name || 'Member',
        paid_by_id: exp.paid_by || prevExpData.paid_by_id || '',
        split_count: expenseCardSplit(exp).split_count || prevExpData.split_count || 0,
        status: 'active' as const,
        is_paused: false,
        is_disputed: false,
        dispute_reason: prevExpData.dispute_reason ?? exp.dispute_reason ?? null,
        disputed_by: prevExpData.disputed_by ?? exp.disputed_by_name ?? null,
        disputed_by_id: prevExpData.disputed_by_id ?? exp.disputed_by ?? null,
        disputed_at: prevExpData.disputed_at ?? exp.disputed_at ?? null,
        disputed_amount_paise: prevExpData.disputed_amount_paise ?? exp.disputed_amount_paise ?? null,
        disputed_date: prevExpData.disputed_date ?? exp.disputed_date ?? null,
        resolved_by: resolverName,
        resolved_at: nowIso,
      };

      const updatedDisputePayload = JSON.stringify({
        type: 'dispute',
        text: resolveText,
        expense_id: expenseId,
        resolved_by: resolverName,
        resolved_at: nowIso,
        expense_data: updatedResolvedData,
      });

      const updatedMsg: TripMessage = {
        ...existingMsg,
        type: 'dispute',
        message: updatedDisputePayload,
        content: updatedDisputePayload,
        expense_id: expenseId,
        expense_data: updatedResolvedData,
      };

      const newMessages = [...currentMessagesForResolve];
      newMessages[existingDisputeIdx] = updatedMsg;
      set({ messages: newMessages });

      try {
        const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
        if (raw) {
          const details = JSON.parse(raw);
          const storedMsgs: TripMessage[] = Array.isArray(details.messages) ? details.messages : [];
          const storedIdx = findLatestDisputeMessageIndex(storedMsgs, tripId, expenseId);
          if (storedIdx >= 0) {
            storedMsgs[storedIdx] = { ...storedMsgs[storedIdx], ...updatedMsg };
            details.messages = storedMsgs;
          } else {
            details.messages = newMessages.filter(m => m.trip_id === tripId);
          }
          await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
        }
      } catch {}

      if (isSupabaseConfigured && isValidUUID(existingMsg.id)) {
        try {
          await supabase.from('trip_messages').update({ message: updatedDisputePayload }).eq('id', existingMsg.id);
          await supabase.from('messages').update({ content: updatedDisputePayload }).eq('id', existingMsg.id);
        } catch {}
      }
    } else {
      // Fallback only when no original dispute message exists locally
      const resolvePayload = JSON.stringify({
        type: 'dispute_resolved',
        text: resolveText,
        expense_id: expenseId,
        resolved_by: resolverName,
        resolved_at: nowIso,
        expense_data: {
          id: expenseId,
          trip_id: tripId,
          description: exp.description || 'Expense',
          notes: exp.notes || null,
          paid_to: exp.paid_to || null,
          amount: exp.amount || 0,
          currency: trip?.currency || 'INR',
          status: 'active',
          is_paused: false,
          is_disputed: false,
          resolved_by: resolverName,
          resolved_at: nowIso,
        },
      });

      const { useAuthStore } = require('../auth/useAuthStore');
      const currentUserId = useAuthStore.getState().user?.id || 'system';
      await get().sendMessage(tripId, currentUserId, resolverName, resolvePayload);
    }

    // 5. Update friend balances if needed
    try {
      const { useAuthStore } = require('../auth/useAuthStore');
      const { useContactsStore } = require('../contacts/useContactsStore');
      const activeId = useAuthStore.getState().user?.id;
      useContactsStore.getState().computeFriendBalances(get().trips, activeId).catch(() => {});
      useContactsStore.getState().fetchFriendsSummary(activeId).catch(() => {});
    } catch {}

    return true;
  },

  sendMessage: async (
    tripId: string,
    senderId: string,
    senderName: string,
    text: string,
    mediaData?: {
      type: 'image' | 'video' | 'document' | 'audio';
      url: string;
      localUri?: string;
      name?: string;
      size?: string;
      duration?: number;
    },
    chatTypeOverride?: 'group' | 'individual'
  ) => {
    if (!text.trim() && !mediaData) return false;

    let msgType:
      | 'text'
      | 'expense'
      | 'dispute'
      | 'system'
      | 'image'
      | 'video'
      | 'document'
      | 'audio'
      | 'payment_claim'
      | 'payment_settlement'
      | 'payment_request'
      | 'location_suggestion' =
      mediaData ? mediaData.type : 'text';
    let displayText = text.trim();
    let expData: any = undefined;
    let expId: string | undefined = undefined;
    let rawPayloadObj: any = undefined;

    if (text.startsWith('{') && text.includes('"type":')) {
      try {
        const parsed = JSON.parse(text);
        rawPayloadObj = parsed;
        if (parsed.type) {
          msgType = parsed.type === 'dispute_resolved' ? 'system' : parsed.type;
        }
        if (parsed.text) displayText = parsed.text;
        else if (parsed.type === 'payment_claim' || parsed.type === 'payment_settlement') {
          const amt = Number(parsed.amountPaise || parsed.amount_paise) || 0;
          displayText = `💸 ${parsed.paymentMode === 'cash' ? '💵 Cash' : '📱 UPI'} Payment: ${formatCurrencyAmount(amt, get().trips.find(t => t.id === tripId)?.currency)}`;
        }
        if (parsed.expense_id) expId = parsed.expense_id;
        if (parsed.expense_data) expData = parsed.expense_data;
      } catch {}
    }

    const localMsgId = generateUUID();
    const createdAt = new Date().toISOString();

    const tripObj = get().trips.find(t => t.id === tripId) || get().activeTrip;
    const isFriendSplit = ledgerKind(tripObj) === 'friend_split';
    const chatType: 'group' | 'individual' =
      chatTypeOverride || (isFriendSplit ? 'individual' : 'group');

    let effectiveSenderName = senderName?.trim() || '';
    if (!effectiveSenderName || effectiveSenderName.toLowerCase() === 'you') {
      const authState = useAuthStore.getState();
      effectiveSenderName =
        authState.profile?.full_name ||
        authState.profile?.name ||
        authState.user?.email?.split('@')[0] ||
        'Member';
    }

    let fullPayload = text.trim();
    const isPaymentType =
      msgType === 'payment_claim' ||
      msgType === 'payment_settlement' ||
      msgType === 'payment_request' ||
      (rawPayloadObj && (rawPayloadObj.type === 'payment_claim' || rawPayloadObj.type === 'payment_settlement'));

    if (mediaData && !isPaymentType) {
      fullPayload = JSON.stringify({
        type: mediaData.type,
        text:
          displayText ||
          (mediaData.type === 'image'
            ? '📷 Photo'
            : mediaData.type === 'video'
            ? '🎥 Video'
            : mediaData.type === 'audio'
            ? '🎤 Voice message'
            : '📄 Document'),
        chat_type: chatType,
        media_url: mediaData.url,
        media_name: mediaData.name,
        media_size: mediaData.size,
        duration: mediaData.duration,
        is_sent: false,
        is_seen: false,
      });
    } else if (fullPayload.startsWith('{') && fullPayload.includes('"type":')) {
      try {
        const parsed = JSON.parse(fullPayload);
        parsed.chat_type = chatType;
        parsed.text = parsed.text || displayText;
        parsed.is_sent = true;
        parsed.is_seen = false;
        if (mediaData?.url && !parsed.mediaUrl && !parsed.screenshotUrl) {
          parsed.mediaUrl = mediaData.url;
        }
        rawPayloadObj = parsed;
        fullPayload = JSON.stringify(parsed);
      } catch {}
    } else {
      fullPayload = JSON.stringify({
        type: 'text',
        text: displayText,
        chat_type: chatType,
        is_sent: true,
        is_seen: false,
      });
    }

    const localMsg: TripMessage = {
      id: localMsgId,
      trip_id: tripId,
      sender_id: senderId,
      sender_name: effectiveSenderName,
      message: displayText,
      content: fullPayload,
      type: msgType,
      chat_type: chatType,
      media_url: rawPayloadObj?.mediaUrl || rawPayloadObj?.screenshotUrl || mediaData?.url,
      media_name: mediaData?.name,
      media_size: mediaData?.size,
      duration: mediaData?.duration || rawPayloadObj?.duration,
      expense_id: expId,
      expense_data: expData,
      payload: rawPayloadObj,
      is_sent: false,
      is_seen: false,
      is_edited: false,
      created_at: createdAt,
    };

    // 1. Immediately insert optimistic message into state & local details (instant <10ms display)
    set(state => ({ messages: [...state.messages, localMsg] }));

    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      const details = raw ? JSON.parse(raw) : {};
      details.messages = [...(details.messages || []), localMsg];
      await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
    } catch {}

    // 2. Enqueue into persistent Outbox queue (handles background upload, cloud insert, and auto-retry if offline)
    try {
      const authUser = useAuthStore.getState().user;
      const currentAuthUserId = authUser?.id && isValidUUID(authUser.id) ? authUser.id : null;
      let validSenderId: string | null = null;
      if (currentAuthUserId && (senderId === currentAuthUserId || !isValidUUID(senderId) || senderId === 'local_user' || senderId === 'admin')) {
        validSenderId = currentAuthUserId;
      } else if (currentAuthUserId) {
        validSenderId = currentAuthUserId;
      }

      const queued = await chatOutbox.enqueue({
        id: localMsgId,
        tripId,
        senderId: validSenderId || senderId,
        senderName: effectiveSenderName,
        text: displayText,
        type: msgType,
        chatType,
        mediaData: mediaData
          ? {
              type: mediaData.type,
              localUri: (mediaData as any).localUri || mediaData.url,
              remoteUrl: mediaData.url?.startsWith('http') ? mediaData.url : undefined,
              name: mediaData.name,
              size: mediaData.size,
              duration: mediaData.duration,
            }
          : undefined,
        payload: rawPayloadObj,
        status: 'queued',
        createdAt,
        retryCount: 0,
      });
      return queued !== false;
    } catch (enqueueErr) {
      console.warn('Failed to enqueue outbox message:', enqueueErr);
      return false;
    }
  },

  handleOutboxMessageDelivered: (
    messageId: string,
    tripId: string,
    remoteUrl?: string,
    duration?: number
  ) => {
    const epoch = accountEpoch();
    const delivered = (m: TripMessage): TripMessage => {
      if (m.id !== messageId || (m.trip_id && m.trip_id !== tripId)) return m;
      const proof = remoteUrl ? uploadedPaymentProof(messageData(m), remoteUrl) : undefined;
      return {
        ...m,
        ...(proof ? { payload: proof, content: JSON.stringify(proof) } : {}),
        is_sent: true,
        media_url: remoteUrl || m.media_url,
        duration: duration || m.duration,
      };
    };
    set(state => ({ messages: state.messages.map(delivered) }));

    const key = '@splityourtrip_local_details_' + tripId;
    AppStorage.getItem(key).then(raw => {
      if (!raw || epoch !== accountEpoch()) return;
      const details = JSON.parse(raw);
      details.messages = (details.messages || []).map(delivered);
      return AppStorage.setItem(key, JSON.stringify(details));
    }).catch(() => {});
  },

  markTripMessagesAsSeen: async (tripId: string, currentUserId: string) => {
    if (!tripId) return;
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    // 1. Immediately record last read timestamp so this trip is marked seen
    try {
      await AppStorage.setItem(`@splityourtrip_last_read_${tripId}`, String(nowMs));
    } catch {}

    // 2. Clear unseen badge in contacts store immediately
    try {
      const { useContactsStore } = require('../contacts/useContactsStore');
      useContactsStore.setState((s: any) => ({
        contacts: s.contacts.map((c: any) =>
          c.defaultTripId === tripId || c.trips?.some((t: any) => t.id === tripId) || c.id === tripId
            ? { ...c, unseenMessagesCount: 0 }
            : c
        ),
      }));
    } catch {}

    // 3. Immediately update Zustand in-memory state
    let didChange = false;
    set(state => {
      const updated = state.messages.map(m => {
        const isFromOther = m.sender_id !== currentUserId && m.sender_id !== 'local_user';
        if ((!m.trip_id || m.trip_id === tripId) && isFromOther && !m.is_seen) {
          didChange = true;
          return { ...m, is_seen: true, is_sent: true, seen_at: nowIso };
        }
        return m;
      });
      return didChange ? { messages: updated } : state;
    });

    // 4. Persist locally to trip details cache
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (raw) {
        const details = JSON.parse(raw);
        let detailsChanged = false;
        details.messages = (details.messages || []).map((m: any) => {
          const isFromOther = m.sender_id !== currentUserId && m.sender_id !== 'local_user';
          if (isFromOther && !m.is_seen) {
            detailsChanged = true;
            return { ...m, is_seen: true, is_sent: true, seen_at: nowIso };
          }
          return m;
        });
        if (detailsChanged) {
          await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
        }
      }
    } catch {}

    // Throttle remote mark seen: only 1 remote sync per 5 seconds per trip
    const lastMark = markSeenTimestamps[tripId] || 0;
    if (Date.now() - lastMark < 5000) {
      return;
    }
    markSeenTimestamps[tripId] = Date.now();

    // 4. Update on Supabase so seen status is persisted across fresh installs and devices
    if (isSupabaseConfigured && isValidUUID(tripId)) {
      try {
        const client = supabase;
        const { data: rows, error } = await client
          .from('trip_messages')
          .select('id, message, sender_id')
          .eq('trip_id', tripId);

        if (!error && rows && rows.length > 0) {
          const updatePromises: Promise<any>[] = [];
          for (const row of rows) {
            if (row.sender_id && currentUserId && row.sender_id === currentUserId) continue;

            const parsed = parseMessagePayload(row.message || '');
            if (!parsed.is_seen) {
              let updatedPayload = '';
              try {
                const obj = JSON.parse(row.message || '{}');
                obj.is_seen = true;
                obj.seen_at = nowIso;
                updatedPayload = JSON.stringify(obj);
              } catch {
                updatedPayload = JSON.stringify({
                  type: 'text',
                  text: row.message || '',
                  is_seen: true,
                  seen_at: nowIso,
                });
              }

              // Update message column payload in parallel
              updatePromises.push(
                Promise.resolve(
                  client
                    .from('trip_messages')
                    .update({ message: updatedPayload })
                    .eq('id', row.id)
                )
              );
            }
          }
          if (updatePromises.length > 0) {
            await Promise.all(updatePromises);
          }
        }
      } catch (err: any) {
        console.log('markTripMessagesAsSeen cloud sync note:', err?.message);
      }
    }
  },

  editTripMessage: async (tripId: string, messageId: string, newText: string) => {
    if (!newText.trim() || !messageId) return false;
    const cleanText = newText.trim();
    const nowIso = new Date().toISOString();

    let updatedPayload = '';
    const currentMsg = get().messages.find(m => m.id === messageId && m.trip_id === tripId);
    if (!currentMsg) return false;
    if (cleanText.startsWith('{') && cleanText.includes('"type":')) {
      try {
        const parsed = JSON.parse(cleanText);
        parsed.is_edited = true;
        parsed.edited_at = nowIso;
        updatedPayload = JSON.stringify(parsed);
      } catch {
        updatedPayload = cleanText;
      }
    } else if (currentMsg?.content && currentMsg.content.startsWith('{')) {
      try {
        const obj = JSON.parse(currentMsg.content);
        obj.text = cleanText;
        obj.is_edited = true;
        obj.edited_at = nowIso;
        updatedPayload = JSON.stringify(obj);
      } catch {
        updatedPayload = JSON.stringify({
          type: 'text',
          text: cleanText,
          is_edited: true,
          edited_at: nowIso,
        });
      }
    } else {
      updatedPayload = JSON.stringify({
        type: 'text',
        text: cleanText,
        is_edited: true,
        edited_at: nowIso,
      });
    }

    const parsedNew = parseMessagePayload(updatedPayload);

    // 1. Instantly update in Zustand
    set(state => ({
      messages: state.messages.map(m =>
        m.id === messageId && (!m.trip_id || m.trip_id === tripId)
          ? {
              ...m,
              message: parsedNew.displayText || cleanText,
              content: updatedPayload,
              type: parsedNew.msgType || m.type,
              payload: parsedNew.rawPayload || m.payload,
              media_url: parsedNew.mediaUrl || m.media_url,
              is_edited: true,
            }
          : m
      ),
    }));

    // 2. Persist locally
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${tripId}`);
      if (raw) {
        const details = JSON.parse(raw);
        details.messages = (details.messages || []).map((m: any) =>
          m.id === messageId && (!m.trip_id || m.trip_id === tripId)
            ? {
                ...m,
                message: parsedNew.displayText || cleanText,
                content: updatedPayload,
                type: parsedNew.msgType || m.type,
                payload: parsedNew.rawPayload || m.payload,
                media_url: parsedNew.mediaUrl || m.media_url,
                is_edited: true,
              }
            : m
        );
        await AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
      }
    } catch {}

    // 3. Update on Supabase
    if (isSupabaseConfigured && isValidUUID(tripId)) {
      try {
        const client = supabase;
        await client
          .from('trip_messages')
          .update({ message: updatedPayload })
          .eq('trip_id', tripId).eq('id', messageId);
        await client
          .from('messages')
          .update({ content: updatedPayload })
          .eq('trip_id', tripId).eq('id', messageId);
      } catch (err: any) {
        console.warn('editTripMessage cloud notice:', err?.message);
      }
    }
    return true;
  },

  deleteTripMessage: async (tripId: string, messageId: string) => {
    if (!messageId) return false;

    const epoch = accountEpoch();
    const matches = (row: TripMessage) => row.id === messageId && row.trip_id === tripId;
    const target = get().messages.find(matches);
    if (!target) return false;
    const payment = linkedSettlement(target, tripId, get().expenses);
    if (payment) {
      // The expense deletion also removes its linked cards and updates balances.
      return get().deleteExpense(tripId, payment.id);
    }

    // An unlinked or pending card is a message only. A claim ID may be shared
    // by multiple messages and must never serve as a substring deletion filter.
    if (chatOutbox.getItem?.(messageId)?.tripId === tripId) await chatOutbox.remove(messageId);
    if (epoch !== accountEpoch()) return false;
    set(state => ({ messages: state.messages.filter(row => !matches(row)) }));
    const key = '@splityourtrip_local_details_' + tripId;
    try {
      const raw = await AppStorage.getItem(key);
      if (epoch !== accountEpoch()) return false;
      if (raw) {
        const details = JSON.parse(raw);
        details.messages = (details.messages || []).filter((row: TripMessage) =>
          row.id !== messageId || (row.trip_id && row.trip_id !== tripId)
        );
        await AppStorage.setItem(key, JSON.stringify(details));
      }
    } catch {}

    if (epoch !== accountEpoch()) return false;
    if (isSupabaseConfigured && isValidUUID(tripId)) {
      try {
        for (const table of ['trip_messages', 'messages']) {
          await supabase.from(table).delete().eq('trip_id', tripId).eq('id', messageId);
        }
      } catch (err: any) {
        console.warn('deleteTripMessage cloud notice:', err?.message);
      }
    }
    return true;
  },

  linkGuestWithContact: async ({ tripId, guestMemberId, contact }) => {
    const epoch = accountEpoch();
    const viewerId = useAuthStore.getState().user?.id;
    const trip = get().trips.find(t => t.id === tripId);
    const name = contact.name.trim();
    const phone = contact.phoneNumber?.trim() || null;
    // A phone-book selection may label a guest. Only an explicitly selected
    // profile can change who owns that membership.
    const profileId = contact.profileId || undefined;
    if (!viewerId || !trip || !tripId || !guestMemberId || !name ||
        profileId === viewerId || (profileId && !isValidUUID(profileId))) return false;
    const active = () => epoch === accountEpoch() && useAuthStore.getState().user?.id === viewerId;
    const key = `@splityourtrip_local_details_${tripId}`;
    const lock = epoch + '/' + tripId;
    if (linkingGuests.has(lock)) return false;
    linkingGuests.add(lock);
    try {
      const raw = await AppStorage.getItem(key);
      if (!active()) return false;
      let details = raw ? JSON.parse(raw) : {};
      const live = get().members.filter(m => m.trip_id === tripId);
      const cached: TripMember[] = Array.isArray(details.members) ? details.members : [];
      const direct = ledgerKind(trip) === 'friend_split';
      const eligible = (roster: TripMember[]) => {
        if (roster.some(m => m.trip_id !== tripId) || (direct && roster.length !== 2)) return false;
        const viewer = confirmedViewer(roster, viewerId);
        const targets = roster.filter(m => m.id === guestMemberId);
        if (!viewer || targets.length !== 1 || viewer.id === guestMemberId) return false;
        const guest = targets[0];
        if (guest.profile_id || guest.user_id || guest.is_guest === false || guest.status === 'declined') return false;
        return !profileId || !roster.some(m => m.profile_id === profileId || m.user_id === profileId);
      };
      let roster = cached.length ? cached : live;
      if (!eligible(roster) || (live.length && !eligible(live))) return false;
      // For an existing server ledger the old membership must still be unlinked.
      // An outdated dialog must never reassign someone else's splits.
      const remote = isSupabaseConfigured && isValidUUID(tripId) && !(trip as Trip & {_pendingSync?: boolean})._pendingSync;
      if (remote) {
        if (!isValidUUID(guestMemberId)) return false;
        const result = await withTimeout(supabase.from('trip_members')
          .update({ display_name: name, ...(phone ? {phone_number: phone} : {}), is_guest: !profileId,
            ...(profileId ? {profile_id: profileId, user_id: profileId} : {}) })
          .eq('trip_id',tripId).eq('id',guestMemberId).eq('is_guest',true).is('profile_id',null).is('user_id',null)
          .select('id'), 3500);
        if (!active() || result.error || result.data?.length !== 1 || result.data[0].id !== guestMemberId) return false;
        // Keep messages and bills that arrived while the server checked the link.
        const latest = await AppStorage.getItem(key);
        if (!active()) return false;
        if (latest !== raw) {
          if (!latest) return false;
          details = JSON.parse(latest);
          if (Array.isArray(details.members)) roster = details.members;
          if (!eligible(roster)) return false;
        }
      }
      const updatedMembers = roster.map(m => m.id === guestMemberId ? {
        ...m, display_name: name, phone_number: phone || m.phone_number || null,
        profile_id: profileId, user_id: profileId || null, is_guest: !profileId,
      } : m);
      // Derive payer labels from the original ledger IDs. Two guests may share a name.
      const expenses = normalizeExpensesForTrip(
        Array.isArray(details.expenses) ? details.expenses : get().expenses.filter(e => e.trip_id === tripId),
        updatedMembers
      );
      const balances = computeBalances(tripId, updatedMembers, expenses);
      const updatedTrip = direct ? {
        ...trip, name: 'Split with ' + name,
        friend_id: trip.created_by === viewerId ? profileId || trip.friend_id : trip.friend_id,
      } : trip;

      await AppStorage.setItem(key,JSON.stringify({
        ...details, members: updatedMembers, expenses, balances,
        messages: details.messages ?? get().messages.filter(m => m.trip_id === tripId),
      }));
      if (!active()) return false;
      set(state => ({
        ...(direct ? { trips: state.trips.map(t => t.id === tripId ? updatedTrip : t) } : {}),
        ...(state.activeTrip?.id === tripId ? {
          activeTrip: updatedTrip, members: updatedMembers, expenses, balances,
        } : {}),
      }));
      if (direct) {
        await AppStorage.setItem(getUserTripsStorageKey(viewerId), JSON.stringify(get().trips));
        if (!active()) return false;
      }
      if (remote && profileId) {
        await withTimeout(supabase.from('expense_splits').update({profile_id: profileId})
          .eq('member_id',guestMemberId).is('profile_id',null),3500).catch(() => null);
        if (!active()) return false;
      }
      if (remote && direct) {
        await withTimeout(supabase.from('trips').update({
          name: updatedTrip.name, ...(profileId && trip.created_by === viewerId ? {friend_id: profileId} : {}),
        }).eq('id',tripId),3500).catch(() => null);
        if (!active()) return false;
      }
      const {useContactsStore} = require('../contacts/useContactsStore');
      await useContactsStore.getState().computeFriendBalances(get().trips,viewerId);
      return active();
    } catch {
      return false;
    } finally {
      linkingGuests.delete(lock);
    }
  },

  claimUnlinkedSplits: async (userId: string, rawPhone?: string | null) => {
    if (!isSupabaseConfigured || !isValidUUID(userId) || !rawPhone) return;
    if (useAuthStore.getState().user?.id !== userId) return;
    // The database obtains the identity and verified phone from the session.
    // Older deployments must not fall back to relinking by client-supplied digits.
    try {
      await withTimeout(supabase.rpc('claim_verified_guest_splits'), 4000);
    } catch {
      // Existing memberships remain usable offline.
    }
  },

  findOrCreateFriendSplitTrip: async (friend: {
    id: string;
    name: string;
    phoneNumber?: string | null;
    profileId?: string | null;
    isGuest?: boolean;
    defaultTripId?: string;
  }): Promise<Trip | null> => {
    try {
      const epoch = accountEpoch();
      const authState = useAuthStore.getState();
      const currentUserId = authState.user?.id;
      if (!currentUserId || (authState.profile?.id && authState.profile.id !== currentUserId)) return null;
      const active = () => epoch === accountEpoch() && useAuthStore.getState().user?.id === currentUserId;
      const currentUserName = authState.profile?.full_name || authState.profile?.name || 'You';
      const rawPhone = friend.phoneNumber?.trim() || null;
      let profileId = friend.profileId;
      // A direct guest row already has a member ID. Do not silently claim it
      // for a different account that has since acquired the same phone.
      if (!profileId && !friend.defaultTripId && rawPhone && isSupabaseConfigured) {
        const contact = await get().findContactByPhone(rawPhone);
        if (!active()) return null;
        profileId = contact?.profileId;
      }
      if (profileId === currentUserId || friend.id === currentUserId) return null;
      const selected = { ...friend, profileId };
      const matches = (roster: TripMember[]) => {
        if (roster.length !== 2) return false;
        const viewer = confirmedViewer(roster, currentUserId);
        const peer = viewer && roster.find(m => m.id !== viewer.id);
        return !!peer && peer.status !== 'declined' && includesContact(peer, selected);
      };

      // A cached trip ID can prioritize a lookup, but only its roster can
      // identify both people. In particular a stale friend_id proves nothing.
      const candidates = get().trips.filter(t => ledgerKind(t) === 'friend_split');
      candidates.sort((a,b) => Number(b.id === friend.defaultTripId) - Number(a.id === friend.defaultTripId));
      for (const trip of candidates) {
        let roster = get().members.filter(m => m.trip_id === trip.id);
        if (roster.length < 2) {
          try {
            const raw = await AppStorage.getItem('@splityourtrip_local_details_' + trip.id);
            if (raw) {
              const cached = JSON.parse(raw).members;
              if (Array.isArray(cached)) roster = cached.filter((m: TripMember) => m.trip_id === trip.id);
            }
          } catch {}
          if (!active()) return null;
        }
        if (matches(roster)) return trip;
      }

      if (isSupabaseConfigured && (profileId || friend.defaultTripId || rawPhone)) {
        // Discover only the viewer's direct ledgers. Check both member IDs
        // again before caching or returning a trip, including on a cold start.
        const own = await withTimeout(supabase.from('trip_members')
          .select('trip_id').or(`profile_id.eq.${currentUserId},user_id.eq.${currentUserId}`), 5000);
        if (!active() || own.error || !own.data) return null;
        const ids = [...new Set(own.data.map(m => m.trip_id))];
        if (ids.length) {
          const direct = await withTimeout(supabase.from('trips').select('*')
            .in('id', ids).eq('trip_type', 'friend_split'), 5000);
          if (!active() || direct.error || !direct.data) return null;
          const trips = (direct.data as Trip[]).filter(t => !deletedTripIdsSet.has(t.id));
          if (trips.length) {
            const members = await withTimeout(supabase.from('trip_members').select('*', { count: 'exact' })
              .in('trip_id', trips.map(t => t.id)), 5000);
            if (!active() || members.error || !members.data || members.count !== members.data.length) return null;
            const roster = members.data as TripMember[];
            const found = trips.find(t => matches(roster.filter(m => m.trip_id === t.id)));
            if (found) {
              set(state => ({ trips: [found, ...state.trips.filter(t => t.id !== found.id)] }));
              const key = getUserTripsStorageKey(currentUserId);
              AppStorage.getItem(key).then(raw => {
                if (!active()) return;
                const arr = raw ? JSON.parse(raw) : [];
                if (!arr.some((t: Trip) => t.id === found.id)) {
                  return AppStorage.setItem(key, JSON.stringify([found, ...arr]));
                }
              }).catch(() => {});
              return found;
            }
          }
        }
      }

      // An existing directory row must never create a replacement chat if its
      // participants could not be verified.
      if (!active() || friend.defaultTripId || (profileId && !isValidUUID(profileId))) return null;
      const targetFriendId = profileId || undefined;
      const newTrip = await get().createTrip(
        'Split with ' + friend.name.trim(),
        currentUserId,
        currentUserName,
        'friend_split',
        targetFriendId,
        null,
        null,
        [{ name: friend.name.trim(), phoneNumber: rawPhone || undefined }]
      );

      return active() ? newTrip : null;
    } catch (err: any) {
      console.log('findOrCreateFriendSplitTrip error:', err);
      return null;
    }
  },

  syncTripMessages: async (tripId: string, forceRefresh = false) => {
    if (!isSupabaseConfigured || !isValidUUID(tripId)) return;

    const now = Date.now();
    const lastSync = syncTripMessagesTimestamps[tripId] || 0;
    // 6-second throttle window unless forceRefresh is requested
    if (!forceRefresh && (now - lastSync < 6000)) {
      return;
    }

    if (syncTripMessagesInFlight[tripId]) {
      return syncTripMessagesInFlight[tripId];
    }

    const syncPromise = (async () => {
      syncTripMessagesTimestamps[tripId] = Date.now();
      try {
        const client = supabase;
        const { data, error } = await client
          .from('trip_messages')
          .select('*')
          .eq('trip_id', tripId)
          .order('created_at', { ascending: true });

        if (error || !data) return;

        const serverMsgIds = new Set(data.map(tm => tm.id));
        const currentValidExpenseIds = new Set(get().expenses.map(e => e.id));

        const tripObj = get().trips.find(t => t.id === tripId) || get().activeTrip;
        const isFriendSplit = ledgerKind(tripObj) === 'friend_split';
        const defaultChatType: 'group' | 'individual' = isFriendSplit ? 'individual' : 'group';

        set(state => {
          // Prune messages deleted on server or referencing deleted expenses,
          // and strictly discard any messages that belong to a different trip!
          const filteredCurrent = state.messages.filter(m => {
            if (m.trip_id !== tripId) {
              return false;
            }
            if (isValidUUID(m.id) && !serverMsgIds.has(m.id)) {
              return false;
            }
            const expId = m.expense_id || m.expense_data?.id;
            if (expId && (deletedExpenseIdsSet.has(expId) || !currentValidExpenseIds.has(expId))) {
              return false;
            }
            return true;
          });

          const existingIds = new Set(filteredCurrent.map(m => m.id));
          let hasChanges = filteredCurrent.length !== state.messages.length;
          const newItems: TripMessage[] = [];

          for (const tm of data) {
            if (!existingIds.has(tm.id)) {
              const parsed = parseMessagePayload(tm.message || '');
              if (parsed.expId && (deletedExpenseIdsSet.has(parsed.expId) || !currentValidExpenseIds.has(parsed.expId))) {
                continue;
              }
              hasChanges = true;
              existingIds.add(tm.id);
              newItems.push({
                id: tm.id,
                trip_id: tm.trip_id,
                sender_id: tm.sender_id,
                sender_name: tm.sender_name || 'Member',
                message: parsed.displayText,
                content: tm.message || '',
                type: parsed.msgType,
                chat_type: parsed.chatType || (tm.message?.includes('"chat_type":"user"') || tm.message?.includes('"chat_type":"individual"') ? 'individual' : defaultChatType),
                media_url: parsed.mediaUrl || (tm as any).media_url || (tm as any).attachment_url || (tm as any).screenshot_url,
                media_name: parsed.mediaName || (tm as any).media_name,
                media_size: parsed.mediaSize || (tm as any).media_size,
                expense_id: parsed.expId,
                expense_data: parsed.expData,
                payload: parsed.rawPayload,
                created_at: tm.created_at,
              });
            }
          }

          if (!hasChanges) return state;

          const merged = [...filteredCurrent, ...newItems].sort(
            (a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
          );

          AppStorage.getItem(`@splityourtrip_local_details_${tripId}`).then(raw => {
            const details = raw ? JSON.parse(raw) : {};
            details.messages = merged;
            AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
          }).catch(() => {});

          return { messages: merged };
        });
      } catch {}
      finally {
        delete syncTripMessagesInFlight[tripId];
      }
    })();

    syncTripMessagesInFlight[tripId] = syncPromise;
    return syncPromise;
  },

  subscribeTripRealtime: (tripId: string) => {
    if (!isSupabaseConfigured || !isValidUUID(tripId)) return () => {};

    const cleanTripId = tripId.toLowerCase();

    // 1500ms debounce map to avoid rapid successive multi-table queries
    let tripReloadTimer: NodeJS.Timeout | null = null;
    const debouncedReload = (delayMs = 1500) => {
      if (tripReloadTimer) clearTimeout(tripReloadTimer);
      tripReloadTimer = setTimeout(() => {
        tripReloadTimer = null;
        Promise.resolve(get().loadTripDetails(tripId)).catch(() => {});
      }, delayMs);
    };

    const handleNewMessage = (newMsg: any) => {
      if (!newMsg || !newMsg.id) return;
      if (newMsg.trip_id && newMsg.trip_id.toLowerCase() !== cleanTripId) return;

      set(state => {
        if (state.activeTrip?.id && state.activeTrip.id.toLowerCase() !== cleanTripId) return state;
        if (state.messages.some(m => m.id === newMsg.id)) return state;
        const sender = state.members.find(
          m => m.profile_id === newMsg.sender_id || m.id === newMsg.sender_id || m.user_id === newMsg.sender_id
        );
        const rawContent = newMsg.message || newMsg.content || '';
        const parsed = parseMessagePayload(rawContent);

        const tripObj = state.trips.find(t => t.id === cleanTripId) || state.activeTrip;
        const isFriendSplit = ledgerKind(tripObj) === 'friend_split';

        const rawChatType = parsed.chatType || newMsg.metadata?.chat_type;
        const resolvedChatType: 'group' | 'individual' =
          rawChatType === 'individual' || rawChatType === 'user' || rawContent.includes('"chat_type":"user"') || rawContent.includes('"chat_type":"individual"')
            ? 'individual'
            : (isFriendSplit ? 'individual' : 'group');
        const msgObj: TripMessage = {
          id: newMsg.id,
          trip_id: newMsg.trip_id || tripId,
          sender_id: newMsg.sender_id,
          sender_name: newMsg.sender_name || sender?.display_name || 'Member',
          message: parsed.displayText,
          content: rawContent,
          type: parsed.msgType,
          chat_type: resolvedChatType,
          media_url: parsed.mediaUrl || newMsg.media_url,
          media_name: parsed.mediaName || newMsg.media_name,
          media_size: parsed.mediaSize || newMsg.media_size,
          expense_id: parsed.expId,
          expense_data: parsed.expData,
          payload: parsed.rawPayload,
          is_sent: newMsg.is_sent !== undefined ? !!newMsg.is_sent : (parsed.is_sent !== undefined ? parsed.is_sent : true),
          is_seen: newMsg.is_seen !== undefined ? !!newMsg.is_seen : (parsed.is_seen !== undefined ? parsed.is_seen : false),
          is_edited: newMsg.is_edited !== undefined ? !!newMsg.is_edited : (parsed.is_edited !== undefined ? parsed.is_edited : false),
          seen_at: newMsg.seen_at || parsed.seen_at,
          created_at: newMsg.created_at || new Date().toISOString(),
        };
        const currentThisTrip = state.messages.filter(m => m.trip_id === tripId);
        const updated = [...currentThisTrip, msgObj];
        AppStorage.getItem(`@splityourtrip_local_details_${tripId}`).then(raw => {
          const details = raw ? JSON.parse(raw) : {};
          details.messages = updated;
          AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
        }).catch(() => {});
        return { messages: updated };
      });
    };

    const handleUpdateMessage = (updatedMsg: any) => {
      if (!updatedMsg || !updatedMsg.id) return;
      const rawContent = updatedMsg.message || updatedMsg.content || '';
      const parsed = parseMessagePayload(rawContent);

      set(state => {
        const nextMsgs = state.messages.map(m => {
          if (m.id === updatedMsg.id) {
            return {
              ...m,
              message: parsed.displayText || m.message,
              content: rawContent,
              type: parsed.msgType || m.type,
              payload: parsed.rawPayload || m.payload,
              media_url: parsed.mediaUrl || m.media_url,
              is_sent: updatedMsg.is_sent !== undefined ? !!updatedMsg.is_sent : (parsed.is_sent !== undefined ? parsed.is_sent : m.is_sent),
              is_seen: updatedMsg.is_seen !== undefined ? !!updatedMsg.is_seen : (parsed.is_seen !== undefined ? parsed.is_seen : m.is_seen),
              is_edited: updatedMsg.is_edited !== undefined ? !!updatedMsg.is_edited : (parsed.is_edited !== undefined ? parsed.is_edited : m.is_edited),
              seen_at: updatedMsg.seen_at || parsed.seen_at || m.seen_at,
            };
          }
          return m;
        });

        AppStorage.getItem(`@splityourtrip_local_details_${tripId}`).then(raw => {
          const details = raw ? JSON.parse(raw) : {};
          details.messages = nextMsgs;
          AppStorage.setItem(`@splityourtrip_local_details_${tripId}`, JSON.stringify(details));
        }).catch(() => {});

        return { messages: nextMsgs };
      });
    };

    let hasSubscribedOnce = false;
    const channel = supabase
      .channel(`realtime:trip:${cleanTripId}`)
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'trips', filter: `id=eq.${cleanTripId}` },
        () => {
          handleRemoteTripDeleted(tripId);
        }
      )
      .on('broadcast', { event: 'trip_deleted' }, (payload: any) => {
        const delId = payload?.payload?.tripId || payload?.tripId;
        if (delId === cleanTripId || delId === tripId) {
          handleRemoteTripDeleted(tripId);
        }
      })
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'expenses', filter: `trip_id=eq.${cleanTripId}` },
        () => {
          debouncedReload(1500);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'expense_splits' },
        (payload: any) => {
          // Check if this split change belongs to an expense in the currently loaded trip
          const expId = payload?.new?.expense_id || payload?.old?.expense_id;
          const currentExpenses = get().expenses;
          const isRelatedToThisTrip = !expId || currentExpenses.some(e => e.id === expId);
          if (isRelatedToThisTrip) {
            debouncedReload(1500);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trip_members', filter: `trip_id=eq.${cleanTripId}` },
        () => {
          debouncedReload(1500);
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'trip_messages', filter: `trip_id=eq.${cleanTripId}` },
        payload => {
          handleNewMessage(payload.new);
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'trip_messages', filter: `trip_id=eq.${cleanTripId}` },
        payload => {
          handleUpdateMessage(payload.new);
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `trip_id=eq.${cleanTripId}` },
        payload => {
          handleNewMessage(payload.new);
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'trip_messages', filter: `trip_id=eq.${cleanTripId}` },
        payload => {
          const oldMsg = payload.old as any;
          if (oldMsg?.id) {
            set(state => {
              const updated = state.messages.filter(m => m.id !== oldMsg.id);
              return { messages: updated };
            });
          }
        }
      )
      .subscribe(status => {
        if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnce) {
            void get().syncTripMessages(tripId, true);
          }
          hasSubscribedOnce = true;
        }
      });

    return () => {
      if (tripReloadTimer) {
        clearTimeout(tripReloadTimer);
        tripReloadTimer = null;
      }
      supabase.removeChannel(channel);
    };
  },

  getOrCreatePersonalTrip: async (): Promise<Trip | null> => {
    const authUser = useAuthStore.getState().user;
    const profile = useAuthStore.getState().profile;
    const effectiveUserId = authUser?.id || profile?.id || 'local_user';
    const effectiveUserName = profile?.name || (authUser as any)?.user_metadata?.full_name || 'You';
    const allUserIds = Array.from(new Set([authUser?.id, profile?.id, effectiveUserId].filter(id => id && isValidUUID(id)))) as string[];

    // 1. Look for existing personal trip candidates in store
    const candidates = get().trips.filter(
      t =>
        !deletedTripIdsSet.has(t.id) &&
        ledgerKind(t) === 'personal'
    );

    if (candidates.length > 0) {
      // Find candidate with the most expenses / data
      let bestCandidate: Trip = candidates[0];
      let maxExpenseCount = -1;

      for (const cand of candidates) {
        let count = get().expenses.filter(e => e.trip_id === cand.id).length;
        if (count === 0) {
          try {
            const raw = await AppStorage.getItem(`@splityourtrip_local_details_${cand.id}`);
            if (raw) {
              const parsed = JSON.parse(raw);
              count = (parsed.expenses || []).length;
            }
          } catch {}
        }
        if (count > maxExpenseCount) {
          maxExpenseCount = count;
          bestCandidate = cand;
        }
      }

      if (maxExpenseCount > 0 || candidates.length === 1) {
        // Clean up any empty duplicate personal trips
        for (const cand of candidates) {
          if (cand.id !== bestCandidate.id) {
            deletedTripIdsSet.add(cand.id);
            if (isSupabaseConfigured && isValidUUID(cand.id)) {
              try { await supabase.from('trips').delete().eq('id', cand.id); } catch {}
            }
          }
        }
        for (const uid of [effectiveUserId, authUser?.id, profile?.id, 'local_user'].filter(Boolean)) {
          await AppStorage.setItem(`@splityourtrip_personal_trip_${uid}`, bestCandidate.id).catch(() => {});
        }
        return bestCandidate;
      }
    }

    // 2. Check cached personal trip id in AppStorage
    try {
      for (const uid of [effectiveUserId, authUser?.id, profile?.id, 'local_user'].filter(Boolean)) {
        const cachedId = await AppStorage.getItem(`@splityourtrip_personal_trip_${uid}`);
        if (cachedId && !deletedTripIdsSet.has(cachedId)) {
          const found = get().trips.find(t => t.id === cachedId);
          if (found) return found;
        }
      }
    } catch {}

    // 3. Query Supabase for any existing personal trip before creating a duplicate
    if (allUserIds.length > 0 && isSupabaseConfigured) {
      try {
        const sb = supabase;
        const { data: dbTrips } = await withTimeout(
          sb
            .from('trips')
            .select('*')
            .in('created_by', allUserIds)
            .or('trip_type.eq.personal,name.ilike.%personal%')
            .order('created_at', { ascending: true }),
          4000
        ).catch(() => ({ data: null }));

        if (dbTrips && dbTrips.length > 0) {
          const validTrips = dbTrips.filter(t => ledgerKind(t) === 'personal' && !deletedTripIdsSet.has(t.id));
          if (validTrips.length > 0) {
            // Check which dbTrip actually has expenses in Supabase
            const tripIds = validTrips.map(t => t.id);
            const { data: exps } = await sb
              .from('expenses')
              .select('trip_id')
              .in('trip_id', tripIds);

            const expsCountByTrip: Record<string, number> = {};
            (exps || []).forEach((e: any) => {
              expsCountByTrip[e.trip_id] = (expsCountByTrip[e.trip_id] || 0) + 1;
            });

            let chosenDbTrip = validTrips[0] as Trip;
            let maxExps = 0;
            for (const t of validTrips) {
              const count = expsCountByTrip[t.id] || 0;
              if (count > maxExps) {
                maxExps = count;
                chosenDbTrip = t as Trip;
              }
            }

            // Tombstone any empty duplicate personal trips
            for (const t of validTrips) {
              if (t.id !== chosenDbTrip.id && (expsCountByTrip[t.id] || 0) === 0) {
                deletedTripIdsSet.add(t.id);
                try { await sb.from('trips').delete().eq('id', t.id); } catch {}
              }
            }

            for (const uid of [effectiveUserId, authUser?.id, profile?.id, 'local_user'].filter(Boolean)) {
              await AppStorage.setItem(`@splityourtrip_personal_trip_${uid}`, chosenDbTrip.id).catch(() => {});
            }

            const cleanedTrips = get().trips.filter(t => t.id === chosenDbTrip.id || !validTrips.some(vt => vt.id === t.id && vt.id !== chosenDbTrip.id));
            if (!cleanedTrips.some(t => t.id === chosenDbTrip.id)) {
              set({ trips: [chosenDbTrip, ...cleanedTrips] });
            } else {
              set({ trips: cleanedTrips });
            }

            return chosenDbTrip;
          }
        }
      } catch (err) {
        console.warn('Notice querying existing personal trip from db:', err);
      }
    }

    // 4. Create personal trip only if none exists anywhere
    try {
      const personalTrip = await get().createTrip(
        'Personal (You)',
        effectiveUserId,
        effectiveUserName,
        'personal',
        undefined,
        null,
        'Personal self-expenses and private spending'
      );

      if (personalTrip) {
        for (const uid of [effectiveUserId, authUser?.id, profile?.id, 'local_user'].filter(Boolean)) {
          await AppStorage.setItem(`@splityourtrip_personal_trip_${uid}`, personalTrip.id).catch(() => {});
        }
        return personalTrip;
      }
    } catch (e) {
      console.warn('Error creating personal trip:', e);
    }
    return null;
  },

  fetchPersonalExpensesTotal: async (userId?: string): Promise<{ totalPaise: number; count: number }> => {
    const authUser = useAuthStore.getState().user;
    const profile = useAuthStore.getState().profile;
    const effectiveUserId = userId || authUser?.id || profile?.id || 'local_user';
    const allUserIds = Array.from(new Set([userId, authUser?.id, profile?.id, effectiveUserId, 'local_user'].filter(Boolean))) as string[];

    // 1. Immediately hydrate from local cache to prevent flickering
    let initialTotal = get().personalExpensesTotalPaise || 0;
    let initialCount = get().personalExpensesCount || 0;
    try {
      for (const uid of allUserIds) {
        const cached = await AppStorage.getItem(`@splityourtrip_personal_total_${uid}`);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed && typeof parsed.totalPaise === 'number' && (parsed.totalPaise > 0 || initialTotal === 0)) {
            initialTotal = parsed.totalPaise;
            initialCount = parsed.count || 0;
            set({ personalExpensesTotalPaise: initialTotal, personalExpensesCount: initialCount });
            if (initialTotal > 0) break;
          }
        }
      }
    } catch {}

    // 2. Identify personal trip via prioritized getOrCreatePersonalTrip
    const personalTrip = await get().getOrCreatePersonalTrip();
    if (!personalTrip) {
      return { totalPaise: initialTotal, count: initialCount };
    }

    const personalTripId = personalTrip.id;
    let expensesList: any[] = [];

    // 3. Read cached trip details from AppStorage
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${personalTripId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.expenses) && parsed.expenses.length > 0) {
          expensesList = parsed.expenses.filter((e: any) => !deletedExpenseIdsSet.has(e.id));
        }
      }
    } catch {}

    // 4. Merge in-memory expenses if personal trip is currently active in store
    if (get().activeTrip?.id === personalTripId && get().expenses.length > 0) {
      const map = new Map<string, any>();
      expensesList.forEach(e => { if (e?.id && !deletedExpenseIdsSet.has(e.id)) map.set(e.id, e); });
      get().expenses.forEach(e => { if (e?.id && !deletedExpenseIdsSet.has(e.id)) map.set(e.id, e); });
      expensesList = Array.from(map.values());
    }

    if (expensesList.length > 0) {
      const sum = expensesList.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
      set({ personalExpensesTotalPaise: sum, personalExpensesCount: expensesList.length });
    }

    // 5. Query Supabase for latest up-to-date expenses
    if (isSupabaseConfigured && isValidUUID(personalTripId)) {
      try {
        const sb = supabase;
        const { data } = await withTimeout(
          sb
            .from('expenses')
            .select('id, amount, description, category, date, created_at')
            .eq('trip_id', personalTripId)
            .order('date', { ascending: false }),
          6000
        ).catch(() => ({ data: null }));

        if (data && Array.isArray(data)) {
          expensesList = data.filter((e: any) => !deletedExpenseIdsSet.has(e.id));
          const total = expensesList.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
          const count = expensesList.length;
          set({ personalExpensesTotalPaise: total, personalExpensesCount: count });

          // Update local storage caches asynchronously for all user IDs
          for (const uid of allUserIds) {
            AppStorage.setItem(
              `@splityourtrip_personal_total_${uid}`,
              JSON.stringify({ totalPaise: total, count })
            ).catch(() => {});
          }

          // A totals projection lacks shares and retry metadata. Only the detail
          // loader and prefetch may replace the full cached ledger.
          return { totalPaise: total, count };
        }
      } catch {}
    }

    const finalTotal = expensesList.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
    const finalCount = expensesList.length;
    set({ personalExpensesTotalPaise: finalTotal, personalExpensesCount: finalCount });
    for (const uid of allUserIds) {
      AppStorage.setItem(
        `@splityourtrip_personal_total_${uid}`,
        JSON.stringify({ totalPaise: finalTotal, count: finalCount })
      ).catch(() => {});
    }
    return { totalPaise: finalTotal, count: finalCount };
  },

  checkBudgetExceeded: (tripId: string, memberCount?: number) => {
    const trip = get().trips.find(t => t.id === tripId) || (get().activeTrip?.id === tripId ? get().activeTrip : null);
    if (!trip || !trip.budget_per_person_paise || trip.budget_per_person_paise <= 0) {
      return null;
    }
    const tripMembers = get().members.filter(m => !m.trip_id || m.trip_id === tripId);
    const count = Math.max(1, memberCount || tripMembers.length);
    const tripExpenses = get().expenses.filter(e => !e.trip_id || e.trip_id === tripId);
    const spentPaise = spendingTotal(tripExpenses);
    const totalBudgetPaise = trip.budget_per_person_paise * count;
    const perPersonSpentPaise = Math.round(spentPaise / count);
    const exceeded = spentPaise > totalBudgetPaise;
    const remainingPaise = totalBudgetPaise - spentPaise;
    const percentage = totalBudgetPaise > 0 ? Math.round((spentPaise / totalBudgetPaise) * 100) : 0;

    return {
      exceeded,
      budgetPaise: trip.budget_per_person_paise,
      budgetPerPersonPaise: trip.budget_per_person_paise,
      totalBudgetPaise,
      spentPaise,
      perPersonSpentPaise,
      remainingPaise,
      percentage,
    };
  },

  getPersonalExpensesTotalPaise: (): number => {
    const activeTrip = get().activeTrip;
    if (
      activeTrip &&
      ledgerKind(activeTrip) === 'personal'
    ) {
      const activeTotal = get().expenses.reduce((sum, e) => sum + (e.amount || 0), 0);
      if (activeTotal > 0 || get().expenses.length > 0) {
        return activeTotal;
      }
    }
    return get().personalExpensesTotalPaise || 0;
  },
}));

// Connect Outbox delivered callback to auto-update in-memory messages & local storage
chatOutbox.onMessageSent((msgId, tripId, remoteUrl, duration) => {
  useTripStore.getState().handleOutboxMessageDelivered(msgId, tripId, remoteUrl, duration);
});
