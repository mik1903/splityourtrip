import { AppStorage } from '../lib/storage';
import {
  useTripStore,
  normalizeExpensesForTrip,
  findMyMember,
  normalizePhone,
  computeBalances,
} from '../features/trips/useTripStore';
import { ledgerKind } from './tripIdentity';
import { Expense, Trip, TripMember } from '../types/database';

export interface AnalyzedExpenseItem {
  id: string;
  trip_id: string;
  trip_name: string;
  amount: number;
  description: string;
  category: string;
  payment_mode: string;
  dateStr: string;
  dateObj: Date;
  paid_by: string;
  payerName: string;
  isMyExpense: boolean;
  currency: string;
  // null means membership is unresolved. Zero is a known share.
  mySharePaise: number | null;
  allocationIssue?: Expense['allocationIssue'];
  syncState?: Expense['syncState'];
  splits?: any[];
  involvedMemberKeys?: string[];
  involvedMemberNames?: string[];
}

export const CATEGORY_ICONS: Record<string, { icon: any; color: string; bg: string }> = {
  Food: { icon: 'fast-food', color: '#F59E0B', bg: '#FEF3C7' },
  Stay: { icon: 'bed', color: '#6366F1', bg: '#EEF2FF' },
  Fuel: { icon: 'car', color: '#EF4444', bg: '#FEE2E2' },
  Tickets: { icon: 'ticket', color: '#8B5CF6', bg: '#F3E8FF' },
  Groceries: { icon: 'cart', color: '#10B981', bg: '#ECFDF5' },
  General: { icon: 'pricetag', color: '#3B82F6', bg: '#EFF6FF' },
  Shopping: { icon: 'bag-handle', color: '#EC4899', bg: '#FCE7F3' },
  Entertainment: { icon: 'film', color: '#F97316', bg: '#FFEDD5' },
};

export const SORT_OPTIONS = [
  { id: 'date_desc', label: 'Newest First', icon: 'calendar-outline' },
  { id: 'date_asc', label: 'Oldest First', icon: 'hourglass-outline' },
  { id: 'amount_desc', label: 'Amount: High to Low', icon: 'arrow-down-outline' },
  { id: 'amount_asc', label: 'Amount: Low to High', icon: 'arrow-up-outline' },
  { id: 'name_asc', label: 'Title: A to Z', icon: 'text-outline' },
] as const;

export type SortOptionId = (typeof SORT_OPTIONS)[number]['id'];

export type ExpenseSnapshot = Record<string, { members: TripMember[]; expenses: Expense[] }>;

export async function readExpenseSnapshot(trips: Pick<Trip, 'id'>[]) {
  const data: ExpenseSnapshot = {};
  let complete = true;
  await Promise.all([...new Set(trips.map(t => t.id))].map(async id => {
    let saved: { members?: TripMember[]; expenses?: Expense[] } = {};
    try {
      const raw = await AppStorage.getItem(`@splityourtrip_local_details_${id}`);
      if (raw) saved = JSON.parse(raw) || {};
    } catch {}
    // A saved empty list is authoritative after the last bill was deleted.
    // The active trip store may still hold a previous view of that bill.
    if (!Array.isArray(saved.members) || !Array.isArray(saved.expenses)) complete = false;
    const members = Array.isArray(saved.members) ? saved.members :
      useTripStore.getState().members.filter(m => m.trip_id === id);
    const expenses = Array.isArray(saved.expenses) ? saved.expenses :
      useTripStore.getState().expenses.filter(e => e.trip_id === id);
    data[id] = { members, expenses: normalizeExpensesForTrip(expenses, members) };
  }));
  return { data, complete };
}

export function analyzeSnapshot(trips: Trip[], data: ExpenseSnapshot, userId?: string,
  phone?: string, currency = 'INR') {
  const unique = new Map(trips.map(t => [t.id, t]));
  return [...unique.values()].flatMap(t => data[t.id] ?
    analyzeTripExpenses(t, data[t.id].members, data[t.id].expenses, userId, phone, currency) : []);
}

export async function fetchAllTripsExpenses(
  userId?: string,
  currentUserPhone?: string,
  userCurrency = 'INR'
): Promise<AnalyzedExpenseItem[]> {
  const trips = useTripStore.getState().trips;
  const { data } = await readExpenseSnapshot(trips);
  return analyzeSnapshot(trips, data, userId, currentUserPhone, userCurrency);
}

// The store also supports an anonymous offline guest. Reporting must wait for
// the viewer's identity instead of attributing the guest admin's transactions.
export function resolveExpenseViewer(members: TripMember[], userId?: string, phone?: string) {
  if (!userId && !normalizePhone(phone)) return undefined;
  return findMyMember(members, userId, phone);
}

export function analyzeTripExpenses(
  t: Pick<Trip, 'id' | 'name' | 'currency'>,
  tMembers: TripMember[],
  normalizedExps: Expense[],
  userId?: string,
  currentUserPhone?: string,
  userCurrency = 'INR'
): AnalyzedExpenseItem[] {
  const items: AnalyzedExpenseItem[] = [];
  const myMember = resolveExpenseViewer(tMembers, userId, currentUserPhone);

  for (const exp of normalizedExps) {
    const rawDate = exp.date || exp.expense_date || exp.created_at || new Date().toISOString();
    const dObj = new Date(rawDate);
    const validDateObj = isNaN(dObj.getTime()) ? new Date() : dObj;

    const pMember = tMembers.find(
      m => m.id === exp.paid_by || (m.profile_id && m.profile_id === exp.paid_by)
    );
    const payer = exp.payerName || pMember?.display_name || 'Member';
    const payerName = !myMember && payer.trim().toLowerCase() === 'you' ? 'Member' : payer;
    const isMyExpense = Boolean(
      !exp.allocationIssue && myMember &&
        (exp.paid_by === myMember.id ||
          (myMember.profile_id && exp.paid_by === myMember.profile_id))
    );

    const mySplit = myMember && exp.splits?.find(s =>
      s.member_id === myMember.id || (myMember.profile_id && s.profile_id === myMember.profile_id)
    );
    const mySharePaise = myMember && !exp.allocationIssue ? Number(mySplit?.amount ?? mySplit?.share_amount ?? 0) : null;

    const involvedMemberKeys = new Set<string>();
    const involvedMemberNames = new Set<string>();

    if (exp.paid_by) involvedMemberKeys.add(exp.paid_by);
    if (pMember?.profile_id) involvedMemberKeys.add(pMember.profile_id);
    if (pMember?.phone_number) involvedMemberKeys.add(normalizePhone(pMember.phone_number));
    if (payerName) involvedMemberNames.add(payerName.toLowerCase());
    if (isMyExpense) {
      involvedMemberKeys.add('__current_user__');
      involvedMemberNames.add('you');
    }

    if (Array.isArray(exp.splits)) {
      for (const s of exp.splits) {
        if (s.member_id) involvedMemberKeys.add(s.member_id);
        if (s.profile_id) involvedMemberKeys.add(s.profile_id);
        const sm = tMembers.find(m => m.id === s.member_id || (m.profile_id && m.profile_id === s.profile_id));
        if (sm?.display_name && sm.display_name.trim().toLowerCase() !== 'you') {
          involvedMemberNames.add(sm.display_name.toLowerCase());
        }
        if (sm?.phone_number) involvedMemberKeys.add(normalizePhone(sm.phone_number));
        if (myMember && (s.member_id === myMember.id || (myMember.profile_id && s.profile_id === myMember.profile_id))) {
          involvedMemberKeys.add('__current_user__');
          involvedMemberNames.add('you');
        }
      }
    }

    items.push({
      id: exp.id || `${t.id}-${Math.random()}`,
      trip_id: t.id,
      trip_name: t.name,
      amount: Number(exp.amount) || 0,
      description: exp.description || 'Expense',
      category: exp.category || 'General',
      payment_mode: exp.payment_mode || 'other',
      dateStr: rawDate,
      dateObj: validDateObj,
      paid_by: exp.paid_by,
      payerName,
      isMyExpense,
      currency: t.currency || userCurrency,
      mySharePaise,
      allocationIssue: exp.allocationIssue,
      syncState: exp.syncState,
      splits: exp.splits || [],
      involvedMemberKeys: Array.from(involvedMemberKeys),
      involvedMemberNames: Array.from(involvedMemberNames),
    });
  }
  return items;
}

export interface DirectoryBalanceSummary {
  byTripNetPaise: Record<string, number>;
  toGetPaise: number;
  toGivePaise: number;
  netPaise: number;
}

/**
 * Combines 1-on-1 friend summary totals with per-group/trip balances from the local snapshot.
 * Keeps integer Paise units and ignores friend_split/personal ledgers in snapshot summation to prevent double-counting.
 */
export function computeDirectorySummary(
  trips: Pick<Trip, 'id' | 'name' | 'trip_type'>[],
  data: ExpenseSnapshot,
  friendsSummary?: { totalOwedToYouPaise?: number; totalYouOwePaise?: number } | null,
  userId?: string,
  phone?: string
): DirectoryBalanceSummary {
  const byTripNetPaise: Record<string, number> = {};
  let toGetPaise = Math.max(0, Math.round(friendsSummary?.totalOwedToYouPaise || 0));
  let toGivePaise = Math.max(0, Math.round(friendsSummary?.totalYouOwePaise || 0));

  const seenIds = new Set<string>();
  for (const t of trips) {
    if (!t?.id || seenIds.has(t.id)) continue;
    seenIds.add(t.id);

    const kind = ledgerKind(t);
    if (kind !== 'group' && kind !== 'trip') continue;

    const entry = data[t.id];
    if (!entry || !entry.members.length || !entry.expenses.length) continue;

    const myMember = resolveExpenseViewer(entry.members, userId, phone);
    if (!myMember) continue;

    const balances = computeBalances(t.id, entry.members, entry.expenses);
    const myRow = balances.find(b => b.member_id === myMember.id);
    const net = Math.round(myRow?.net_balance || 0);
    if (net === 0) continue;

    byTripNetPaise[t.id] = net;
    if (net > 0) {
      toGetPaise += net;
    } else {
      toGivePaise += Math.abs(net);
    }
  }

  return {
    byTripNetPaise,
    toGetPaise,
    toGivePaise,
    netPaise: toGetPaise - toGivePaise,
  };
}
