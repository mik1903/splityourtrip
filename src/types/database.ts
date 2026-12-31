export type TripRole = 'admin' | 'member';
export type MemberStatus = 'invited' | 'accepted' | 'declined';
export type PaymentMode = 'upi' | 'cash' | 'other';
export type SplitType = 'equal' | 'exact' | 'custom' | 'percentage' | 'shares';

export interface Profile {
  id: string;
  full_name: string | null;
  name?: string | null; // UI helper alias
  avatar_url: string | null;
  phone_number?: string | null;
  currency?: string | null;
  country?: string | null;
  upi_id?: string | null;
  push_token?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface TripRouteStop {
  id: string;
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  /** Optional ISO date string (YYYY-MM-DD) */
  date?: string | null;
  /** Optional 24h time string (HH:mm) */
  time?: string | null;
  note?: string | null;
  order: number;
}

export type LocationSuggestionCategory = 'place' | 'stay' | 'food' | 'stop' | 'meetup';

export interface LocationSuggestionData {
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  category?: LocationSuggestionCategory;
  note?: string | null;
  place_type?: string | null;
}

export interface Trip {
  id: string;
  name: string;
  description?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  currency?: string;
  status?: 'active' | 'settled' | 'archived';
  parent_group_id?: string | null;
  trip_type?: 'trip' | 'group' | 'friend_split' | 'personal';
  friend_id?: string;
  image_url?: string | null;
  invite_code?: string;
  created_by: string;
  created_at: string;
  updated_at?: string;
  /** Budget per person in Paise (integer). 0 or undefined = no budget set. */
  budget_per_person_paise?: number | null;
  /** Device only: the server has not confirmed this budget (or its removal) yet. */
  budget_pending?: boolean;
  /** Primary trip destination selected on map */
  destination_location?: string | null;
  destination_latitude?: number | null;
  destination_longitude?: number | null;
  /** Planned trip route stops with date & time */
  route_stops?: TripRouteStop[] | null;
}

export interface TripMember {
  avatar_url?: string | null;
  id: string;
  trip_id: string;
  profile_id?: string;
  user_id?: string | null; // UI helper alias for profile_id
  display_name: string;
  phone_number?: string | null;
  role: TripRole;
  status?: MemberStatus;
  is_guest?: boolean;
  joined_at?: string;
  created_at?: string;
}

export interface Invite {
  id: string;
  trip_id: string;
  code: string;
  invited_by: string;
  expires_at: string | null;
  max_uses: number | null;
  created_at: string;
}

export interface Expense {
  allocationIssue?: 'payer' | 'participants';
  syncState?: 'pending' | 'allocations' | 'confirmed' | 'unverified' | 'missingSplits' | 'edited';
  localEditId?: string;
  unverifiedSplits?: ExpenseSplit[];
  createToken?: string;
  id: string;
  trip_id: string;
  paid_by: string; // profile_id or member_id
  amount: number; // in paise
  description: string; // Primary expense title
  notes?: string | null; // Secondary description / auto-filled "Paid to ..."
  paid_to?: string | null; // Extracted merchant/receiver name
  category: string;
  payment_mode?: PaymentMode;
  upi_txn_id?: string | null;
  screenshot_path?: string | null;
  attachment_url?: string | null;
  attachment_name?: string | null;
  attachment_type?: 'image' | 'pdf' | 'doc' | null;
  location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  split_type?: SplitType;
  currency?: string;
  date?: string;
  expense_date?: string;
  created_by?: string;
  created_at: string;
  payerName?: string;
  splits?: ExpenseSplit[];
  is_paused?: boolean;
  is_disputed?: boolean;
  dispute_reason?: string | null;
  disputed_by?: string | null;
  disputed_by_name?: string | null;
  disputed_at?: string | null;
  disputed_amount_paise?: number | null;
  disputed_date?: string | null;
  status?: 'active' | 'paused' | 'disputed' | 'settled';
  merchant_name?: string | null;
}

export interface ExpenseSplit {
  id: string;
  expense_id: string;
  profile_id?: string;
  member_id?: string; // UI helper alias for profile_id
  amount: number; // in paise
  share_amount?: number; // UI helper alias
  created_at?: string;
}

export interface SettlementPayment {
  id: string;
  trip_id: string;
  from_member: string;
  to_member: string;
  amount: number; // in paise
  method: string;
  note: string | null;
  paid_at: string;
  created_at: string;
}

export interface TripBalanceRow {
  trip_id: string;
  member_id: string;
  display_name: string;
  user_id: string | null;
  role: TripRole;
  status: MemberStatus;
  is_guest: boolean;
  total_paid: number; // in paise
  total_share: number; // in paise
  total_repaid: number; // in paise
  total_received: number; // in paise
  net_balance: number; // in paise (+ means gets back, - means owes)
}

export interface TripMessage {
  id: string;
  trip_id: string;
  sender_id: string;
  sender_name?: string;
  message?: string;
  content?: string;
  type?: 'text' | 'expense' | 'dispute' | 'dispute_resolved' | 'system' | 'image' | 'video' | 'document' | 'audio' | 'payment_settlement' | 'payment_claim' | 'payment_request' | 'location_suggestion';
  chat_type?: 'group' | 'individual' | 'trip' | 'user';
  media_url?: string;
  media_name?: string;
  media_size?: string;
  expense_id?: string;
  payload?: any;
  expense_data?: {
    id: string;
    trip_id?: string;
    trip_name?: string;
    description: string;
    notes?: string | null;
    paid_to?: string | null;
    amount: number;
    currency?: string;
    paid_by_name: string;
    paid_by_id: string;
    split_count: number;
    category?: string;
    impact_paise?: number;
    is_group_expense?: boolean;
    date?: string;
    is_paused?: boolean;
    is_disputed?: boolean;
    status?: string;
    dispute_reason?: string;
    disputed_by?: string;
    disputed_by_id?: string;
    disputed_by_name?: string;
    disputed_at?: string;
    disputed_amount_paise?: number;
    disputed_date?: string;
    resolved_by?: string | null;
    resolved_at?: string | null;
    attachment_url?: string | null;
    screenshot_path?: string | null;
    attachment_name?: string | null;
    attachment_type?: string | null;
    location?: string | null;
  };
  is_sent?: boolean;
  is_seen?: boolean;
  is_edited?: boolean;
  seen_at?: string;
  duration?: number;
  created_at: string;
}


