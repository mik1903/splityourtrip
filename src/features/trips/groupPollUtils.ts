import type { TripMessage } from '../../types/database';

export type ChatPollLocation = {
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
};

export type ChatPoll = {
  id: string;
  question: string;
  created_at: string;
  author: string;
  options: string[];
  multiple: boolean;
  attendance: boolean;
  converted: boolean;
  closed?: boolean;
  location?: ChatPollLocation | null;
  votes: Record<string, number[]>;
};

export interface GroupPollHistoryPayload {
  group: string;
  me: string;
  items: ChatPoll[];
  viewer: string;
}

export function isMissingRpcError(error: any, rpcName: string): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || error.details || '');
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    error.status === 404 ||
    msg.toLowerCase().includes(rpcName.toLowerCase())
  );
}

export function isLedgerTypeRejectionError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '');
  return code === 'P0002' || /no.*found/i.test(msg);
}

export function extractPollLocation(
  raw: any,
  fallback?: ChatPollLocation | null
): ChatPollLocation | null | undefined {
  if (raw?.location && typeof raw.location.name === 'string') {
    const lat = Number(raw.location.latitude);
    const lng = Number(raw.location.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return {
        name: raw.location.name,
        address: typeof raw.location.address === 'string' ? raw.location.address : null,
        latitude: lat,
        longitude: lng,
      };
    }
  }
  if (typeof raw?.location_name === 'string' && raw.location_name.trim()) {
    const lat = Number(raw.location_latitude);
    const lng = Number(raw.location_longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return {
        name: raw.location_name.trim(),
        address: null,
        latitude: lat,
        longitude: lng,
      };
    }
  }
  if (raw && 'location_name' in raw && raw.location_name === null) {
    return null;
  }
  return fallback;
}

/**
 * Normalizes a `group_poll_plan` response (`{ me, polls, choices }`) into `ChatPoll[]`
 * so chat poll cards render even before `group_poll_history` finishes or as a fallback.
 */
export function planToChatPolls(
  data: any,
  existing: ChatPoll[] = [],
  preserveConverted = false
): ChatPoll[] {
  const existingById = new Map(existing.map(p => [p.id, p]));
  const items: ChatPoll[] = [];
  const seenIds = new Set<string>();
  const fallbackTime = new Date().toISOString();

  const attendanceList = Array.isArray(data?.polls) ? data.polls : [];
  for (const raw of attendanceList) {
    if (!raw || typeof raw.id !== 'string' || typeof raw.question !== 'string') continue;
    const prev = existingById.get(raw.id);
    const votes: Record<string, number[]> = {};
    if (raw.votes && typeof raw.votes === 'object') {
      for (const [memberId, going] of Object.entries(raw.votes as Record<string, unknown>)) {
        if (typeof going === 'boolean') {
          votes[memberId] = [going ? 0 : 1];
        } else if (Array.isArray(going)) {
          votes[memberId] = going.filter((v): v is number => typeof v === 'number');
        }
      }
    }
    seenIds.add(raw.id);
    items.push({
      id: raw.id,
      question: raw.question,
      created_at:
        typeof raw.created_at === 'string' && raw.created_at
          ? raw.created_at
          : prev?.created_at || fallbackTime,
      author:
        typeof raw.author === 'string' && raw.author
          ? raw.author
          : prev?.author || '',
      options: ['Yes', 'No'],
      multiple: false,
      attendance: true,
      converted: Boolean(raw.converted ?? prev?.converted),
      closed: Boolean(raw.closed ?? prev?.closed),
      location: extractPollLocation(raw, prev?.location),
      votes,
    });
  }

  const choiceList = Array.isArray(data?.choices) ? data.choices : [];
  for (const raw of choiceList) {
    if (!raw || typeof raw.id !== 'string' || typeof raw.question !== 'string') continue;
    const prev = existingById.get(raw.id);
    const votes: Record<string, number[]> = {};
    if (raw.votes && typeof raw.votes === 'object') {
      for (const [memberId, picks] of Object.entries(raw.votes as Record<string, unknown>)) {
        if (Array.isArray(picks)) {
          const cleanPicks = picks.filter((v): v is number => typeof v === 'number');
          if (cleanPicks.length > 0) votes[memberId] = cleanPicks;
        }
      }
    }
    seenIds.add(raw.id);
    items.push({
      id: raw.id,
      question: raw.question,
      created_at:
        typeof raw.created_at === 'string' && raw.created_at
          ? raw.created_at
          : prev?.created_at || fallbackTime,
      author:
        typeof raw.author === 'string' && raw.author
          ? raw.author
          : prev?.author || '',
      options: Array.isArray(raw.options) ? raw.options.map(String) : prev?.options || [],
      multiple: Boolean(raw.multiple),
      attendance: false,
      converted: false,
      closed: Boolean(raw.closed ?? prev?.closed),
      location: extractPollLocation(raw, prev?.location),
      votes,
    });
  }

  if (preserveConverted) {
    for (const prev of existing) {
      if (prev.attendance && prev.converted && !seenIds.has(prev.id)) {
        items.push(prev);
      }
    }
  }

  return items.sort((a, b) => {
    const diff = (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
}

export function applyOptimisticPollVote(
  items: ChatPoll[],
  me: string,
  action: string,
  params: Record<string, unknown>
): ChatPoll[] {
  if (typeof params.poll !== 'string') return items;
  const pollId = params.poll;

  if (action === 'delete_poll') {
    return items.filter(poll => poll.id !== pollId);
  }

  return items.map(poll => {
    if (poll.id !== pollId) return poll;

    if (action === 'vote' && poll.attendance && me) {
      return {
        ...poll,
        votes: {
          ...poll.votes,
          [me]: [params.answer === true ? 0 : 1],
        },
      };
    }

    if (action === 'pick' && !poll.attendance && me) {
      const selected = Array.isArray(params.selected)
        ? params.selected.filter((v): v is number => typeof v === 'number')
        : [];
      const nextVotes = { ...poll.votes };
      if (selected.length === 0) {
        delete nextVotes[me];
      } else {
        nextVotes[me] = selected;
      }
      return {
        ...poll,
        votes: nextVotes,
      };
    }

    if (action === 'clear_vote' && me) {
      const nextVotes = { ...poll.votes };
      delete nextVotes[me];
      return {
        ...poll,
        votes: nextVotes,
      };
    }

    if (action === 'close_poll') {
      return { ...poll, closed: true };
    }

    if (action === 'reopen_poll') {
      return { ...poll, closed: false };
    }

    if (action === 'edit_poll') {
      const nextQuestion =
        typeof params.title === 'string' && params.title.trim()
          ? params.title.trim()
          : poll.question;
      const resetVotes = params.answer === true;
      if (poll.attendance) {
        return {
          ...poll,
          question: nextQuestion,
          votes: resetVotes ? {} : poll.votes,
        };
      }

      const nextOptions = Array.isArray(params.labels)
        ? params.labels.map(v => String(v).trim()).filter(Boolean)
        : poll.options;
      const nextMultiple =
        typeof params.multi === 'boolean' ? params.multi : poll.multiple;
      const sourceMap = Array.isArray(params.selected)
        ? params.selected.filter((v): v is number => typeof v === 'number')
        : null;

      const nextVotes: Record<string, number[]> = {};
      if (!resetVotes) {
        for (const [memberId, picks] of Object.entries(poll.votes)) {
          let mapped = sourceMap
            ? sourceMap
                .map((oldIdx, newIdx) =>
                  oldIdx >= 0 && picks.includes(oldIdx) ? newIdx : -1
                )
                .filter(idx => idx >= 0)
            : picks.filter(idx => idx >= 0 && idx < nextOptions.length);
          if (!nextMultiple && mapped.length > 1) {
            mapped = mapped.slice(0, 1);
          }
          if (mapped.length > 0) {
            nextVotes[memberId] = mapped;
          }
        }
      }

      return {
        ...poll,
        question: nextQuestion,
        options: nextOptions,
        multiple: nextMultiple,
        votes: nextVotes,
      };
    }

    if (action === 'create' && poll.attendance) {
      return {
        ...poll,
        converted: true,
      };
    }

    return poll;
  });
}

export function formatPollShareText(poll: ChatPoll): string {
  const voters = Object.keys(poll.votes).filter(
    id => Array.isArray(poll.votes[id]) && poll.votes[id].length > 0
  );
  const lines = poll.options.map((opt, idx) => {
    const count = voters.filter(id => poll.votes[id].includes(idx)).length;
    return `• ${opt} (${count})`;
  });
  const status = poll.converted ? 'Trip created' : poll.closed ? 'Closed' : 'Open';
  return `Poll: ${poll.question}\n${lines.join('\n')}\n(${voters.length} ${voters.length === 1 ? 'vote' : 'votes'} · ${status})`;
}

export function pollsToTripMessages(groupId: string, items: ChatPoll[]): TripMessage[] {
  return items.map(
    (poll): TripMessage => ({
      id: 'group-poll:' + poll.id,
      trip_id: groupId,
      created_at: poll.created_at,
      sender_id: poll.author,
    })
  );
}

// A question can be reused or edited. Never use its text as a storage key.
export function postedPollId(rows: {id:string;question:string}[], title:string, before?: {id:string}[]) {
  const known = new Set(before?.map(row => row.id));
  const matches = rows.filter(row => row.question === title && !known.has(row.id));
  return matches.length === 1 ? matches[0].id : undefined;
}
