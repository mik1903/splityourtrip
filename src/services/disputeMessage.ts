import type { TripMessage } from '../types/database';

export type DisputeMessageKind = 'dispute' | 'dispute_resolved';

function parseMessageJson(msg: Partial<TripMessage> & { content?: string; message?: string }): any | null {
  for (const raw of [msg.content, msg.message]) {
    if (typeof raw === 'string' && raw.trim().startsWith('{')) {
      try {
        return JSON.parse(raw);
      } catch {}
    }
  }
  return null;
}

export function getMessageDisputeKind(
  msg: Partial<TripMessage> & { content?: string; message?: string; type?: string }
): DisputeMessageKind | null {
  if (msg.type === 'dispute_resolved') return 'dispute_resolved';
  if (msg.type === 'dispute') return 'dispute';

  const parsed = parseMessageJson(msg);
  if (parsed?.type === 'dispute_resolved') return 'dispute_resolved';
  if (parsed?.type === 'dispute') return 'dispute';

  if (
    (typeof msg.content === 'string' && msg.content.includes('"type":"dispute_resolved"')) ||
    (typeof msg.content === 'string' && msg.content.includes('Dispute Resolved')) ||
    (typeof msg.message === 'string' && msg.message.includes('Dispute Resolved'))
  ) {
    return 'dispute_resolved';
  }

  if (
    (typeof msg.content === 'string' && msg.content.includes('"type":"dispute"')) ||
    (typeof msg.message === 'string' && msg.message.includes('"type":"dispute"'))
  ) {
    return 'dispute';
  }

  return null;
}

export function getMessageExpenseId(
  msg: Partial<TripMessage> & { content?: string; message?: string; payload?: any }
): string | null {
  const direct = msg.expense_id || msg.expense_data?.id || msg.payload?.expense_id || msg.payload?.expense_data?.id;
  if (typeof direct === 'string' && direct.trim()) return direct;

  const parsed = parseMessageJson(msg);
  const fromJson = parsed?.expense_id || parsed?.expense_data?.id;
  return typeof fromJson === 'string' && fromJson.trim() ? fromJson : null;
}

export function getMessageResolverName(
  msg: Partial<TripMessage> & { content?: string; message?: string; payload?: any }
): string | null {
  const expData: any = msg.expense_data || msg.payload?.expense_data || msg.payload;
  const parsed = parseMessageJson(msg);
  const name =
    expData?.resolved_by ||
    parsed?.resolved_by ||
    parsed?.expense_data?.resolved_by ||
    (getMessageDisputeKind(msg) === 'dispute_resolved' ? msg.sender_name : null);
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

/**
 * Finds the index of the latest dispute card message for a given expense in a trip.
 * Never matches original expense cards or standalone dispute_resolved messages.
 */
export function findLatestDisputeMessageIndex(
  messages: TripMessage[],
  tripId: string,
  expenseId: string
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.trip_id && m.trip_id !== tripId) continue;
    if (getMessageDisputeKind(m) !== 'dispute') continue;
    if (getMessageExpenseId(m) === expenseId) {
      return i;
    }
  }
  return -1;
}

function getMessageTime(msg: TripMessage): number {
  const t = Date.parse(msg.created_at || '');
  return Number.isFinite(t) ? t : 0;
}

/**
 * Collapses duplicate dispute / dispute_resolved cards for the same expense into one card:
 * - Keeps only the latest `dispute` message per expenseId.
 * - Drops `dispute_resolved` messages when a `dispute` message exists for that expenseId,
 *   preserving the resolver name so the single dispute card displays who resumed it.
 */
export function dedupeDisputeMessages(messages: TripMessage[]): {
  messages: TripMessage[];
  resolvedByExpenseId: Map<string, string>;
} {
  const latestDisputeByExp = new Map<string, { msg: TripMessage; index: number; time: number }>();
  const resolvedByExpenseId = new Map<string, string>();

  messages.forEach((m, index) => {
    const kind = getMessageDisputeKind(m);
    if (!kind) return;
    const expId = getMessageExpenseId(m);
    if (!expId) return;

    if (kind === 'dispute') {
      const time = getMessageTime(m);
      const prev = latestDisputeByExp.get(expId);
      if (!prev || time > prev.time || (time === prev.time && index >= prev.index)) {
        latestDisputeByExp.set(expId, { msg: m, index, time });
      }
      const resolver = getMessageResolverName(m);
      if (resolver) {
        resolvedByExpenseId.set(expId, resolver);
      }
    } else {
      const resolver = getMessageResolverName(m);
      if (resolver) {
        resolvedByExpenseId.set(expId, resolver);
      }
    }
  });

  const filtered = messages.filter((m, index) => {
    const kind = getMessageDisputeKind(m);
    if (!kind) return true;
    const expId = getMessageExpenseId(m);
    if (!expId) return true;

    const latestDispute = latestDisputeByExp.get(expId);
    if (kind === 'dispute') {
      return !latestDispute || latestDispute.index === index;
    }
    // Hide standalone dispute_resolved card if a dispute card already exists for this expense
    return !latestDispute;
  });

  return { messages: filtered, resolvedByExpenseId };
}
