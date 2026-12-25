import { findMyMember, ledgerKind } from '../../services/tripIdentity';
import type { Trip, TripMember, TripMessage } from '../../types/database';

export type Bucket = 'todo' | 'sent' | 'done';
export type Action = 'list' | 'yes' | 'no' | 'accept' | 'decline' | 'file' | 'restore';
export type RequestKind = RequestItem['kind'];
export type RequestKindFilter = 'all' | RequestKind;

export type RequestItem = {
  id: string;
  source: string;
  name: string;
  peer: string;
  at: string | null;
  state: string;
  bucket: Bucket;
} & (
  | { kind: 'invite'; group: boolean }
  | { kind: 'poll'; question: string; votes: number; members: number }
  | {
      kind: 'settlement' | 'payment' | 'claim';
      amount: number;
      currency: string;
      outgoing: boolean;
    }
);

export type Execute = (action: Action, item?: RequestItem) => Promise<unknown>;

export interface RequestEnrichment {
  note?: string;
  paymentMode?: 'upi' | 'cash' | 'other';
  screenshotUrl?: string;
  tripType?: string;
  tripStatus?: string;
  tripCover?: string | null;
  parentGroupName?: string;
  memberCount?: number;
  expenseCount?: number;
  peerAvatar?: string | null;
  peerPhone?: string | null;
  peerNetBalancePaise?: number;
}

export interface RequestSummary {
  currency: string;
  hasMixedCurrencies: boolean;
  toPayPaise: number;
  toCollectPaise: number;
  toVerifyPaise: number;
  payCount: number;
  collectCount: number;
  verifyCount: number;
  todoCount: number;
  sentCount: number;
  doneCount: number;
  bucketCounts: Record<Bucket, number>;
  kindCountsByBucket: Record<Bucket, Record<RequestKind, number>>;
}

export function readInbox(response: unknown, viewer: string): RequestItem[] {
  const data = response as { viewer?: string; items?: RequestItem[] } | null;
  if (!viewer || data?.viewer !== viewer || !Array.isArray(data.items)) {
    throw Error('Session changed');
  }
  return data.items
    .filter(
      x =>
        x &&
        x.id &&
        x.source &&
        typeof x.name === 'string' &&
        typeof x.peer === 'string' &&
        ['todo', 'sent', 'done'].includes(x.bucket) &&
        (x.kind === 'invite' ||
          (['settlement', 'payment', 'claim'].includes(x.kind) &&
            'amount' in x &&
            Number.isSafeInteger(x.amount) &&
            x.amount > 0))
    )
    .sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
}

export function destination(item: RequestItem, settle = false) {
  const base = `/trip/${item.source}` as const;
  if (item.kind === 'poll') {
    return base;
  }
  if (item.kind === 'invite' && item.group) {
    return `${base}/plan` as const;
  }
  if (settle && item.kind === 'settlement') {
    return `${base}/info?tab=settle` as const;
  }
  return base;
}

const emptyKinds = (): Record<RequestKind, number> => ({
  payment: 0,
  claim: 0,
  settlement: 0,
  invite: 0,
  poll: 0,
});

export function computeRequestSummary(
  items: RequestItem[],
  preferredCurrency = 'INR'
): RequestSummary {
  const monetaryItems = items.filter(
    (x): x is Extract<RequestItem, { amount: number }> => 'amount' in x
  );
  const currencies = new Set(monetaryItems.map(x => (x.currency || preferredCurrency).toUpperCase()));
  const currency =
    currencies.size === 1
      ? Array.from(currencies)[0]
      : (preferredCurrency || 'INR').toUpperCase();
  const hasMixedCurrencies = currencies.size > 1;

  let toPayPaise = 0;
  let toCollectPaise = 0;
  let toVerifyPaise = 0;
  let payCount = 0;
  let collectCount = 0;
  let verifyCount = 0;

  const bucketCounts: Record<Bucket, number> = { todo: 0, sent: 0, done: 0 };
  const kindCountsByBucket: Record<Bucket, Record<RequestKind, number>> = {
    todo: emptyKinds(),
    sent: emptyKinds(),
    done: emptyKinds(),
  };

  for (const item of items) {
    bucketCounts[item.bucket] += 1;
    kindCountsByBucket[item.bucket][item.kind] += 1;

    if (!('amount' in item)) continue;
    const itemCurr = (item.currency || currency).toUpperCase();
    const matchesSummaryCurrency = itemCurr === currency;

    if (
      item.bucket === 'todo' &&
      !item.outgoing &&
      (item.kind === 'payment' || item.kind === 'settlement')
    ) {
      payCount += 1;
      if (matchesSummaryCurrency) toPayPaise += item.amount;
    } else if (
      item.bucket === 'sent' &&
      item.outgoing &&
      (item.kind === 'payment' || item.kind === 'settlement')
    ) {
      collectCount += 1;
      if (matchesSummaryCurrency) toCollectPaise += item.amount;
    } else if (item.bucket === 'todo' && !item.outgoing && item.kind === 'claim') {
      verifyCount += 1;
      if (matchesSummaryCurrency) toVerifyPaise += item.amount;
    }
  }

  return {
    currency,
    hasMixedCurrencies,
    toPayPaise,
    toCollectPaise,
    toVerifyPaise,
    payCount,
    collectCount,
    verifyCount,
    todoCount: bucketCounts.todo,
    sentCount: bucketCounts.sent,
    doneCount: bucketCounts.done,
    bucketCounts,
    kindCountsByBucket,
  };
}

export function filterRequestItems(
  items: RequestItem[],
  bucket: Bucket,
  kindFilter: RequestKindFilter,
  query: string,
  enrichmentMap?: Record<string, RequestEnrichment>
): RequestItem[] {
  const q = query.trim().toLowerCase();
  return items.filter(item => {
    if (item.bucket !== bucket) return false;
    if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
    if (!q) return true;

    const note = enrichmentMap?.[item.id]?.note?.toLowerCase() || '';
    const parentGroup = enrichmentMap?.[item.id]?.parentGroupName?.toLowerCase() || '';
    const question = item.kind === 'poll' ? item.question.toLowerCase() : '';
    return (
      item.peer.toLowerCase().includes(q) ||
      item.name.toLowerCase().includes(q) ||
      item.state.toLowerCase().includes(q) ||
      item.kind.toLowerCase().includes(q) ||
      question.includes(q) ||
      note.includes(q) ||
      parentGroup.includes(q)
    );
  });
}

export function applyOptimisticAction(
  items: RequestItem[],
  action: Action,
  target?: RequestItem
): RequestItem[] {
  if (!target || action === 'list') return items;

  return items.map(item => {
    if (item.id !== target.id) return item;

    if (action === 'yes' || action === 'no') {
      if (item.kind !== 'poll' || item.state === 'closed') return item;
      const wasUnvoted = item.state === 'open';
      return {
        ...item,
        state: action,
        votes: wasUnvoted ? item.votes + 1 : item.votes,
        bucket: item.bucket === 'sent' ? 'sent' : 'done',
      };
    }

    if (action === 'accept' || action === 'decline') {
      if (item.kind !== 'invite' || item.state !== 'invited') return item;
      return {
        ...item,
        state: action === 'accept' ? 'accepted' : 'declined',
        bucket: 'done',
      };
    }

    if (action === 'file') {
      if (item.state !== 'pending') return item;
      return {
        ...item,
        state: 'filed',
        bucket: 'done',
      };
    }

    if (action === 'restore') {
      if (item.state !== 'filed') return item;
      const outgoing = 'outgoing' in item && item.outgoing;
      return {
        ...item,
        state: 'pending',
        bucket: outgoing ? 'sent' : 'todo',
      };
    }

    return item;
  });
}

function parseMessagePayload(msg?: TripMessage): Record<string, any> | null {
  if (!msg) return null;
  if (msg.payload && typeof msg.payload === 'object') return msg.payload as Record<string, any>;
  const raw = msg.message || msg.content;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return null;
}

export function extractEnrichmentForItem(
  item: RequestItem,
  opts: {
    tripsById: Map<string, Trip>;
    membersByTrip: Map<string, TripMember[]>;
    expensesCountByTrip: Map<string, number>;
    messagesById: Map<string, TripMessage>;
    contactsByName: Map<string, { avatarUrl?: string | null; phoneNumber?: string | null; netBalancePaise?: number }>;
    contactsByUserId: Map<string, { avatarUrl?: string | null; phoneNumber?: string | null; netBalancePaise?: number }>;
    userId?: string;
    userPhone?: string | null;
  }
): RequestEnrichment {
  const trip = opts.tripsById.get(item.source);
  const members = opts.membersByTrip.get(item.source) || [];
  const expenseCount = opts.expensesCountByTrip.get(item.source);
  const msg = opts.messagesById.get(item.id);
  const payload = parseMessagePayload(msg);

  const parentGroup =
    trip?.parent_group_id ? opts.tripsById.get(trip.parent_group_id)?.name : undefined;

  const tripKind = trip ? ledgerKind(trip) : item.kind === 'invite' && item.group ? 'group' : undefined;

  const peerLower = item.peer.trim().toLowerCase();
  const myMember = findMyMember(members, opts.userId, opts.userPhone);
  const peerMember =
    members.find(
      m =>
        (!myMember || m.id !== myMember.id) &&
        m.display_name.trim().toLowerCase() === peerLower
    ) ||
    (members.length === 2
      ? members.find(m => !myMember || m.id !== myMember.id)
      : undefined);

  const peerProfileId = peerMember?.profile_id || peerMember?.user_id || undefined;
  const contactMatch =
    (peerProfileId ? opts.contactsByUserId.get(peerProfileId) : undefined) ||
    opts.contactsByName.get(peerLower);

  const rawMode = String(payload?.paymentMode || payload?.payment_mode || '').toLowerCase();
  const paymentMode: RequestEnrichment['paymentMode'] =
    rawMode === 'upi' ? 'upi' : rawMode === 'cash' ? 'cash' : rawMode ? 'other' : undefined;

  const note =
    typeof payload?.note === 'string' && payload.note.trim()
      ? payload.note.trim()
      : undefined;

  const screenshotUrl =
    payload?.mediaUrl ||
    payload?.screenshotUrl ||
    payload?.screenshot_url ||
    msg?.media_url ||
    undefined;

  const peerPhone =
    peerMember?.phone_number ||
    contactMatch?.phoneNumber ||
    (typeof payload?.payerPhone === 'string' ? payload.payerPhone : undefined) ||
    undefined;

  return {
    note,
    paymentMode,
    screenshotUrl: typeof screenshotUrl === 'string' && screenshotUrl.trim() ? screenshotUrl : undefined,
    tripType: tripKind,
    tripStatus: trip?.status,
    tripCover: trip?.image_url ?? null,
    parentGroupName: parentGroup,
    memberCount: members.length > 0 ? members.length : undefined,
    expenseCount,
    peerAvatar: peerMember?.avatar_url || contactMatch?.avatarUrl || null,
    peerPhone: peerPhone || null,
    peerNetBalancePaise: contactMatch?.netBalancePaise,
  };
}
