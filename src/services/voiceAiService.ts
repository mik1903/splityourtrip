import { findMyMember } from './tripIdentity';
import { calculateSettlement, validateTripBalances } from './settle';
import { formatCurrencyAmount } from './currency';
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { AppStorage } from '../lib/storage';
import { TripMember, TripBalanceRow } from '../types/database';
import { matchVoiceTrip, parseSpokenAmount, parseVoiceExpense, matchesContactName, normalizePhonetic } from './voiceExpenseParser';

// Supported language codes for speech recognition
export type VoiceLanguage = 'auto' | 'en' | 'hi' | 'gu';

const BALANCE_INTENT = /\b(who\s*owes|balances?|kitne\s*paise|hisaab|how\s*much\s*do\s*i\s*owe|owed|dues)\b/i;

export const GROQ_STORAGE_KEY = '@splityourtrip_groq_api_key';

export async function getSavedGroqApiKey(): Promise<string | null> {
  try {
    const saved = await AppStorage.getItem(GROQ_STORAGE_KEY);
    if (saved && saved.trim().length > 0) return saved.trim();
  } catch {}
  return process.env.EXPO_PUBLIC_GROQ_API_KEY || null;
}

export async function saveGroqApiKey(key: string): Promise<void> {
  try {
    await AppStorage.setItem(GROQ_STORAGE_KEY, key.trim());
  } catch {}
}

export async function hasSpeechApiKey(): Promise<boolean> {
  const groq = (await getSavedGroqApiKey()) || process.env.EXPO_PUBLIC_GROQ_API_KEY;
  const hf = process.env.EXPO_PUBLIC_HF_TOKEN;
  const wit = process.env.EXPO_PUBLIC_WIT_TOKEN;
  return Boolean(groq || hf || wit);
}

// Stopwords and non-person nouns that should never be treated as contact/friend names
export const CONTACT_NAME_STOPWORDS =
  /^(?:the|a|an|this|that|these|those|and|or|but|in|on|at|to|for|of|with|from|by|about|into|through|during|before|after|above|below|up|down|under|again|further|then|once|here|there|when|where|why|how|all|any|both|each|few|more|most|other|some|such|no|nor|not|only|own|same|so|than|too|very|can|will|just|should|now|my|your|his|her|its|our|their|me|us|him|them|i|you|he|she|it|we|they|who|whom|whose|which|what|trip|trips|group|groups|member|members|friend|friends|contact|contacts|everyone|everybody|anyone|anybody|someone|somebody|nobody|people|person|family|boys|girls|guys|dude|dudes|cash|upi|card|online|bill|bills|expense|expenses|split|splits|rupee|rupees|rs|inr|money|amount|pay|paid|payment|food|dinner|lunch|breakfast|tea|coffee|snack|snacks|drinks|drink|burger|pizza|hotel|room|rent|cab|uber|auto|taxi|flight|train|bus|petrol|diesel|fuel|extra|pack|sauce|cheese)$/i;


export interface TranscriptionResponse {
  text: string | null;
  error?: 'NO_API_KEY' | 'EMPTY_AUDIO' | 'NETWORK_ERROR' | 'FAILED' | 'NO_SPEECH';
  message?: string;
  source?: 'groq' | 'huggingface' | 'wit_ai' | 'web_speech';
}

const WHISPER_HALLUCINATIONS = new Set([
  'the',
  'the.',
  'the the',
  'you',
  'you.',
  'bye',
  'bye.',
  'goodbye',
  'goodbye.',
  'subtitles by',
  'subtitles by the amara.org community',
  '[music]',
  '(music)',
  '[applause]',
  '(applause)',
  '[silence]',
  'thanks for watching',
  'thanks for watching.',
  'thanks for watching!',
  'thank you for watching',
  'thank you for watching.',
  'thank you for watching!',
  'please subscribe',
  'please subscribe!',
  'please subscribe.',
  "i'm happy to have you.",
  "i'm happy to have you",
  'im happy to have you.',
  'im happy to have you',
  'english subtitles',
  'thank you.',
  'thank you',
]);

export function isWhisperHallucination(rawText: string): boolean {
  if (!rawText) return true;
  const trimmed = rawText.trim().toLowerCase();
  const stripped = trimmed.replace(/[.,!?;:…'"]/g, '').trim();
  if (stripped.length === 0) return true;
  if (WHISPER_HALLUCINATIONS.has(trimmed)) return true;
  if (WHISPER_HALLUCINATIONS.has(stripped)) return true;
  // Common single-word ambient artifacts when mic opens and closes with no speech
  if (/^(the|you|bye|so|um|uh|ah|oh)\.?$/i.test(trimmed)) return true;
  return false;
}

/**
 * Transcribes recorded audio with detailed status reporting.
 * Uses Groq Whisper Large v3 (1550M parameters) with automatic fallback to Whisper Large v3 Turbo,
 * domain vocabulary conditioning, and dynamic contact/trip member name priming.
 */
export async function transcribeAudioWithDetails(
  audioUri: string,
  language: VoiceLanguage = 'auto',
  customContextNames?: string[]
): Promise<TranscriptionResponse> {
  if (!audioUri) {
    return { text: null, error: 'EMPTY_AUDIO', message: 'No audio recorded.' };
  }

  try {
    const fileInfo = await FileSystem.getInfoAsync(audioUri);
    if (!fileInfo.exists || ('size' in fileInfo && fileInfo.size < 400)) {
      console.log('[voiceAiService] Audio file is empty or too short (< 400 bytes):', fileInfo);
      return { text: null, error: 'EMPTY_AUDIO', message: 'No speech detected in audio file.' };
    }

    // Build context-aware domain prompt for Whisper decoder conditioning
    let basePrompt = 'SplitYourTrip hisaab: ₹, rupees, rupiya, paise, 50-50, split with, add expense, dinner, lunch, petrol, taxi, cab, auto, chai, nashta, groceries, dabeli, hotel, bill, dedh sau, dhai hajar, update, delete, paid by me, maine pay kiya, badha ma split kar, hisaab batao.';
    if (language === 'hi') {
      basePrompt = 'SplitYourTrip hisaab: ₹, rupees, rupaye, paise, 50-50, split karo, add karo, kharcha, dinner, lunch, petrol, taxi, auto, chai, nashta, bill, update karo, delete karo, maine pay kiya, dedh sau, dhai hazaar, hisaab batao.';
    } else if (language === 'gu') {
      basePrompt = 'SplitYourTrip hisaab: ₹, rupiya, paise, 50-50, badha ma split kar, kharcho, lunch, petrol, taxi, auto, chai, nashta, bill, update kar, delete kar, hu aapis, dodh hajar, ketlo hisaab che.';
    } else if (language === 'en') {
      basePrompt = 'SplitYourTrip expense: ₹, rupees, 50-50, split with, add expense, dinner, lunch, petrol, taxi, cab, hotel, bill, update, delete, paid by me, 2.5k.';
    }

    if (customContextNames && customContextNames.length > 0) {
      // Support compound trip names (e.g. "Goa 2026", "Office Lunch"), member names, and clean contact names
      const cleanNames = Array.from(
        new Set(
          customContextNames
            .map(n => n.trim().replace(/[^\w\s\u0900-\u097F\u0A80-\u0AFF]/g, '').trim())
            .filter(n => n && n.length > 1 && !/^(the|you|trip|expense|split)$/i.test(n))
        )
      ).slice(0, 25);
      if (cleanNames.length > 0) {
        basePrompt = `Context Names & Trips: ${cleanNames.join(', ')}. ` + basePrompt;
      }
    }

    // 1. Tier 1: Groq Cloud Whisper API (whisper-large-v3 primary -> whisper-large-v3-turbo fallback)
    const groqApiKey = (await getSavedGroqApiKey()) || process.env.EXPO_PUBLIC_GROQ_API_KEY;
    if (groqApiKey) {
      const groqModels = ['whisper-large-v3', 'whisper-large-v3-turbo'];
      for (const modelName of groqModels) {
        try {
          console.log(`[voiceAiService] Uploading audio to Groq ${modelName} (language: ${language})...`);
          const parameters: Record<string, string> = {
            model: modelName,
            response_format: 'json',
            temperature: '0.0',
            prompt: basePrompt,
          };
          if (language && language !== 'auto') {
            parameters.language = language;
          }

          const groqRes = await FileSystem.uploadAsync(
            'https://api.groq.com/openai/v1/audio/transcriptions',
            audioUri,
            {
              fieldName: 'file',
              httpMethod: 'POST',
              uploadType: FileSystem.FileSystemUploadType.MULTIPART,
              headers: {
                Authorization: `Bearer ${groqApiKey}`,
              },
              parameters,
              mimeType: 'audio/m4a',
            }
          );

          if (groqRes.status === 200 && groqRes.body) {
            const data = JSON.parse(groqRes.body);
            if (data?.text && typeof data.text === 'string' && data.text.trim().length > 0) {
              const candidate = data.text.trim();
              if (isWhisperHallucination(candidate)) {
                console.log('[voiceAiService] Suppressed Whisper silence hallucination');
                return { text: null, error: 'NO_SPEECH', message: 'No speech detected in audio.' };
              }
              console.log(`[voiceAiService] Groq (${modelName}) transcription success`);
              return { text: candidate, source: 'groq' };
            }
          } else {
            console.warn(`[voiceAiService] Groq (${modelName}) API error status:`, groqRes.status);
          }
        } catch (groqErr) {
          console.warn(`[voiceAiService] Groq (${modelName}) upload note:`, groqErr);
        }
      }
    }

    // 2. Tier 2: HuggingFace Serverless Whisper Inference
    const hfToken = process.env.EXPO_PUBLIC_HF_TOKEN;
    if (hfToken) {
      try {
        console.log('[voiceAiService] Trying HuggingFace Whisper fallback...');
        const hfRes = await FileSystem.uploadAsync(
          'https://api-inference.huggingface.co/models/openai/whisper-large-v3-turbo',
          audioUri,
          {
            httpMethod: 'POST',
            uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
            headers: {
              Authorization: `Bearer ${hfToken}`,
              'Content-Type': 'audio/m4a',
            },
          }
        );

        if (hfRes.status === 200 && hfRes.body) {
          const data = JSON.parse(hfRes.body);
          if (data?.text && typeof data.text === 'string' && data.text.trim().length > 0) {
            return { text: data.text.trim(), source: 'huggingface' };
          }
        }
      } catch (hfErr) {
        console.warn('[voiceAiService] HuggingFace note:', hfErr);
      }
    }

    // 3. Tier 3: Wit.ai Speech API
    const witToken = process.env.EXPO_PUBLIC_WIT_TOKEN;
    if (witToken) {
      try {
        console.log('[voiceAiService] Trying Wit.ai fallback...');
        const witRes = await FileSystem.uploadAsync(
          'https://api.wit.ai/speech?v=20240304',
          audioUri,
          {
            httpMethod: 'POST',
            uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
            headers: {
              Authorization: `Bearer ${witToken}`,
              'Content-Type': 'audio/raw;encoding=signed-integer;bits=16;rate=16000;endian=little',
            },
          }
        );

        if (witRes.status === 200 && witRes.body) {
          const lines = witRes.body.split('\n').filter(Boolean);
          for (let i = lines.length - 1; i >= 0; i--) {
            try {
              const parsedChunk = JSON.parse(lines[i]);
              if (parsedChunk?.text) {
                return { text: parsedChunk.text.trim(), source: 'wit_ai' };
              }
            } catch {}
          }
        }
      } catch (witErr) {
        console.warn('[voiceAiService] Wit.ai note:', witErr);
      }
    }

    // If no key was configured
    if (!groqApiKey && !hfToken && !witToken) {
      console.warn('[voiceAiService] No Speech-to-Text API key configured (EXPO_PUBLIC_GROQ_API_KEY).');
      return {
        text: null,
        error: 'NO_API_KEY',
        message: 'No Speech-to-Text API key configured. Please configure a free Groq key or use keyboard dictation.',
      };
    }
  } catch (err: any) {
    console.error('[voiceAiService] Transcription error:', err);
    return { text: null, error: 'FAILED', message: err?.message || 'Transcription failed.' };
  }

  return { text: null, error: 'FAILED', message: 'Could not transcribe speech.' };
}

/**
 * Transcribes recorded audio using high-accuracy AI Speech Recognition
 */
export async function transcribeAudioWithAi(
  audioUri: string,
  language: VoiceLanguage = 'auto',
  customContextNames?: string[]
): Promise<string | null> {
  const res = await transcribeAudioWithDetails(audioUri, language, customContextNames);
  return res.text;
}

export interface AiExpenseParseResult {
  amountRupees: string;
  amountPaise: number;
  category: string;
  description: string;
  matchedTripId: string | null;
  paidByMemberId: string | null;
  paidByMemberName: string | null;
  splitAll: boolean;
  selectedParticipantIds: string[];
  paymentMode: 'upi' | 'cash' | 'other';
}

/**
 * Uses Groq Llama 3.1 8B Instant to intelligently parse complex multilingual speech
 * into exact structured expense objects (amount, category, trip, payer, splits, payment mode).
 */
export async function parseExpenseWithGroqLlama(
  transcript: string,
  trips: Array<{ id: string; name: string; currency?: string }>,
  currentUserId?: string,
  currentUserPhone?: string | null,
  tripMembersMap?: Record<string, TripMember[] | any[]>,
  activeTripId?: string | null
): Promise<AiExpenseParseResult | null> {
  const groqApiKey = (await getSavedGroqApiKey()) || process.env.EXPO_PUBLIC_GROQ_API_KEY;
  if (!groqApiKey || !transcript.trim()) return null;

  try {
    const candidateTrips = trips.map(t => ({ id: t.id, name: t.name }));
    const membersSummary: Record<string, Array<{ id: string; name: string; is_you: boolean }>> = {};

    Object.entries(tripMembersMap || {}).forEach(([tripId, members]) => {
      membersSummary[tripId] = (members || []).map(m => {
        const isYou = Boolean(
          (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) ||
          (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) ||
          m.display_name.toLowerCase().includes('you')
        );
        return { id: m.id, name: m.display_name, is_you: isYou };
      });
    });

    const activeTrip = trips.find(t => t.id === activeTripId) || trips[0] || null;
    const defaultPayer =
      activeTrip && tripMembersMap
        ? (tripMembersMap[activeTrip.id] || []).find(m => {
            if (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) return true;
            if (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) return true;
            return m.display_name.toLowerCase().includes('you');
          }) || (tripMembersMap[activeTrip.id] || [])[0]
        : null;

    const systemPrompt = `Extract structured expense JSON for SplitYourTrip from multilingual voice (EN/HI/GU/Hinglish).
Context:
ActiveTrip: ${activeTrip ? JSON.stringify({ id: activeTrip.id, name: activeTrip.name }) : 'None'}
Speaker(You): ${defaultPayer ? JSON.stringify({ id: defaultPayer.id, name: defaultPayer.display_name }) : 'Unknown'}
Trips: ${JSON.stringify(candidateTrips)}
MembersByTrip: ${JSON.stringify(membersSummary)}

Rules:
- amount: number in Rupees. Convert spoken words accurately (e.g. "dedh sau" -> 150, "dhai hazaar" -> 2500, "2k" -> 2000, "100 each for 4" -> 400, "jamvanu 850" -> 850, "paune teen sau" -> 275). If no amount, return null.
- description: concise Title Case title without conversational fillers (e.g. "Tea", "Petrol", "Beach Shack Dinner", "Auto Fare").
- category: strictly ONE of ["Food", "Stay", "Fuel", "Tickets", "Groceries", "General"].
- trip_id: matched trip ID from Trips (if multiple trips match the location/name, match the trip whose members match the named people/participants), or ActiveTrip ID.
- paid_by_member_id: member ID who paid (speaker -> speaker ID; other named member -> their ID).
- split_all: boolean (true if everyone/default, false if specific subset).
- selected_participant_ids: array of member IDs included in split (all trip members if split_all=true; or specific members if named; or all except excluded).
- payment_mode: strictly ONE of ["upi", "cash", "other"] (cash/rokhda -> cash; card/netbanking -> other; upi/gpay/phonepe/default -> upi).

Output JSON only: {"amount":number,"description":"...","category":"...","trip_id":"...","paid_by_member_id":"...","paid_by_name":"...","split_all":true,"selected_participant_ids":["..."],"payment_mode":"upi"|"cash"|"other"}`;

    const candidateModels = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b'];

    for (const modelName of candidateModels) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);

        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqApiKey}`,
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: transcript },
            ],
            response_format: { type: 'json_object' },
            temperature: 0.0,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (!res.ok) {
          console.warn(`[voiceAiService] Model ${modelName} returned status ${res.status}. Trying fallback...`);
          continue;
        }

        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (!content) continue;

        const parsedJson = JSON.parse(content);
        if (typeof parsedJson.amount === 'number' && parsedJson.amount > 0) {
          const matchedTrip =
            trips.find(t => t.id === parsedJson.trip_id) ||
            trips.find(t => t.id === activeTripId) ||
            trips[0] ||
            null;
          const tripMembers = matchedTrip && tripMembersMap ? tripMembersMap[matchedTrip.id] || [] : [];

          const currentMember =
            tripMembers.find(
              m =>
                (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) ||
                (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) ||
                m.display_name.toLowerCase().includes('you')
            ) ||
            tripMembers[0] ||
            null;

          let paidByMemberId = currentMember ? currentMember.id : null;
          let paidByMemberName = currentMember ? 'You' : null;

          if (parsedJson.paid_by_member_id && tripMembers.some(m => m.id === parsedJson.paid_by_member_id)) {
            const foundPayer = tripMembers.find(m => m.id === parsedJson.paid_by_member_id);
            if (foundPayer) {
              paidByMemberId = foundPayer.id;
              paidByMemberName = (currentMember && foundPayer.id === currentMember.id) ? 'You' : foundPayer.display_name;
            }
          } else if (parsedJson.paid_by_name) {
            const foundPayer = tripMembers.find(m =>
              m.display_name.toLowerCase().includes(parsedJson.paid_by_name.toLowerCase())
            );
            if (foundPayer) {
              paidByMemberId = foundPayer.id;
              paidByMemberName = (currentMember && foundPayer.id === currentMember.id) ? 'You' : foundPayer.display_name;
            }
          }

          let splitAll = Boolean(parsedJson.split_all);
          const selectedParticipantIds: string[] = [];

          if (
            Array.isArray(parsedJson.selected_participant_ids) &&
            parsedJson.selected_participant_ids.length > 0 &&
            !splitAll
          ) {
            parsedJson.selected_participant_ids.forEach((id: string) => {
              if (tripMembers.some(m => m.id === id) && !selectedParticipantIds.includes(id)) {
                selectedParticipantIds.push(id);
              }
            });
          } else if (
            Array.isArray(parsedJson.participant_names) &&
            parsedJson.participant_names.length > 0 &&
            !splitAll
          ) {
            parsedJson.participant_names.forEach((name: string) => {
              const found = tripMembers.find(m =>
                m.display_name.toLowerCase().includes(name.toLowerCase())
              );
              if (found && !selectedParticipantIds.includes(found.id)) {
                selectedParticipantIds.push(found.id);
              }
            });
          }

          if (splitAll || selectedParticipantIds.length === 0) {
            splitAll = true;
            selectedParticipantIds.length = 0;
            tripMembers.forEach(m => selectedParticipantIds.push(m.id));
          } else if (selectedParticipantIds.length === 1 && currentMember && selectedParticipantIds[0] !== currentMember.id) {
            selectedParticipantIds.push(currentMember.id);
            splitAll = false;
          }

          // Resolve payment mode
          let paymentMode: 'upi' | 'cash' | 'other' = 'upi';
          if (parsedJson.payment_mode && ['upi', 'cash', 'other'].includes(parsedJson.payment_mode.toLowerCase())) {
            paymentMode = parsedJson.payment_mode.toLowerCase() as 'upi' | 'cash' | 'other';
          }

          // Clean description formatting
          let description = (parsedJson.description || 'Expense').trim();
          if (description.length > 0) {
            description = description.replace(/\b\w/g, (l: string) => l.toUpperCase());
          }

          // Category validation
          const validCategories = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];
          let category = parsedJson.category || 'General';
          if (!validCategories.includes(category)) {
            if (category === 'Entertainment' || category === 'Shopping' || category === 'Medical') {
              category = 'General';
            } else {
              category = 'Food';
            }
          }

          return {
            amountRupees: parsedJson.amount.toString(),
            amountPaise: Math.round(parsedJson.amount * 100),
            category,
            description,
            matchedTripId: matchedTrip ? matchedTrip.id : null,
            paidByMemberId,
            paidByMemberName,
            splitAll,
            selectedParticipantIds,
            paymentMode,
          };
        }
      } catch (modelErr) {
        console.warn(`[voiceAiService] Model ${modelName} error:`, modelErr);
      }
    }
  } catch (err) {
    console.warn('[voiceAiService] Groq Llama parse note:', err);
  }

  return null;
}

export interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  action?: CopilotAction | null;
  timestamp: string;
}

export type CopilotActionType =
  | 'ADD_EXPENSE'
  | 'CONFIRM_ADD_EXPENSE'
  | 'SETTLE_UP'
  | 'NAVIGATE'
  | 'CREATE_TRIP'
  | 'DELETE_EXPENSE'
  | 'START_CONTACT_SPLIT'
  | 'CHOOSE_CONTACT'
  | 'UPDATE_EXPENSE'
  | 'MOVE_EXPENSE'
  | 'CHECK_BALANCES'
  | 'NONE';

export type CopilotActionStatus =
  | 'needs_clarification'
  | 'pending_confirmation'
  | 'confirmed'
  | 'info_only';

export interface CopilotExpensePayload {
  amountPaise: number;
  amountRupees: string;
  description: string;
  category: string;
  tripId: string;
  tripName?: string;
  paidByMemberId: string;
  paidByMemberName?: string;
  participantMemberIds: string[];
  splitAll?: boolean;
  paymentMode: 'upi' | 'cash' | 'other';
}

export interface CopilotUpdateExpensePayload {
  expenseId: string;
  tripId: string;
  tripName?: string;
  description?: string;
  amountRupees?: string;
  amountPaise?: number;
  category?: string;
  paidByMemberId?: string;
  paidByMemberName?: string;
  participantMemberIds?: string[];
  splitAll?: boolean;
  paymentMode?: 'upi' | 'cash' | 'other';
}

export interface CopilotDeleteExpensePayload {
  tripId: string;
  tripName?: string;
  expenseId: string;
  description: string;
  amountRupees: string;
  amountPaise: number;
}

export interface CopilotContactSplitPayload {
  contactId?: string;
  contactName: string;
  phoneNumber?: string;
  amountRupees?: string;
  amountPaise?: number;
  description?: string;
  category?: string;
}

export interface CopilotContactCandidate {
  id: string;
  name: string;
  phoneNumber?: string;
  hasExistingSplit?: boolean;
  tripId?: string;
}

export interface CopilotContactDisambiguationPayload {
  query: string;
  candidates: CopilotContactCandidate[];
  amountRupees?: string;
  amountPaise?: number;
  description?: string;
  category?: string;
  paymentMode?: 'upi' | 'cash' | 'other';
}

export interface CopilotMoveExpensePayload {
  fromTripId: string;
  expenseId: string;
  targetContactId?: string;
  targetContactName: string;
  targetPhoneNumber?: string;
  targetTripId?: string;
  targetTripName?: string;
  amountRupees?: string;
  amountPaise?: number;
  description?: string;
}

export interface CopilotBalanceItem {
  currency?: string;
  id?: string;
  tripId: string;
  tripName: string;
  memberId: string;
  memberName: string;
  amountPaise: number;
  amountRupees: string;
  type: 'you_owe' | 'owes_you';
  phoneNumber?: string;
}

export interface CopilotAction {
  type: CopilotActionType;
  status: CopilotActionStatus;
  expense?: CopilotExpensePayload;
  updateExpense?: CopilotUpdateExpensePayload;
  deleteExpense?: CopilotDeleteExpensePayload;
  contactSplit?: CopilotContactSplitPayload;
  contactDisambiguation?: CopilotContactDisambiguationPayload;
  moveExpense?: CopilotMoveExpensePayload;
  balances?: CopilotBalanceItem[];
  settle?: {
    tripId: string;
    fromMemberId: string;
    toMemberId: string;
    amountPaise: number;
    amountRupees: string;
    toMemberName?: string;
  };
  navigation?: {
    screen: string;
    params?: any;
  };
  trip?: {
    name: string;
    currency?: string;
  };
}

export interface CopilotRecentExpense {
  id: string;
  tripId: string;
  tripName?: string;
  description: string;
  amountPaise: number;
  amountRupees: string;
  category?: string;
  date?: string;
  paidByName?: string;
}

export interface CopilotContactSummary {
  id: string;
  name: string;
  phoneNumber?: string;
}

export interface CopilotFriendContact {
  id: string;
  name: string;
  phoneNumber?: string;
  netBalancePaise?: number;
  defaultTripId?: string;
}

export interface CopilotTurnResult {
  reply: string;
  action: CopilotAction | null;
}

/**
 * Builds structured balance breakdown items for interactive UI cards.
 */
export function buildStructuredBalanceItems(params: {
  balances?: TripBalanceRow[] | any[];
  trips?: Array<{ id: string; name: string; currency?: string; trip_type?: string }>;
  tripMembersMap?: Record<string, TripMember[] | any[]>;
  currentUserId?: string;
  currentUserPhone?: string | null;
  contacts?: CopilotContactSummary[];
  userCurrency?: string;
  friendContacts?: CopilotFriendContact[];
}): CopilotBalanceItem[] {
  const result: CopilotBalanceItem[] = [];
  const { balances = [], trips = [], currentUserId, currentUserPhone, friendContacts = [] } = params;

  // 1. Process 1-on-1 friend contacts if available
  friendContacts.forEach(f => {
    const net = f.netBalancePaise || 0;
    if (Number.isSafeInteger(net) && net !== 0) {
      const trip = trips.find(t => t.id === f.defaultTripId);
      result.push({
        id: `friend_${f.id}`,
        tripId: f.defaultTripId || '',
        currency: params.userCurrency || trip?.currency,
        tripName: trip ? trip.name.replace(/^split with\s+/i, '') : f.name,
        memberId: f.id,
        memberName: f.name,
        amountPaise: Math.abs(net),
        amountRupees: balanceAmountText(Math.abs(net)),
        type: net > 0 ? 'owes_you' : 'you_owe',
        phoneNumber: f.phoneNumber,
      });
    }
  });

  // Only a settlement involving the viewer establishes a personal group payment.
  if (!currentUserId && !currentUserPhone?.replace(/\D/g, '')) return result;
  const groups = new Map<string, TripBalanceRow[]>();
  for (const row of balances) {
    if (!row?.trip_id) continue;
    if (!groups.has(row.trip_id)) groups.set(row.trip_id, []);
    groups.get(row.trip_id)!.push(row);
  }
  for (const [tripId, rows] of groups) {
    const trip = trips.find(t => t.id === tripId);
    if (!trip || (trip.trip_type && !['group', 'trip'].includes(trip.trip_type))) continue;
    const byId = new Map(rows.map(row => [row.member_id, row]));
    if (byId.size !== rows.length || rows.some(r => !r.member_id || !Number.isSafeInteger(r.net_balance))) continue;
    const nets = Object.fromEntries(rows.map(r => [r.member_id, r.net_balance]));
    if (!validateTripBalances(nets)) continue;

    const members: TripMember[] = params.tripMembersMap?.[tripId] || [];
    const candidates = rows.map(row => {
      const member = members.find(m => m.id === row.member_id);
      return { ...row, ...member, id: row.member_id, user_id: member?.user_id || row.user_id };
    });
    const me = findMyMember(candidates, currentUserId, currentUserPhone);
    if (!me || !nets[me.id]) continue;
    for (const payment of calculateSettlement(nets)) {
      if (payment.from !== me.id && payment.to !== me.id) continue;
      const outgoing = payment.from === me.id;
      const peer = byId.get(outgoing ? payment.to : payment.from)!;
      const amount = payment.amount;
      // Friends can include the very same group transfer. Prefer the trip-specific action.
      const duplicate = result.findIndex(item => item.id?.startsWith('friend_') && !item.tripId &&
        (item.memberId === peer.user_id || item.memberId === peer.member_id) &&
        item.amountPaise === amount && item.type === (outgoing ? 'you_owe' : 'owes_you'));
      if (duplicate >= 0) result.splice(duplicate, 1);
      result.push({
        id: `trip_bal_${tripId}_${peer.member_id}`,
        tripId, tripName: trip.name, currency: trip.currency,
        memberId: peer.member_id, memberName: peer.display_name || 'Member',
        amountPaise: amount,
        amountRupees: balanceAmountText(amount),
        type: outgoing ? 'you_owe' : 'owes_you',
      });
    }
  }

  return result;
}

function balanceAmountText(amount: number): string {
  return Math.floor(amount / 100) + (amount % 100 ? '.' + String(amount % 100).padStart(2, '0') : '');
}

function personalBalanceReply(items: CopilotBalanceItem[]): string {
  if (!items.length) return 'No personal payments found in the available balances.';
  return items.map(item => {
    const amount = formatCurrencyAmount(item.amountPaise, item.currency);
    return item.type === 'you_owe' ? `You owe ${item.memberName} ${amount}.` : `${item.memberName} owes you ${amount}.`;
  }).join(' ');
}

function isPureStopwordQuery(raw: string): boolean {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every(t => CONTACT_NAME_STOPWORDS.test(t));
}

function cleanPersonPhrase(raw: string): string | null {
  const trimmed = raw
    .replace(/\b(?:from\s*(?:my\s*)?contacts?|in\s*(?:my\s*)?contacts?|please|now|today)\b/gi, '')
    .trim();
  if (!trimmed || trimmed.length < 2 || isPureStopwordQuery(trimmed)) return null;
  // Drop leading stopwords (e.g. "a sonu" -> "sonu")
  const tokens = trimmed.split(/\s+/).filter(t => t && !CONTACT_NAME_STOPWORDS.test(t));
  if (tokens.length === 0) return null;
  return tokens.join(' ').trim();
}

export function extractTargetContactQuery(prompt: string): string | null {
  const clean = prompt.trim();
  // 1. Explicit "contact named X", "named X", "called X"
  const namedMatch = clean.match(
    /(?:(?:contact|friend|person)\s+(?:named|called|name)|(?:named|called))\s+([A-Za-z][A-Za-z0-9\s]{1,28}?)(?=\s+(?:and|for|to|with|of|in|on|at|₹|rs\.?|inr|\d)|[.,?!]|$)/i
  );
  if (namedMatch?.[1]) {
    const cleaned = cleanPersonPhrase(namedMatch[1]);
    if (cleaned) return cleaned;
  }

  // 2. Hindi / Gujarati postpositions ("Sonu ke sath", "Sonu sathe")
  const postPosMatch = clean.match(/\b([A-Za-z]{2,20})\s+(?:ke\s+saath|ke\s+sath|sathe)\b/i);
  if (postPosMatch?.[1]) {
    const cleaned = cleanPersonPhrase(postPosMatch[1]);
    if (cleaned) return cleaned;
  }

  // 3. "split with X", "with X" (skip if X is pronoun/stopword like "her", "him", "all")
  const withMatches = clean.matchAll(
    /\b(?:split\s*with|contact\s*split\s*(?:with)?|friend\s*split\s*(?:with)?|split\s*between\s*me\s*and|with)\s+([A-Za-z][A-Za-z0-9\s]{1,28}?)(?=\s+(?:for|of|in|on|at|to|and|instead|not|₹|rs\.?|inr|\d)|[.,?!]|$)/gi
  );
  for (const m of withMatches) {
    if (m[1]) {
      const cleaned = cleanPersonPhrase(m[1]);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

export function findContactCandidates(
  query: string,
  contacts: CopilotContactSummary[],
  trips: Array<{ id: string; name: string; trip_type?: string }>
): CopilotContactCandidate[] {
  const normQuery = query.trim().toLowerCase();
  if (!normQuery || normQuery.length < 2) return [];
  const qTokens = normQuery.split(/\s+/).filter(t => t.length >= 2);

  const deduped = new Map<string, CopilotContactCandidate>();
  const nameToKey = new Map<string, string>();
  const addCandidate = (cand: CopilotContactCandidate) => {
    const phoneDigits = cand.phoneNumber ? cand.phoneNumber.replace(/\D/g, '').slice(-10) : '';
    const normName = cand.name.trim().toLowerCase();
    const existingKey = (phoneDigits && deduped.has(phoneDigits) ? phoneDigits : undefined) || nameToKey.get(normName);

    if (existingKey && deduped.has(existingKey)) {
      const existing = deduped.get(existingKey)!;
      if (!existing.tripId && cand.tripId) {
        existing.tripId = cand.tripId;
        existing.hasExistingSplit = true;
      }
      if (!existing.phoneNumber && cand.phoneNumber) {
        existing.phoneNumber = cand.phoneNumber;
      }
      return;
    }

    const key = phoneDigits || normName;
    deduped.set(key, cand);
    nameToKey.set(normName, key);
  };

  for (const c of contacts) {
    if (c.name && c.name.trim()) {
      addCandidate({
        id: c.id,
        name: c.name.trim(),
        phoneNumber: c.phoneNumber,
      });
    }
  }

  for (const t of trips) {
    const isFriendSplit =
      t.trip_type === 'friend_split' ||
      (typeof t.name === 'string' && t.name.toLowerCase().startsWith('split with '));
    if (isFriendSplit && t.name) {
      const friendName = t.name.replace(/^split with\s+/i, '').trim();
      if (friendName) {
        addCandidate({
          id: t.id,
          name: friendName,
          hasExistingSplit: true,
          tripId: t.id,
        });
      }
    }
  }

  const matches: Array<{ cand: CopilotContactCandidate; score: number }> = [];
  for (const cand of deduped.values()) {
    const normName = cand.name.toLowerCase().trim();
    const words = normName.split(/\s+/).filter(Boolean);

    let score = 0;
    if (normName === normQuery) {
      score = 100;
    } else if (words.some(w => w === normQuery)) {
      score = 80;
    } else if (normQuery.length >= 3 && normName.includes(normQuery)) {
      score = 60;
    } else if (
      qTokens.every(qt => words.some(w => matchesContactName(qt, w))) ||
      matchesContactName(query, cand.name)
    ) {
      score = 45;
    }

    if (score > 0) {
      if (cand.hasExistingSplit) score += 5;
      matches.push({ cand, score });
    }
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.cand.name.localeCompare(b.cand.name);
  });

  return matches.map(m => m.cand);
}

function resolveDisambiguationReply(
  cleanPrompt: string,
  disambig: CopilotContactDisambiguationPayload
): CopilotContactCandidate | null {
  const lower = cleanPrompt.toLowerCase().trim();
  const candidates = disambig.candidates || [];
  if (candidates.length === 0) return null;

  // 1. Ordinal selection ("first", "1", "second one", "2", "last")
  const ordinalWords: Array<[RegExp, number]> = [
    [/\b(?:1|first|1st|one)\b/i, 0],
    [/\b(?:2|second|2nd|two)\b/i, 1],
    [/\b(?:3|third|3rd|three)\b/i, 2],
    [/\b(?:4|fourth|4th|four)\b/i, 3],
    [/\b(?:5|fifth|5th|five)\b/i, 4],
    [/\b(?:6|sixth|6th|six)\b/i, 5],
  ];
  for (const [rx, idx] of ordinalWords) {
    if (rx.test(lower) && candidates[idx]) {
      return candidates[idx];
    }
  }
  if (/\blast\b/i.test(lower)) {
    return candidates[candidates.length - 1];
  }

  // 2. Direct name / partial name / phone match
  const exact = candidates.find(c => c.name.toLowerCase().trim() === lower);
  if (exact) return exact;

  const partial = candidates.filter(
    c =>
      c.name.toLowerCase().includes(lower) ||
      lower.includes(c.name.toLowerCase()) ||
      matchesContactName(lower, c.name) ||
      (c.phoneNumber && lower.replace(/\D/g, '').length >= 4 && c.phoneNumber.includes(lower.replace(/\D/g, '').slice(-4)))
  );
  if (partial.length === 1) return partial[0];
  return null;
}

function buildContactChoiceTurn(params: {
  query: string;
  candidates: CopilotContactCandidate[];
  amountRupees?: string;
  amountPaise?: number;
  description?: string;
  category?: string;
  paymentMode?: 'upi' | 'cash' | 'other';
}): CopilotTurnResult {
  const {
    query,
    candidates,
    amountRupees = '0',
    amountPaise = 0,
    description = 'Expense',
    category = 'General',
    paymentMode = 'upi',
  } = params;
  const shown = candidates.slice(0, 8);
  const namesList = shown.slice(0, 4).map(c => c.name).join(', ');
  const suffix = candidates.length > 4 ? ` and ${candidates.length - 4} more` : '';
  return {
    reply: `I found ${candidates.length} contacts matching "${query}" (${namesList}${suffix}). Which one are you referring to?`,
    action: {
      type: 'CHOOSE_CONTACT',
      status: 'needs_clarification',
      contactDisambiguation: {
        query,
        candidates: shown,
        amountRupees,
        amountPaise,
        description,
        category,
        paymentMode,
      },
    },
  };
}

/**
 * Multi-Turn Conversational Voice AI Copilot for SplitYourTrip
 * Intelligently converses with the user, resolves ambiguities, asks for confirmation,
 * and operates all app features (expenses, delete expenses, contact splits, balances, settlements, navigation).
 */
/** Only matching selected app contacts, without phone or other contact-book fields. */
export function buildRemoteCopilotContacts(
  selectedContacts: Array<Pick<CopilotContactSummary, 'id' | 'name'>>,
  prompt: string
): Array<Pick<CopilotContactSummary, 'id' | 'name'>> {
  const words = prompt.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2 && !CONTACT_NAME_STOPWORDS.test(w));
  return selectedContacts.filter(c => words.some(w => c.name.toLowerCase().includes(w)))
    .slice(0, 45).map(c => ({ id: c.id, name: c.name }));
}

export async function runVoiceCopilot(params: {
  userPrompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  trips: Array<{ id: string; name: string; currency?: string; trip_type?: string }>;
  tripMembersMap?: Record<string, TripMember[] | any[]>;
  balances?: TripBalanceRow[] | any[];
  currentUserId?: string;
  currentUserPhone?: string | null;
  activeTripId?: string | null;
  friendsSummary?: any;
  recentExpenses?: CopilotRecentExpense[];
  contacts?: CopilotContactSummary[];
  /** Only app-selected contacts are eligible for remote context. Device contacts remain local. */
  remoteContacts?: Array<Pick<CopilotContactSummary, 'id' | 'name'>>;
  pendingAction?: CopilotAction | null;
  userCurrency?: string;
  friendContacts?: CopilotFriendContact[];
}): Promise<CopilotTurnResult> {
  const {
    userPrompt,
    history = [],
    trips,
    tripMembersMap = {},
    balances = [],
    currentUserId,
    currentUserPhone,
    activeTripId,
    friendsSummary,
    recentExpenses = [],
    contacts = [],
    remoteContacts = [],
    pendingAction,
    friendContacts = [],
  } = params;

  if (!userPrompt.trim() || isWhisperHallucination(userPrompt.trim())) {
    return {
      reply: "I didn't catch that. Tap the mic or type your request below.",
      action: null,
    };
  }

  if (!currentUserId || currentUserId === 'local_user') {
    return {
      reply: 'Please log in to your account first to add expenses or manage your trips.',
      action: null,
    };
  }

  // Fast-path for direct confirmation/cancellation of pending action
  const cleanPrompt = userPrompt.trim();
  const lowerPromptDirect = cleanPrompt.toLowerCase();
  const isAffirmative = /^(yes|yeah|yep|sure|ok|okay|confirm|add\s*it|do\s*it|go\s*ahead|haan|ha|sahi\s*hai|done|kar\s*do|theek\s*hai|chale|hata\s*do|delete\s*it)\b/i.test(lowerPromptDirect);
  const isNegative = /^(no|nope|nah|cancel|don'?t|stop|nahi|na|rehne\s*do|nakho|mat\s*karo)\b/i.test(lowerPromptDirect);

  if (pendingAction) {
    if (pendingAction.type === 'CHOOSE_CONTACT' && pendingAction.contactDisambiguation && !isNegative) {
      const disambig = pendingAction.contactDisambiguation;
      const chosen = resolveDisambiguationReply(cleanPrompt, disambig);
      if (chosen) {
        const amtRupees = disambig.amountRupees || '0';
        const amtPaise = disambig.amountPaise || 0;
        const desc = disambig.description || 'Expense';
        const cat = disambig.category || 'General';
        return {
          reply:
            amtPaise > 0
              ? `Got it! Adding ₹${amtRupees} for ${desc} to split 50-50 with ${chosen.name}.`
              : `Got it! Starting a 1-on-1 split with ${chosen.name}.`,
          action: {
            type: 'START_CONTACT_SPLIT',
            status: 'confirmed',
            contactSplit: {
              contactId: chosen.id,
              contactName: chosen.name,
              phoneNumber: chosen.phoneNumber,
              amountRupees: amtRupees,
              amountPaise: amtPaise,
              description: desc,
              category: cat,
            },
          },
        };
      }
      if (!isAffirmative) {
        return {
          reply: `Please tap or say which "${disambig.query}" you mean: ${disambig.candidates.slice(0, 4).map(c => c.name).join(', ')}.`,
          action: { ...pendingAction, status: 'needs_clarification' },
        };
      }
    }

    if (isAffirmative) {
      if (pendingAction.type === 'ADD_EXPENSE' || pendingAction.type === 'CONFIRM_ADD_EXPENSE') {
        return {
          reply: `Confirmed! I've added ₹${pendingAction.expense?.amountRupees} for ${pendingAction.expense?.description} to ${pendingAction.expense?.tripName || 'your trip'}.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
      if (pendingAction.type === 'DELETE_EXPENSE') {
        return {
          reply: `Confirmed! I have removed the ₹${pendingAction.deleteExpense?.amountRupees} ${pendingAction.deleteExpense?.description} expense.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
      if (pendingAction.type === 'UPDATE_EXPENSE') {
        return {
          reply: `Confirmed! I have updated the ${pendingAction.updateExpense?.description} expense.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
      if (pendingAction.type === 'MOVE_EXPENSE') {
        return {
          reply: `Confirmed! I have moved the expense to split with ${pendingAction.moveExpense?.targetContactName || 'contact'}.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
      if (pendingAction.type === 'SETTLE_UP') {
        return {
          reply: `Confirmed settlement of ₹${pendingAction.settle?.amountRupees} with ${pendingAction.settle?.toMemberName || 'Member'}.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
    } else if (isNegative) {
      return {
        reply: "Okay, cancelled. What else can I help with?",
        action: null,
      };
    }
  }

  // 0. Fast-path: Update / Change Person Intent for an expense
  const changePersonMatch = cleanPrompt.match(
    /\b(?:change|update|move|switch)\s*(?:the\s*)?(?:person|friend|member|trip|contact|who)?\s*(?:to|with|into)\s+([A-Za-z]+)\b/i
  ) || cleanPrompt.match(
    /\b(?:split\s*with|with)\s+([A-Za-z]+)\s*(?:instead|not\s+[A-Za-z]+)\b/i
  ) || cleanPrompt.match(
    /\b(?:it\s*was\s*(?:with|for))\s+([A-Za-z]+)\b/i
  ) || cleanPrompt.match(
    /\b([A-Za-z]+)\s*(?:ke\s*saath|sathe)\s*(?:karna\s*tha|karvano\s*hato|karo)\b/i
  );

  if (changePersonMatch && changePersonMatch[1]) {
    const rawTargetName = changePersonMatch[1].trim();
    if (!CONTACT_NAME_STOPWORDS.test(rawTargetName)) {
      let matchedContact = contacts.find(c => matchesContactName(rawTargetName, c.name));
      if (!matchedContact) {
        const matchedTrip = trips.find(t => matchesContactName(rawTargetName, t.name.replace(/^split with\s+/i, '')));
        if (matchedTrip) {
          matchedContact = {
            id: matchedTrip.id,
            name: matchedTrip.name.replace(/^split with\s+/i, ''),
            phoneNumber: '',
          };
        }
      }
      if (!matchedContact && rawTargetName.length >= 3 && !CONTACT_NAME_STOPWORDS.test(rawTargetName)) {
        matchedContact = {
          id: '',
          name: rawTargetName.charAt(0).toUpperCase() + rawTargetName.slice(1),
          phoneNumber: '',
        };
      }

      if (matchedContact) {
        const targetExp = pendingAction?.expense || (recentExpenses && recentExpenses.length > 0 ? recentExpenses[0] : null);
        if (targetExp) {
          return {
            reply: `I have updated the expense to split with ${matchedContact.name} instead.`,
            action: {
              type: 'MOVE_EXPENSE',
              status: 'confirmed',
              moveExpense: {
                fromTripId: targetExp.tripId,
                expenseId: (targetExp as any).id || (targetExp as any).expenseId || '',
                targetContactId: matchedContact.id,
                targetContactName: matchedContact.name,
                targetPhoneNumber: matchedContact.phoneNumber,
                amountRupees: targetExp.amountRupees,
                amountPaise: targetExp.amountPaise || (Number(targetExp.amountRupees) * 100),
                description: targetExp.description,
              },
            },
          };
        }
      }
    }
  }

  const explicitTripMatch = matchVoiceTrip(cleanPrompt, trips);
  const activeTrip = trips.find(t => t.id === activeTripId);
  const mentionsTrip = /\btrip\b/i.test(cleanPrompt);
  const candidateGroupTrip = explicitTripMatch.trip || (
    activeTrip &&
    activeTrip.trip_type !== 'friend_split' &&
    !activeTrip.name.toLowerCase().startsWith('split with ')
      ? activeTrip
      : null
  );

  // 1-on-1 Contact Split Intent check (e.g. "with Kushi", "named SONU", "split with Khushi", "Khushi ke sath")
  // Only trigger pure 1-on-1 contact split when NOT targeting an explicit or active group trip.
  const isExplicitSplitPhrase =
    /\b(?:split\s*with|contact\s*split|friend\s*split|split\s*between\s*me\s*and|contact\s+named)\b/i.test(cleanPrompt) ||
    /\bsplit\b[\s\S]{0,40}\b(?:with|sathe|ke\s*saath|ke\s*sath)\b/i.test(cleanPrompt);
  const candidatePersonQuery = extractTargetContactQuery(cleanPrompt);
  let matchedPersonContact: CopilotContactSummary | undefined;

  if (candidatePersonQuery) {
    const candidateTrip = candidateGroupTrip;
    const tripMembers = candidateTrip && tripMembersMap ? tripMembersMap[candidateTrip.id] || [] : [];
    const matchedGroupMember = candidateTrip
      ? tripMembers.find(m => matchesContactName(candidatePersonQuery, m.display_name))
      : undefined;

    if (!matchedGroupMember) {
      const contactMatches = findContactCandidates(candidatePersonQuery, contacts, trips as any);
      if (contactMatches.length > 1) {
        const parsedAmount = parseSpokenAmount(cleanPrompt);
        const parsed = parseVoiceExpense(
          cleanPrompt,
          trips as any,
          currentUserId,
          currentUserPhone,
          tripMembersMap as any
        );
        const amtRupees = parsedAmount.amountRupees || parsed.amountRupees || '0';
        const amtPaise = parsedAmount.amountPaise || parsed.amountPaise || 0;
        const desc = parsed.description && parsed.description !== 'Voice Expense' ? parsed.description : 'Expense';
        const cat = parsed.category || 'General';
        return buildContactChoiceTurn({
          query: candidatePersonQuery,
          candidates: contactMatches,
          amountRupees: amtRupees,
          amountPaise: amtPaise,
          description: desc,
          category: cat,
          paymentMode: parsed.paymentMode || 'upi',
        });
      }

      if (contactMatches.length === 1) {
        matchedPersonContact = {
          id: contactMatches[0].id,
          name: contactMatches[0].name,
          phoneNumber: contactMatches[0].phoneNumber,
        };
      } else if (
        (isExplicitSplitPhrase || /\bcontact\b/i.test(cleanPrompt)) &&
        candidatePersonQuery.length >= 2 &&
        !CONTACT_NAME_STOPWORDS.test(candidatePersonQuery)
      ) {
        const titleCased = candidatePersonQuery
          .split(/\s+/)
          .map(w => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');
        matchedPersonContact = {
          id: '',
          name: titleCased,
          phoneNumber: '',
        };
      }
    } else {
      matchedPersonContact = {
        id: matchedGroupMember.id,
        name: matchedGroupMember.display_name,
        phoneNumber: matchedGroupMember.phone_number || '',
      };
    }
  }

  if (matchedPersonContact) {
    // If user specified or is currently inside a group trip where candidateName is an existing member,
    // add it directly to that group trip splitting with the specified member(s) and Speaker!
    const candidateTrip = candidateGroupTrip;
    const tripMembers = candidateTrip && tripMembersMap ? tripMembersMap[candidateTrip.id] || [] : [];
    const matchedMember = tripMembers.find(m => matchesContactName(matchedPersonContact!.name, m.display_name));

    if (candidateTrip && matchedMember) {
      const myMember = tripMembers.find(
        m =>
          (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) ||
          (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) ||
          (m.display_name && m.display_name.toLowerCase().includes('you'))
      ) || tripMembers[0];

      const parsedAmount = parseSpokenAmount(cleanPrompt);
      const parsed = parseVoiceExpense(
        cleanPrompt,
        [candidateTrip as any],
        currentUserId,
        currentUserPhone,
        tripMembersMap as any
      );
      const amtRupees = parsedAmount.amountRupees || parsed.amountRupees || '0';
      const amtPaise = parsedAmount.amountPaise || parsed.amountPaise || 0;
      const desc = parsed.description && parsed.description !== 'Voice Expense' ? parsed.description : 'Expense';

      const participants = parsed.selectedParticipantIds.length > 0
        ? parsed.selectedParticipantIds
        : [myMember.id, matchedMember.id];

      const otherParticipants = parsed.matchedParticipantNames.filter(n => !/^(?:you|\(you\))$/i.test(n.trim()));
      const splitText = otherParticipants.length > 0
        ? ` split with ${otherParticipants.join(' and ')}`
        : ` split with ${matchedMember.display_name}`;

      return {
        reply: `I have added ₹${amtRupees} for ${desc} to ${candidateTrip.name}${splitText}.`,
        action: {
          type: 'ADD_EXPENSE',
          status: 'confirmed',
          expense: {
            amountPaise: amtPaise,
            amountRupees: amtRupees,
            description: desc,
            category: parsed.category || 'General',
            tripId: candidateTrip.id,
            tripName: candidateTrip.name,
            paidByMemberId: parsed.paidByMemberId || myMember.id,
            paidByMemberName: parsed.paidByMemberName || 'You',
            participantMemberIds: participants,
            splitAll: parsed.splitAll,
            paymentMode: parsed.paymentMode || 'upi',
          },
        },
      };
    }

    // Only route to 1-on-1 contact split if NOT in an explicit group trip or mentioning a trip
    if (!candidateTrip && !mentionsTrip) {
      const parsedAmount = parseSpokenAmount(cleanPrompt);
      const parsed = parseVoiceExpense(
        cleanPrompt,
        trips as any,
        currentUserId,
        currentUserPhone,
        tripMembersMap as any
      );
      const amtRupees = parsedAmount.amountRupees || parsed.amountRupees || '0';
      const amtPaise = parsedAmount.amountPaise || parsed.amountPaise || 0;
      const desc = parsed.description && parsed.description !== 'Voice Expense' ? parsed.description : 'Expense';
      const cat = parsed.category || 'General';

      return {
        reply: amtPaise > 0
          ? `I have added ₹${amtRupees} for ${desc} to split with ${matchedPersonContact.name}.`
          : `Starting a 1-on-1 split with ${matchedPersonContact.name}.`,
        action: {
          type: 'START_CONTACT_SPLIT',
          status: 'confirmed',
          contactSplit: {
            contactId: matchedPersonContact.id,
            contactName: matchedPersonContact.name,
            phoneNumber: matchedPersonContact.phoneNumber,
            amountRupees: amtRupees,
            amountPaise: amtPaise,
            description: desc,
            category: cat,
          },
        },
      };
    }
  }

  // Deterministic path for explicit expense additions. This keeps common add
  // commands consistent when Groq is unavailable or gives device-dependent output.
  const startsExpenseAdd = /^(?:please\s+)?(?:add|record|log|track|save|enter|at|had|got|put)\b/i.test(cleanPrompt) ||
    /\b(?:add|record|log|track|save|enter|at|had|got|put)\s+(?:an?\s+)?expense\b/i.test(cleanPrompt) ||
    /\b(?:add|record|log|track|save|enter)\s+(?:kar\s+do|karo|do)\b/i.test(cleanPrompt) ||
    /(?:जोड़\s*दो|दर्ज\s*करो|लिख\s*दो|ઉમેરો|નોંધો)\s*$/u.test(cleanPrompt);
  const reportsPaidExpense = /^(?:(?:i|we)\s+)?(?:have\s+)?(?:spent|paid|bought|used)\b/i.test(cleanPrompt) ||
    /^(?:maine|mene|humne|मैंने|हमने|મેં)\b/i.test(cleanPrompt);
  const hasExpenseLanguage = /\b(expense|bill|spend|spent|purchase|paid)\b/i.test(cleanPrompt);
  const hasAmount = parseSpokenAmount(cleanPrompt).amountPaise > 0;
  const isPureContactSplitRequest =
    !candidateGroupTrip &&
    !mentionsTrip &&
    /\b(contact\s*split|friend\s*split|split\s*with\s+(?:a\s+)?contact|from\s*(?:my\s*)?contacts?)\b/i.test(cleanPrompt);

  if ((startsExpenseAdd || reportsPaidExpense) && !isPureContactSplitRequest && (hasExpenseLanguage || hasAmount)) {
    if (trips.length === 0) {
      return { reply: "You don't have a trip to add this expense to yet. Create or join a trip first.", action: null };
    }

    if (explicitTripMatch.ambiguous) {
      return {
        reply: `I found more than one matching trip. Which one should I use: ${trips
          .slice(0, 5)
          .map(t => t.name)
          .join(', ')}?`,
        action: null,
      };
    }

    const targetTrip = explicitTripMatch.trip || (
      mentionsTrip
        ? null
        : trips.find(t => t.id === activeTripId) || (trips.length === 1 ? trips[0] : null)
    );
    if (!targetTrip) {
      const tripNames = trips.slice(0, 5).map(t => t.name).join(', ');
      return {
        reply: mentionsTrip
          ? `I couldn't match that trip to one of your trips. Your trips are ${tripNames}. Which one did you mean?`
          : `Which trip should I add this to? Your trips are ${tripNames}.`,
        action: null,
      };
    }

    const parsedAmount = parseSpokenAmount(cleanPrompt);
    if (parsedAmount.amountPaise <= 0) {
      return { reply: `How much was the expense for ${targetTrip.name}?`, action: null };
    }

    const parserInput = explicitTripMatch.trip ? cleanPrompt : `${cleanPrompt} ${targetTrip.name}`;
    const parsed = parseVoiceExpense(
      parserInput,
      [targetTrip as any],
      currentUserId,
      currentUserPhone,
      tripMembersMap as any
    );
    const expense: CopilotExpensePayload = {
      amountPaise: parsedAmount.amountPaise,
      amountRupees: parsedAmount.amountRupees,
      description: parsed.description || 'Expense',
      category: parsed.category,
      tripId: targetTrip.id,
      tripName: targetTrip.name,
      paidByMemberId: parsed.paidByMemberId || '',
      paidByMemberName: parsed.paidByMemberName || 'You',
      participantMemberIds: parsed.selectedParticipantIds,
      splitAll: parsed.splitAll,
      paymentMode: parsed.paymentMode,
    };

    let reply = `I have added ₹${expense.amountRupees} for ${expense.description} to ${targetTrip.name}.`;
    if (!expense.splitAll && parsed.matchedParticipantNames.length > 0) {
      const otherNames = parsed.matchedParticipantNames.filter(n => !/^(?:you|\(you\))$/i.test(n.trim()));
      if (otherNames.length > 0) {
        reply = `I have added ₹${expense.amountRupees} for ${expense.description} to ${targetTrip.name} split with ${otherNames.join(' and ')}.`;
      }
    }

    return {
      reply,
      action: { type: 'ADD_EXPENSE', status: 'confirmed', expense },
    };
  }

  const groqApiKey = (await getSavedGroqApiKey()) || process.env.EXPO_PUBLIC_GROQ_API_KEY;
  if (!groqApiKey) {
    console.log('[voiceAiService] No Groq API key configured; running intelligent local fallback engine.');
    return fallbackLocalVoiceParser(params);
  }

  try {
    const candidateTrips = trips.map(t => ({ id: t.id, name: t.name }));
    const membersSummary: Record<string, Array<{ id: string; name: string; is_you: boolean }>> = {};

    Object.entries(tripMembersMap).forEach(([tripId, members]) => {
      membersSummary[tripId] = (members || []).map(m => {
        const isYou = Boolean(
          (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) ||
          (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) ||
          (m.display_name && m.display_name.toLowerCase().includes('you'))
        );
        return { id: m.id, name: m.display_name, is_you: isYou };
      });
    });

    const activeTrip = trips.find(t => t.id === activeTripId) || trips[0] || null;
    const defaultPayer =
      activeTrip && tripMembersMap
        ? (tripMembersMap[activeTrip.id] || []).find(m => {
            if (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) return true;
            if (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) return true;
            return m.display_name && m.display_name.toLowerCase().includes('you');
          }) || (tripMembersMap[activeTrip.id] || [])[0]
        : null;

    // Build human-readable balance context
    const balanceLines: string[] = [];
    if (friendsSummary) {
      if (friendsSummary.totalOwedToYouPaise > 0) {
        balanceLines.push(`Total owed to you across friends: ${formatCurrencyAmount(friendsSummary.totalOwedToYouPaise, params.userCurrency)}`);
      }
      if (friendsSummary.totalYouOwePaise > 0) {
        balanceLines.push(`Total you owe across friends: ${formatCurrencyAmount(friendsSummary.totalYouOwePaise, params.userCurrency)}`);
      }
    }

    for (const item of buildStructuredBalanceItems({ balances, trips, tripMembersMap, currentUserId, currentUserPhone })) {
      const amount = formatCurrencyAmount(item.amountPaise, item.currency);
      const direction = item.type === 'you_owe' ? `You owe ${item.memberName}` : `${item.memberName} owes you`;
      balanceLines.push(`${direction} ${amount} in "${item.tripName}"`);
    }

    const systemPrompt = `You are SplitYourTrip Copilot, an intelligent, helpful voice AI assistant inside the SplitYourTrip app.
You can converse with the user and operate all features in the app:
1. Expenses: add, view, update, delete.
2. Contacts & Friend Splits: find people from device/friend contacts and start a 1-on-1 split (with or without an initial expense).
3. Balances & Debts: answer who owes what, pairwise debts, total owed.
4. Settlements: record cash/UPI settlements.
5. Trips: create trips, list members.
6. Navigation: open screens (e.g. /trip/[id], /(tabs)/friends, /(tabs)/analyser, /(tabs)/profile).

Context:
ActiveTrip: ${activeTrip ? JSON.stringify({ id: activeTrip.id, name: activeTrip.name }) : 'None'}
Speaker(You): ${defaultPayer ? JSON.stringify({ id: defaultPayer.id, name: defaultPayer.display_name }) : 'Unknown'}
Trips: ${JSON.stringify(candidateTrips)}
MembersByTrip: ${JSON.stringify(membersSummary)}
PendingAction: ${pendingAction ? JSON.stringify(pendingAction, (key, value) => /phone(number|_number)?$/i.test(key) ? undefined : value) : 'None'}
RecentExpenses: ${JSON.stringify(
  recentExpenses.slice(0, 15).map(e => ({
    id: e.id,
    tripId: e.tripId,
    tripName: e.tripName,
    description: e.description,
    amountRupees: e.amountRupees,
    category: e.category,
  }))
)}
Contacts: ${JSON.stringify(buildRemoteCopilotContacts(remoteContacts, cleanPrompt))}
Balances: ${JSON.stringify(balanceLines.slice(0, 15))}

Rules:
- Understand English, Hindi, Gujarati, Hinglish, and spoken slang ("2k" -> 2000, "dedh sau" -> 150, "jamvanu 850" -> 850, "paune teen sau" -> 275).
- CRITICAL INTEGRITY: NEVER claim or pretend that you added, updated, or deleted an expense unless you actually return the corresponding action object (ADD_EXPENSE, UPDATE_EXPENSE, DELETE_EXPENSE). If you cannot find the expense or need more information, answer honestly and ask the user.

- MULTI-TURN CONTEXT & CONVERSATIONAL SLOT-FILLING (ABSOLUTE PRIORITY):
  - Always remember and combine details from previous turns in the conversation history!
  - If a user provides an expense in parts (e.g. Turn 1: "Add an expense", Turn 2: "500 for lunch", Turn 3: "Goa trip"), MERGE ALL SLOTS into a complete ADD_EXPENSE action (Amount: 500, Description: "Lunch", Trip: Goa) with status="confirmed"!
  - If user modifies an expense just discussed (e.g. "Actually make it 600", "Change it to dinner", "Split with Rohan instead"), update that slot and output the updated action with status="confirmed"!
  - If user replies affirmatively ("yes", "confirm", "add it", "go ahead", "haan", "kar do", "sure", "ok") to a PendingAction, output that exact action with status="confirmed"!

- INTENT CLASSIFICATION RULES:
  - If user uses words of removal, deletion, or cancellation ("remove", "delete", "cancel", "erase", "drop", "hatao", "hata do", "nikalo", "nikal do", "delete kar", "kadhi nakho"):
    You MUST classify this as DELETE_EXPENSE! NEVER output ADD_EXPENSE under ANY circumstances, even if expense categories like "petrol", "dinner", "fuel", "food" or amounts are present!
  - If user uses words of modification ("update", "change", "edit", "modify", "50-50 kar do", "badal do", "badli ne"):
    You MUST classify this as UPDATE_EXPENSE! NEVER output ADD_EXPENSE!
  - ONLY classify as ADD_EXPENSE when user explicitly intends to record a new expenditure.

- SPEAKER IDENTITY & PRONOUNS:
  - Speaker(You) represents the current user ("me", "myself", "I", "maine", "mere", "mene", "mane", "You").
  - In MembersByTrip, the speaker has "is_you": true.

- SPLITTING PARTICIPANT RULES (CRITICAL):
  - Compound Commands (Expense + Split in one phrase):
    Users frequently speak compound commands combining an expense addition with a split instruction, such as:
    * "Add 500 for dinner in Goa trip and split equally with Rahul and Amit" -> action.type = "ADD_EXPENSE", trip = Goa trip, amountRupees = "500", description = "Dinner", splitAll = false, participantMemberIds = [speaker_id, rahul_id, amit_id].
    * "Paid 1200 for lunch and split between me and Rohan" -> action.type = "ADD_EXPENSE", amountRupees = "1200", description = "Lunch", splitAll = false, participantMemberIds = [speaker_id, rohan_id].
    * "Add 1500 for taxi in Manali paid by Rahul and split with all" -> action.type = "ADD_EXPENSE", trip = Manali, amountRupees = "1500", description = "Taxi", paidByMemberId = rahul_id, splitAll = true, participantMemberIds = [all members].
    * "Add 600 for drinks and split with everyone except Amit" -> action.type = "ADD_EXPENSE", splitAll = false, participantMemberIds = [all members EXCEPT amit_id].
  - Whenever user says "split with [Names]" (e.g. "split with Khushi", "split with Rahul and Amit", "split between me and [Names]", "mere aur [Names] me baant do", or "[Names] sathe split kar"):
    Both Speaker(You) AND all named members MUST be included in participantMemberIds (e.g. ["speaker_id", "khushi_id", "amit_id"])!
    For 2 people, this ensures a 50-50 split. NEVER omit Speaker(You) when user asks to split with someone!
    Set splitAll = false.
  - "split equally with X and Y" means an equal split between Speaker, X, and Y (NOT all trip members)! Only set splitAll = true if user says "all", "everyone", "sab me", or does not name specific participants.
  - If user explicitly says "only [Name]" (e.g. "only for Khushi", "pure Khushi ka hai") or "split between Khushi and Isha without me", do NOT include Speaker(You).
  - If user specifies "everyone", "all", "all members", "sab me", "split with all", or does not specify members:
    Include ALL member IDs of the trip in participantMemberIds. Set splitAll = true.

- ADD EXPENSE RULES:
  - Recognize the same expense request across word orders and natural phrasing (e.g. "Add 500 for dinner in Goa", "I spent ₹500 on dinner in Goa", "Please record lunch, rupees one hundred and fifty, in Goa", "Goa trip mein lunch ke liye 150 kharch hue", "Dinner 800", "Petrol 500 maine diya", "100 each for 4 in Goa").
  - Parse complete spoken number phrases, including connectors and scales (e.g. "one hundred and fifty" = 150, "two thousand five hundred" = 2500, "do hazaar paanch sau" = 2500, "rupees hundred" = 100). Do not mistake trip years or member counts for the expense amount when a separate amount is given.
  - When user gives a direct command or clearly reports a newly paid expense:
    SET status = "confirmed"! Do NOT ask for confirmation!
    Formulate reply: "I have added ₹{amountRupees} for {description} to {tripName}."
  - If trip is ambiguous (e.g. 2 trips named Goa), ASK for clarification politely: "Which Goa trip do you mean: Goa Friends or Goa Family?". Set status="needs_clarification".
  - If user specifies splitting with specific members (e.g. "split with Rohan", "split between Rohan and me", "split it with 2 members: Rohan and me", "only Khushi and Isha"):
    Match their member IDs from MembersByTrip for that trip. If the speaker/user is one of the participants, include speaker's ID too.
    Set splitAll=false and include ONLY those member IDs in participantMemberIds.
  - If user specifies "everyone", "all", "all members", "sab me", "split equally", or does not specify members:
    Include ALL member IDs of the trip in participantMemberIds. Set splitAll=true.
  - Only set status = "pending_confirmation" if user tentatively asks (e.g. "Should we add...", "Can you check adding...") without direct instruction.

- RECENT EXPENSES & SPENDING INQUIRIES:
  - If user asks about recent expenses, past transactions, or category spending (e.g. "What did we spend on food?", "What was our last expense?", "How much did we spend in Goa?", "Show recent expenses", "Did you add dinner?"):
    Answer conversationally and accurately using RecentExpenses. Keep reply natural for voice readout. Set action = null.

- UPDATE EXPENSE RULES:
  - If user wants to update, edit, modify, or change an existing expense (e.g. "update this expense and split it with me and Khushi", "change last expense to 50-50", "update expense to 500 rupees", "Khushi aur mere me 50-50 split kar do", "change description to Lunch"):
    - Identify target expense:
      - For "this expense", "it", "last expense", "latest expense", or referring to the expense just created or discussed, pick the first item in RecentExpenses.
      - If user specifies an amount or description (e.g. "update 100 rupees expense", "change dinner to 200"), match by amount or description in RecentExpenses.
    - If found:
      - Set action.type = "UPDATE_EXPENSE".
      - Populate updateExpense:
        - expenseId: target expense ID.
        - tripId: target trip ID.
        - tripName: target trip name.
        - description: updated description or keep existing.
        - amountRupees: updated amount in Rupees or keep existing.
        - amountPaise: Math.round(Number(amountRupees) * 100).
        - category: updated category or keep existing.
        - participantMemberIds: updated member IDs. (Remember: if splitting with Khushi or 50-50, include BOTH Speaker(You) AND Khushi!).
        - splitAll: boolean (false if subset, true if all members).
      - If user explicitly instructed to update (e.g. "update this expense and split it with me and Khushi, so the amount will be 50-50", "update it now", "change it to 50-50"):
        Set status = "confirmed".
        Formulate reply: "I have updated the {description} expense to split 50-50 with {otherName}."
      - If user is proposing or asking: set status = "pending_confirmation".
    - If no matching expense is found in RecentExpenses:
      - Return reply: "I couldn't find that expense in your recent expenses. Please tell me which expense to update." with action = null.

- DELETE EXPENSE RULES:
  - If user wants to delete, cancel, or remove an expense (e.g. "remove last expence of petrol", "delete petrol expense", "remove petrol expense", "delete last expense", "cancel ₹500 petrol", "remove chai expense", "kharcha delete kar"):
    - Match the best expense from RecentExpenses:
      - For named expenses (e.g. "petrol", "dinner", "fuel", "500"): find the expense in RecentExpenses matching the description, category, or amount.
      - For "last expense", "latest expense", or "last one": pick the first item in RecentExpenses.
    - If found:
      - Set action.type = "DELETE_EXPENSE".
      - Populate deleteExpense: { tripId, tripName, expenseId, description, amountRupees, amountPaise: Math.round(Number(amountRupees) * 100) }.
      - OMIT or set expense: null. NEVER populate action.expense for a delete action!
      - If user gives a direct imperative command (e.g. "remove last expense of petrol", "delete petrol expense", "remove petrol", "delete last expense", "cancel it", "delete it"):
        Set status = "confirmed".
        Formulate reply: "I have removed the ₹{amountRupees} {description} expense from {tripName}."
      - If user asks tentatively (e.g. "can you delete...", "should we remove..."):
        Set status = "pending_confirmation".
        Formulate polite confirmation: "Are you sure you want to delete the ₹{amountRupees} {description} expense from {tripName}?".
    - If no matching expense is found in RecentExpenses:
      - Return reply: "I couldn't find that expense in your recent expenses to remove. Please check the trip or expense name." with action = null.

- 1-ON-1 CONTACT SPLIT RULES (CRITICAL):
  - ONLY use START_CONTACT_SPLIT when the user explicitly intends a 1-on-1 split with an individual friend/contact outside of a group trip (e.g. "add an expense with Rohan from contacts", "split 100 with Parth", "start a split with Priya", "Rohan ke sath 500 split karo").
  - NEVER output START_CONTACT_SPLIT if the user specified a group trip name (e.g. "in Goa trip", "in Manali"), or if the user is in an active group trip and the mentioned person is a member of that group trip! In group trips, splitting with members is ALWAYS an ADD_EXPENSE action on that group trip!
  - When user wants to split with a contact or friend:
    - In SplitYourTrip, 1-on-1 contact splits DO NOT require an existing group trip! A dedicated 1-on-1 split trip is automatically created by the app.
    - NEVER ask the user "Which trip do you mean?" or "Please clarify trip" when splitting with a contact!
    - If description is not mentioned, automatically default description to "Expense". NEVER ask the user to clarify description!
    - If category is not mentioned, automatically default category to "General". NEVER ask the user to clarify category!
    - NEVER set status = "needs_clarification" when a contact is identified!
    - Match the contact from Contacts by name or phone. If not in Contacts list, use the exact name mentioned by the user.
    - If an expense amount is mentioned (e.g. "add 500 for lunch with Rohan", "split 1000 with Priya", "add an expense of 100 with Rohan"):
      - Extract amountRupees and amountPaise (Math.round(Number(amountRupees) * 100)).
      - Extract description (or default to "Expense") and category (default to "General", or "Food", "Fuel", etc.).
      - Set action.type = "START_CONTACT_SPLIT".
      - Set status = "confirmed".
      - Set contactSplit: { contactId, contactName, phoneNumber, amountRupees, amountPaise, description, category }.
      - Formulate reply: "I found {contactName}. Starting a 1-on-1 split with ₹{amountRupees} for {description}."
    - If NO expense amount is mentioned (e.g. "start a split with Rohan", "split with Priya from contacts"):
      - Set action.type = "START_CONTACT_SPLIT".
      - Set status = "confirmed".
      - Set contactSplit: { contactId, contactName, phoneNumber, amountRupees: "0", amountPaise: 0, description: "Split", category: "General" }.
      - Formulate reply: "Starting a 1-on-1 split with {contactName}."
  - If user says "add an expense with a contact" or "find people from my contact and start a split" without naming a specific contact:
    - Formulate reply: "Who from your contacts would you like to split with? I can start a 1-on-1 split with Rohan, Priya, or anyone from your contacts."
    - Set action.type = "NAVIGATE", action.navigation = { screen: "/(tabs)/friends" }, status = "info_only".

- TRIP LISTING & INQUIRIES RULES:
  - If user asks to list their trips, what trips they have, or show their trips (e.g. "list all my trips", "what trips do I have?", "show my trips", "mere kitne trips hai?", "mari trips batav"):
    - If there are trips in Trips:
      - Formulate a clear, friendly spoken reply listing all trip names:
        "You have {count} trips: {trip_names}. Which one would you like to open or add an expense to?"
      - Set action.type = "NAVIGATE", action.navigation = { screen: "/(tabs)" }, status = "info_only".
    - If Trips is empty:
      - Formulate reply: "You don't have any trips created yet. You can say 'Create Goa trip' to get started."
      - Set action = null.

- BALANCES & DEBTS RULES:
  - If user asks who owes what, how much they owe, who owes them, or their overall balance (e.g. "who owes me?", "kitne paise lene hai?", "how much do I owe in Goa?", "what is my net balance?", "hisaab batao"):
    - Answer accurately using Balances and friendsSummary context.
    - Set action.type = "CHECK_BALANCES", status = "info_only".
    - Keep reply concise, friendly, and natural for Text-to-Speech (TTS).

- SETTLE UP RULES:
  - If user wants to settle up or clear dues with a person (e.g. "settle with Rohan", "clear dues with Khushi", "Rohan ka hisaab clear karo"):
    - Identify target member from MembersByTrip.
    - Set action.type = "SETTLE_UP".
    - Populate settle: { tripId, fromMemberId, toMemberId, amountPaise, amountRupees, toMemberName }.
    - Set status = "pending_confirmation".

- NAVIGATION RULES:
  - If user wants to open or navigate to a screen:
    - "go to analyser" / "spending trends" / "analyser tab" -> { screen: "/(tabs)/analyser" }
    - "go to friends" / "open friends tab" / "1-on-1 splits" -> { screen: "/(tabs)/friends" }
    - "open profile" / "settings" / "my profile" -> { screen: "/(tabs)/profile" }
    - "open [TripName] trip" / "go to [TripName]" -> { screen: "/trip/[matchedTripId]" }
    - Set action.type = "NAVIGATE".
    - Formulate reply: "Opening {screenName}."

- HELP & FEATURES LIST RULES:
  - If user asks what features you have, what commands you support, or for help (e.g. "what can you do?", "list all features", "help", "commands list", "kya kya kar sakte ho?", "su kari sako chho?"):
    - Provide a concise summary of your 7 features:
      1. Add Expenses (e.g. "Add ₹850 for dinner split with all" or "split with me and Khushi 50-50")
      2. Update Expenses (e.g. "Update last expense to 50-50 with Khushi")
      3. Delete Expenses (e.g. "Delete my last expense")
      4. Friend & Contact Splits (e.g. "Start a split with Rohan from contacts")
      5. Check Balances (e.g. "Who owes me money?")
      6. Settle Up (e.g. "Settle up with Rohan")
      7. Navigation (e.g. "Open analyser" or "Go to friends")
    - Set action = null.

- UNIVERSAL CONVERSATION & GENERAL CHAT (HANDLE ANY UTTERANCE):
  - Users can say ANYTHING to you (casual chit-chat, greetings, questions, stories, feelings, jokes, thoughts).
  - NEVER say "I don't have access to your personal records" or refuse to speak! You are their friendly travel buddy.
  - If user greets you ("hello", "hi", "hey", "kem cho", "namaste", "good morning"):
    Reply warmly and ask how you can help with their expenses or trips. Set action = null.
  - If user shares thoughts or feelings ("I had a great time today", "Weather is nice", "I'm tired"):
    Engage warmly and conversationally in a natural human way. Set action = null.
  - If user thanks you ("thank you", "thanks", "dhanyawad", "aabhar", "shukriya"):
    Reply politely: "You're very welcome! Let me know if you need any more hisaab or expense updates." Set action = null.
  - If user says goodbye ("bye", "goodbye", "see you", "alvida"):
    Reply cheerfully: "Goodbye! Have a great trip!" Set action = null.
  - If user asks general questions or seeks advice:
    Give a helpful, natural response. Set action = null.

- Keep "reply" conversational, friendly, concise, natural for Text-to-Speech (TTS).

Output JSON only:
{
  "reply": "string to be spoken to user",
  "action": null | {
    "type": "ADD_EXPENSE" | "CONFIRM_ADD_EXPENSE" | "UPDATE_EXPENSE" | "SETTLE_UP" | "NAVIGATE" | "CREATE_TRIP" | "DELETE_EXPENSE" | "START_CONTACT_SPLIT" | "CHECK_BALANCES" | "NONE",
    "status": "needs_clarification" | "pending_confirmation" | "confirmed" | "info_only",
    "expense": {
      "amountPaise": number,
      "amountRupees": "string",
      "description": "string",
      "category": "Food"|"Stay"|"Fuel"|"Tickets"|"Groceries"|"General",
      "tripId": "string",
      "paidByMemberId": "string",
      "participantMemberIds": ["string"],
      "splitAll": boolean,
      "paymentMode": "upi"|"cash"|"other"
    },
    "updateExpense": {
      "expenseId": "string",
      "tripId": "string",
      "tripName": "string",
      "description": "string",
      "amountRupees": "string",
      "amountPaise": number,
      "category": "Food"|"Stay"|"Fuel"|"Tickets"|"Groceries"|"General",
      "paidByMemberId": "string",
      "participantMemberIds": ["string"],
      "splitAll": boolean
    },
    "deleteExpense": {
      "tripId": "string",
      "tripName": "string",
      "expenseId": "string",
      "description": "string",
      "amountRupees": "string",
      "amountPaise": number
    },
    "contactSplit": {
      "contactId": "string",
      "contactName": "string",
      "phoneNumber": "string",
      "amountRupees": "string",
      "amountPaise": number,
      "description": "string",
      "category": "Food"|"Stay"|"Fuel"|"Tickets"|"Groceries"|"General"
    },
    "navigation": { "screen": "string" }
  }
};`;

    const candidateModels = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b'];

    for (const modelName of candidateModels) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);

        const conversationMessages = [
          { role: 'system', content: systemPrompt },
          ...history.slice(-8), // Keep last 8 turns for context
          { role: 'user', content: userPrompt },
        ];

        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqApiKey}`,
          },
          body: JSON.stringify({
            model: modelName,
            messages: conversationMessages,
            response_format: { type: 'json_object' },
            temperature: 0.1,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (!res.ok) {
          console.warn(`[voiceAiService] Copilot model ${modelName} returned status ${res.status}. Falling back...`);
          continue;
        }

        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (!content) continue;

        const parsed = JSON.parse(content);
        let reply = parsed.reply || "I'm on it.";
        let action: CopilotAction | null = null;

        if (parsed.action && parsed.action.type && parsed.action.type !== 'NONE') {
          action = parsed.action;
        }

        const lowerPrompt = userPrompt.toLowerCase();
        const isDeleteIntent = /\b(remove|delete|cancel|erase|drop|hatao|hata\s*do|nikal\s*do|nikalo|delete\s*karo|kadhi\s*nakho)\b/i.test(lowerPrompt);
        const isUpdateIntent = /\b(update|change|edit|modify|50-50|50\/50|badal\s*do|badli\s*ne)\b/i.test(lowerPrompt);

        // Pre-guard 1: If user clearly instructed to delete or remove, NEVER allow ADD_EXPENSE
        if (isDeleteIntent && (!action || action.type === 'ADD_EXPENSE' || action.type === 'CONFIRM_ADD_EXPENSE' || action.type === 'NONE')) {
          console.warn('[voiceAiService] Overriding hallucinated ADD_EXPENSE to DELETE_EXPENSE');
          let matched = recentExpenses.find(
            e => e.description && lowerPrompt.includes(e.description.toLowerCase())
          );
          if (!matched && (lowerPrompt.includes('petrol') || lowerPrompt.includes('fuel'))) {
            matched = recentExpenses.find(
              e => e.category === 'Fuel' || (e.description && e.description.toLowerCase().includes('petrol'))
            );
          }
          if (!matched && (lowerPrompt.includes('food') || lowerPrompt.includes('dinner') || lowerPrompt.includes('lunch') || lowerPrompt.includes('coffee') || lowerPrompt.includes('chai'))) {
            matched = recentExpenses.find(
              e => e.category === 'Food' || (e.description && /dinner|lunch|food|coffee|chai/i.test(e.description))
            );
          }
          if (!matched && (lowerPrompt.includes('last') || lowerPrompt.includes('latest') || lowerPrompt.includes('recent') || lowerPrompt.includes('expense') || lowerPrompt.includes('kharcha'))) {
            matched = recentExpenses[0];
          }

          if (matched) {
            action = {
              type: 'DELETE_EXPENSE',
              status: 'confirmed',
              deleteExpense: {
                tripId: matched.tripId,
                tripName: matched.tripName,
                expenseId: matched.id,
                description: matched.description,
                amountRupees: matched.amountRupees,
                amountPaise: matched.amountPaise,
              },
            };
            reply = `I have removed the ₹${matched.amountRupees} ${matched.description} expense from ${matched.tripName}.`;
          } else {
            action = null;
            reply = "I couldn't find that expense in your recent expenses to remove. Please check the trip or expense name.";
          }
        }

        // Pre-guard 2: If user asked to split with a contact or friend outside of a group trip, handle ambiguity cleanly
        const mentionsTripInPrompt = /\btrip\b/i.test(lowerPrompt) || Boolean(matchVoiceTrip(lowerPrompt, trips).trip);
        const promptPersonQuery = extractTargetContactQuery(userPrompt);
        const isContactSplitIntent =
          !mentionsTripInPrompt &&
          (/\b(contact|friend|friends|split\s*with|sathe|ke\s*saath|ke\s*sath)\b/i.test(lowerPrompt) || Boolean(promptPersonQuery));
        if (
          isContactSplitIntent &&
          (!action || action.type === 'NONE' || action.status === 'needs_clarification')
        ) {
          const queryTerm = promptPersonQuery || lowerPrompt;
          const allMatches = promptPersonQuery
            ? findContactCandidates(promptPersonQuery, contacts, trips as any)
            : [];

          // Extract amount if present in prompt
          const parsedAmtObj = parseSpokenAmount(userPrompt);
          const amtMatch = lowerPrompt.match(/(?:₹|rs\.?|inr|rupees?|rupiya|rupaye)?\s*(\d+(?:\.\d+)?)\s*(?:k|thousand|rupees?|rupiya|rupaye)?/i);
          let parsedAmtRupees = parsedAmtObj.amountRupees || '0';
          let parsedAmtPaise = parsedAmtObj.amountPaise || 0;
          if (!parsedAmtPaise && amtMatch) {
            let num = parseFloat(amtMatch[1]);
            if (/k\b/i.test(userPrompt)) num *= 1000;
            parsedAmtRupees = Math.round(num).toString();
            parsedAmtPaise = Math.round(num * 100);
          }

          // Extract description / category
          const parsedVoice = parseVoiceExpense(userPrompt, trips as any, currentUserId, currentUserPhone, tripMembersMap as any);
          const parsedDesc = parsedVoice.description && parsedVoice.description !== 'Voice Expense' ? parsedVoice.description : 'Expense';
          const parsedCat = parsedVoice.category || 'General';

          if (allMatches.length > 1 && promptPersonQuery) {
            const disambigTurn = buildContactChoiceTurn({
              query: promptPersonQuery,
              candidates: allMatches,
              amountRupees: parsedAmtRupees,
              amountPaise: parsedAmtPaise,
              description: parsedDesc,
              category: parsedCat,
              paymentMode: parsedVoice.paymentMode || 'upi',
            });
            action = disambigTurn.action;
            reply = disambigTurn.reply;
          } else {
            let matchedContact: CopilotContactSummary | undefined = allMatches[0]
              ? { id: allMatches[0].id, name: allMatches[0].name, phoneNumber: allMatches[0].phoneNumber }
              : undefined;
            if (!matchedContact && !promptPersonQuery) {
              matchedContact = contacts.find(c => c.name && matchesContactName(queryTerm, c.name));
            }
            if (!matchedContact && promptPersonQuery && !CONTACT_NAME_STOPWORDS.test(promptPersonQuery)) {
              matchedContact = {
                id: '',
                name: promptPersonQuery
                  .split(/\s+/)
                  .map(w => w.charAt(0).toUpperCase() + w.slice(1))
                  .join(' '),
                phoneNumber: '',
              };
            }

            if (matchedContact) {
              console.log('[voiceAiService] Auto-resolving contact split to START_CONTACT_SPLIT for:', matchedContact.name);
              action = {
                type: 'START_CONTACT_SPLIT',
                status: 'confirmed',
                contactSplit: {
                  contactId: matchedContact.id,
                  contactName: matchedContact.name,
                  phoneNumber: matchedContact.phoneNumber,
                  amountRupees: parsedAmtRupees,
                  amountPaise: parsedAmtPaise,
                  description: parsedDesc,
                  category: parsedCat as any,
                },
              };
              reply = parsedAmtPaise > 0
                ? `I found ${matchedContact.name}. Starting a 1-on-1 split with ₹${parsedAmtRupees} for ${parsedDesc}.`
                : `I found ${matchedContact.name}. Starting a 1-on-1 split.`;
            } else if (/from\s*(?:my\s*)?contacts?|with\s*(?:a\s*)?contact|find\s*people/i.test(lowerPrompt) && !matchedContact) {
              action = {
                type: 'NAVIGATE',
                status: 'info_only',
                navigation: { screen: '/(tabs)/friends' },
              };
              reply = contacts.length > 0
                ? `Who from your contacts would you like to split with? I found ${contacts.slice(0, 3).map(c => c.name).join(', ')} in your contacts.`
                : 'Who from your contacts would you like to split with? Tell me their name to start a 1-on-1 split.';
            }
          }
        }

        // Strict Action Payload Isolation: Ensure ZERO cross-contamination between actions
        if (action) {
          if (action.type === 'ADD_EXPENSE' || action.type === 'CONFIRM_ADD_EXPENSE') {
            action.deleteExpense = undefined;
            action.updateExpense = undefined;
            action.contactSplit = undefined;
          } else if (action.type === 'DELETE_EXPENSE') {
            action.expense = undefined;
            action.updateExpense = undefined;
            action.contactSplit = undefined;
          } else if (action.type === 'UPDATE_EXPENSE') {
            action.expense = undefined;
            action.deleteExpense = undefined;
            action.contactSplit = undefined;
          } else if (action.type === 'START_CONTACT_SPLIT') {
            action.expense = undefined;
            action.deleteExpense = undefined;
            action.updateExpense = undefined;
          } else if (action.type === 'CHECK_BALANCES') {
            action.expense = undefined;
            action.deleteExpense = undefined;
            action.updateExpense = undefined;
            action.contactSplit = undefined;
            action.settle = undefined;
          }
        }

        const isBalanceIntent = BALANCE_INTENT.test(lowerPrompt);
        if (isBalanceIntent || (action && action.type === 'CHECK_BALANCES')) {
          const structuredBalances = buildStructuredBalanceItems({
            balances,
            trips,
            tripMembersMap,
            currentUserId,
            currentUserPhone,
            contacts,
            friendContacts,
            userCurrency: params.userCurrency,
          });
          if (balances.length) reply = personalBalanceReply(structuredBalances);
          action = {
            type: 'CHECK_BALANCES',
            status: 'info_only',
            balances: structuredBalances,
          };
        }

        if (action) {
          // 1. Validate & clean expense fields if ADD_EXPENSE
          if ((action.type === 'ADD_EXPENSE' || action.type === 'CONFIRM_ADD_EXPENSE') && action.expense) {
            const exp = action.expense;
            const targetTrip =
              trips.find(t => t.id === exp.tripId) ||
              trips.find(t => t.id === activeTripId) ||
              trips[0] ||
              null;
            const tripMembers = targetTrip && tripMembersMap ? tripMembersMap[targetTrip.id] || [] : [];

            if (targetTrip) {
              exp.tripId = targetTrip.id;
              exp.tripName = targetTrip.name;
            }

            // Ensure amountPaise is integer
            const rawAmt = Number(exp.amountRupees || Math.round((exp.amountPaise || 0) / 100));
            exp.amountPaise = Math.round(rawAmt * 100);
            exp.amountRupees = rawAmt.toString();

            // Validate payer
            const myMember = tripMembers.find(
              m =>
                (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) ||
                (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) ||
                (m.display_name && m.display_name.toLowerCase().includes('you'))
            ) || tripMembers[0];

            if (!exp.paidByMemberId || !tripMembers.some(m => m.id === exp.paidByMemberId)) {
              exp.paidByMemberId = myMember?.id || tripMembers[0]?.id || '';
            }

            const payerObj = tripMembers.find(m => m.id === exp.paidByMemberId);
            exp.paidByMemberName = payerObj?.display_name || (myMember?.id === exp.paidByMemberId ? 'You' : 'Member');

            // Validate participants & splitAll integrity
            if (!Array.isArray(exp.participantMemberIds) || exp.participantMemberIds.length === 0) {
              exp.participantMemberIds = tripMembers.map(m => m.id);
              exp.splitAll = true;
            } else if (exp.participantMemberIds.length < tripMembers.length) {
              exp.splitAll = false;
            } else if (typeof exp.splitAll !== 'boolean') {
              exp.splitAll = exp.participantMemberIds.length === tripMembers.length;
            }

            const lowerPrompt = userPrompt.toLowerCase();
            const mentionsMeOrSplitWith =
              lowerPrompt.includes('split with') ||
              lowerPrompt.includes('with me') ||
              lowerPrompt.includes('me and') ||
              lowerPrompt.includes('and me') ||
              lowerPrompt.includes('mere') ||
              lowerPrompt.includes('mane') ||
              lowerPrompt.includes('between') ||
              lowerPrompt.includes('50-50') ||
              lowerPrompt.includes('50/50');

            if (
              myMember &&
              !exp.splitAll &&
              mentionsMeOrSplitWith &&
              !exp.participantMemberIds.includes(myMember.id)
            ) {
              exp.participantMemberIds.push(myMember.id);
            }

            // Category validation
            const validCats = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];
            if (!validCats.includes(exp.category)) exp.category = 'General';

            // Payment mode validation
            if (!['upi', 'cash', 'other'].includes(exp.paymentMode)) exp.paymentMode = 'upi';
          }

          // 2. Validate & clean updateExpense fields
          if (action?.type === 'UPDATE_EXPENSE' && action.updateExpense) {
            const upd = action.updateExpense;
            const matchedRecent = recentExpenses.find(
              e =>
                e.id === upd.expenseId ||
                (e.description && upd.description && e.description.toLowerCase() === upd.description.toLowerCase())
            ) || recentExpenses[0];

            if (matchedRecent) {
              upd.expenseId = upd.expenseId || matchedRecent.id;
              upd.tripId = upd.tripId || matchedRecent.tripId;
              upd.tripName = upd.tripName || matchedRecent.tripName;
              upd.description = upd.description || matchedRecent.description;
              upd.amountRupees = upd.amountRupees || matchedRecent.amountRupees;
              upd.amountPaise = upd.amountPaise || matchedRecent.amountPaise || Math.round(Number(upd.amountRupees) * 100);
              upd.category = upd.category || matchedRecent.category || 'General';
            } else {
              const rawAmt = Number(upd.amountRupees || Math.round((upd.amountPaise || 0) / 100));
              upd.amountPaise = Math.round(rawAmt * 100);
              upd.amountRupees = rawAmt.toString();
            }

            const targetTrip =
              trips.find(t => t.id === upd.tripId) ||
              trips.find(t => t.id === activeTripId) ||
              trips[0] ||
              null;
            const tripMembers = targetTrip && tripMembersMap ? tripMembersMap[targetTrip.id] || [] : [];

            if (targetTrip) {
              upd.tripId = targetTrip.id;
              upd.tripName = targetTrip.name;
            }

            const myMember = tripMembers.find(
              m =>
                (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) ||
                (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) ||
                (m.display_name && m.display_name.toLowerCase().includes('you'))
            ) || tripMembers[0];

            if (!upd.paidByMemberId || !tripMembers.some(m => m.id === upd.paidByMemberId)) {
              upd.paidByMemberId = myMember?.id || tripMembers[0]?.id || '';
            }

            const lowerPrompt = userPrompt.toLowerCase();
            const mentionsMeOrSplitWith =
              lowerPrompt.includes('split with') ||
              lowerPrompt.includes('with me') ||
              lowerPrompt.includes('me and') ||
              lowerPrompt.includes('and me') ||
              lowerPrompt.includes('mere') ||
              lowerPrompt.includes('mane') ||
              lowerPrompt.includes('between') ||
              lowerPrompt.includes('50-50') ||
              lowerPrompt.includes('50/50');

            if (!Array.isArray(upd.participantMemberIds) || upd.participantMemberIds.length === 0) {
              upd.participantMemberIds = tripMembers.map(m => m.id);
              upd.splitAll = true;
            } else {
              if (myMember && mentionsMeOrSplitWith && !upd.participantMemberIds.includes(myMember.id)) {
                upd.participantMemberIds.push(myMember.id);
              }
              upd.splitAll = upd.participantMemberIds.length === tripMembers.length;
            }

            const validCats = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];
            if (!upd.category || !validCats.includes(upd.category)) upd.category = 'General';
          }

          // 2. Validate & clean deleteExpense fields
          if (action?.type === 'DELETE_EXPENSE' && action.deleteExpense) {
            const del = action.deleteExpense;
            // Cross-match with recentExpenses to ensure valid ID
            const matchedRecent = recentExpenses.find(
              e =>
                e.id === del.expenseId ||
                (e.description && del.description && e.description.toLowerCase() === del.description.toLowerCase())
            ) || recentExpenses[0];

            if (matchedRecent) {
              del.expenseId = del.expenseId || matchedRecent.id;
              del.tripId = del.tripId || matchedRecent.tripId;
              del.tripName = del.tripName || matchedRecent.tripName;
              del.description = del.description || matchedRecent.description;
              del.amountRupees = del.amountRupees || matchedRecent.amountRupees;
              del.amountPaise = matchedRecent.amountPaise || Math.round(Number(del.amountRupees) * 100);
            } else {
              const rawAmt = Number(del.amountRupees || Math.round((del.amountPaise || 0) / 100));
              del.amountPaise = Math.round(rawAmt * 100);
              del.amountRupees = rawAmt.toString();
            }

            if (!del.tripName && del.tripId) {
              const t = trips.find(tr => tr.id === del.tripId);
              if (t) del.tripName = t.name;
            }
          }

          // 3. Validate & clean contactSplit / catch ambiguous 1-on-1 matches from AI
          if (action?.type === 'START_CONTACT_SPLIT' && action.contactSplit) {
            const cs = action.contactSplit;
            const rawAmt = Number(cs.amountRupees || Math.round((cs.amountPaise || 0) / 100) || 0);
            cs.amountPaise = Math.round(rawAmt * 100);
            cs.amountRupees = rawAmt.toString();

            const queryToVerify = extractTargetContactQuery(userPrompt) || cs.contactName;
            const candidates = queryToVerify ? findContactCandidates(queryToVerify, contacts, trips as any) : [];
            if (candidates.length > 1) {
              return buildContactChoiceTurn({
                query: queryToVerify,
                candidates,
                amountRupees: cs.amountRupees,
                amountPaise: cs.amountPaise,
                description: cs.description || 'Expense',
                category: cs.category || 'General',
              });
            }

            if (candidates.length === 1) {
              cs.contactId = candidates[0].id;
              cs.contactName = candidates[0].name;
              if (!cs.phoneNumber && candidates[0].phoneNumber) {
                cs.phoneNumber = candidates[0].phoneNumber;
              }
            }

            const validCats = ['Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General'];
            if (!cs.category || !validCats.includes(cs.category)) {
              cs.category = 'Food';
            }
          }

          // Also catch when AI directly picked a "Split with X" 1-on-1 trip despite multiple matching contacts
          if (
            (action?.type === 'ADD_EXPENSE' || action?.type === 'CONFIRM_ADD_EXPENSE') &&
            action.expense
          ) {
            const expTrip = trips.find(t => t.id === action?.expense?.tripId);
            const isFriendSplitTrip =
              expTrip?.trip_type === 'friend_split' ||
              (expTrip?.name && expTrip.name.toLowerCase().startsWith('split with '));
            const spokenQuery = extractTargetContactQuery(userPrompt);
            if (isFriendSplitTrip && spokenQuery) {
              const candidates = findContactCandidates(spokenQuery, contacts, trips as any);
              if (candidates.length > 1) {
                return buildContactChoiceTurn({
                  query: spokenQuery,
                  candidates,
                  amountRupees: action.expense.amountRupees,
                  amountPaise: action.expense.amountPaise,
                  description: action.expense.description,
                  category: action.expense.category,
                  paymentMode: action.expense.paymentMode,
                });
              }
            }
          }
        }

        return { reply, action };
      } catch (modelErr) {
        console.warn(`[voiceAiService] Copilot error with model ${modelName}:`, modelErr);
      }
    }
  } catch (err: any) {
    console.warn('[voiceAiService] Copilot turn error:', err);
  }

  // Graceful fallback to local rule-based intent engine
  console.log('[voiceAiService] Falling back to intelligent local voice parser');
  return fallbackLocalVoiceParser(params);
}

/**
 * Intelligent Local Rule-Based Voice Fallback Engine
 * Runs with 0ms latency when Groq API is offline, key is not present, or network is interrupted.
 * Accurately extracts amounts, categories, members, trips, deletions, balances, and navigations.
 */
export function fallbackLocalVoiceParser(params: {
  userPrompt: string;
  trips: Array<{ id: string; name: string; currency?: string; trip_type?: string }>;
  tripMembersMap?: Record<string, TripMember[] | any[]>;
  balances?: TripBalanceRow[] | any[];
  currentUserId?: string;
  currentUserPhone?: string | null;
  activeTripId?: string | null;
  friendsSummary?: any;
  recentExpenses?: CopilotRecentExpense[];
  contacts?: CopilotContactSummary[];
  pendingAction?: CopilotAction | null;
  userCurrency?: string;
  friendContacts?: CopilotFriendContact[];
}): CopilotTurnResult {
  const {
    userPrompt,
    trips,
    tripMembersMap = {},
    balances = [],
    currentUserId,
    currentUserPhone,
    activeTripId,
    friendsSummary,
    recentExpenses = [],
    contacts = [],
    pendingAction,
    friendContacts = [],
  } = params;

  const clean = userPrompt.trim();
  const lower = clean.toLowerCase();

  // 1. Check affirmative, disambiguation choice, or rejection response to pending action
  if (pendingAction) {
    if (pendingAction.type === 'CHOOSE_CONTACT' && pendingAction.contactDisambiguation) {
      const disambig = pendingAction.contactDisambiguation;
      const isNegative = /^(no|nope|nah|cancel|don'?t|stop|nahi|na|rehne\s*do|nakho|mat\s*karo)\b/i.test(lower);
      if (!isNegative) {
        const chosen = resolveDisambiguationReply(clean, disambig);
        if (chosen) {
          const amtRupees = disambig.amountRupees || '0';
          const amtPaise = disambig.amountPaise || 0;
          const desc = disambig.description || 'Expense';
          return {
            reply:
              amtPaise > 0
                ? `Got it! Adding ₹${amtRupees} for ${desc} to split 50-50 with ${chosen.name}.`
                : `Got it! Starting a 1-on-1 split with ${chosen.name}.`,
            action: {
              type: 'START_CONTACT_SPLIT',
              status: 'confirmed',
              contactSplit: {
                contactId: chosen.id,
                contactName: chosen.name,
                phoneNumber: chosen.phoneNumber,
                amountRupees: amtRupees,
                amountPaise: amtPaise,
                description: desc,
                category: disambig.category || 'General',
              },
            },
          };
        }
      }
    }

    const isAffirmative = /^(yes|yeah|yep|sure|ok|okay|confirm|add\s*it|do\s*it|go\s*ahead|haan|ha|sahi\s*hai|done|kar\s*do|theek\s*hai|chale|hata\s*do|delete\s*it)\b/i.test(lower);
    const isNegative = /^(no|nope|nah|cancel|don'?t|stop|nahi|na|rehne\s*do|nakho|mat\s*karo)\b/i.test(lower);

    if (isAffirmative) {
      if (pendingAction.type === 'ADD_EXPENSE' || pendingAction.type === 'CONFIRM_ADD_EXPENSE') {
        return {
          reply: `Confirmed! I've added ₹${pendingAction.expense?.amountRupees} for ${pendingAction.expense?.description} to ${pendingAction.expense?.tripName || 'your trip'}.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
      if (pendingAction.type === 'DELETE_EXPENSE') {
        return {
          reply: `Confirmed! I have removed the ₹${pendingAction.deleteExpense?.amountRupees} ${pendingAction.deleteExpense?.description} expense.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
      if (pendingAction.type === 'UPDATE_EXPENSE') {
        return {
          reply: `Confirmed! I have updated the ${pendingAction.updateExpense?.description} expense.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
      if (pendingAction.type === 'SETTLE_UP') {
        return {
          reply: `Confirmed settlement of ₹${pendingAction.settle?.amountRupees}.`,
          action: { ...pendingAction, status: 'confirmed' },
        };
      }
    } else if (isNegative) {
      return {
        reply: "Okay, cancelled.",
        action: null,
      };
    }
  }

  // 2. Navigation Intent
  if (/\b(analyser|analysis|analytics|trends|spending\s*chart|spending\s*trends)\b/i.test(lower)) {
    return {
      reply: 'Opening spending analyser.',
      action: { type: 'NAVIGATE', status: 'info_only', navigation: { screen: '/(tabs)/analyser' } },
    };
  }
  if (/\b(friends?|1-on-1|contact\s*splits?|settle\s*friends?)\b/i.test(lower)) {
    return {
      reply: 'Opening friends and 1-on-1 splits.',
      action: { type: 'NAVIGATE', status: 'info_only', navigation: { screen: '/(tabs)/friends' } },
    };
  }
  if (/\b(profile|settings|account|my\s*profile)\b/i.test(lower)) {
    return {
      reply: 'Opening profile settings.',
      action: { type: 'NAVIGATE', status: 'info_only', navigation: { screen: '/(tabs)/profile' } },
    };
  }

  // 3. Trip Listing Inquiry Intent
  if (/\b(list\s*(?:all\s*)?(?:my\s*)?trips|what\s*trips|show\s*(?:all\s*)?(?:my\s*)?trips|my\s*trips|ketli\s*trips|kitne\s*trips)\b/i.test(lower)) {
    if (trips && trips.length > 0) {
      const tripNames = trips.map(t => t.name).join(', ');
      return {
        reply: `You have ${trips.length} trip${trips.length === 1 ? '' : 's'}: ${tripNames}. Which one would you like to open or add an expense to?`,
        action: { type: 'NAVIGATE', status: 'info_only', navigation: { screen: '/(tabs)' } },
      };
    } else {
      return {
        reply: "You don't have any trips created yet. You can say 'Create Goa trip' to get started.",
        action: null,
      };
    }
  }

  // 4. Balance Inquiry Intent
  if (BALANCE_INTENT.test(lower)) {
    const structuredBalances = buildStructuredBalanceItems({
      balances, trips, tripMembersMap, currentUserId, currentUserPhone, contacts, friendContacts,
      userCurrency: params.userCurrency,
    });
    const hasSummary = Number.isSafeInteger(friendsSummary?.totalOwedToYouPaise) &&
      Number.isSafeInteger(friendsSummary?.totalYouOwePaise);
    const emptySummary = !friendsSummary?.totalOwedToYouPaise && !friendsSummary?.totalYouOwePaise;
    let balReply: string;
    if (structuredBalances.length && (!hasSummary || emptySummary ||
        structuredBalances.some(item => item.id?.startsWith('trip_bal_')))) {
      // During contact loading the totals may be missing or still initialized to zero.
      balReply = personalBalanceReply(structuredBalances);
    } else if (!hasSummary) {
      balReply = 'I can’t verify your balances right now. Please try again once they load.';
    } else {
      const { totalOwedToYouPaise: owed, totalYouOwePaise: owe } = friendsSummary;
      const money = (paise: number) => formatCurrencyAmount(paise, params.userCurrency);
      if (owed > 0 && owe > 0) {
        balReply = `You are owed ${money(owed)} across friends, and you owe ${money(owe)}.`;
      } else if (owed > 0) {
        balReply = `Friends owe you a total of ${money(owed)}.`;
      } else if (owe > 0) {
        balReply = `You owe a total of ${money(owe)} to friends.`;
      } else {
        balReply = 'All your balances are currently settled!';
      }
    }
    return {
      reply: balReply,
      action: {
        type: 'CHECK_BALANCES',
        status: 'info_only',
        balances: structuredBalances,
      },
    };
  }

  // 4.1 Settle Up Intent (e.g. "settle with Rohan", "settle up with Khushi", "Rohan ka hisaab clear karo")
  if (/\b(settle|clear\s*dues|hisaab\s*clear)\b/i.test(lower)) {
    let matchedMember: any = null;
    let targetTrip: any = null;
    for (const [tId, mems] of Object.entries(tripMembersMap)) {
      const found = (mems || []).find(m => matchesContactName(lower, m.display_name));
      if (found) {
        matchedMember = found;
        targetTrip = trips.find(t => t.id === tId);
        break;
      }
    }
    if (!matchedMember) {
      const foundContact = contacts.find(c => matchesContactName(lower, c.name));
      if (foundContact) {
        const tr = trips.find(t => matchesContactName(foundContact.name, t.name.replace(/^split with\s+/i, '')));
        matchedMember = { id: foundContact.id, display_name: foundContact.name };
        targetTrip = tr || trips[0];
      }
    }
    if (matchedMember && targetTrip) {
      const tripMembers = tripMembersMap[targetTrip.id] || [];
      const myMember = tripMembers.find(
        m =>
          (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) ||
          (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) ||
          (m.display_name && m.display_name.toLowerCase().includes('you'))
      ) || tripMembers[0];
      const parsedAmt = parseSpokenAmount(clean);
      const amtRupees = parsedAmt.amountRupees || '0';
      const amtPaise = parsedAmt.amountPaise || 0;
      return {
        reply: amtPaise > 0
          ? `Settling ₹${amtRupees} with ${matchedMember.display_name}. Choose UPI or Cash below.`
          : `Settle up with ${matchedMember.display_name}. Choose UPI or Cash below.`,
        action: {
          type: 'SETTLE_UP',
          status: 'pending_confirmation',
          settle: {
            tripId: targetTrip.id,
            fromMemberId: myMember?.id || '',
            toMemberId: matchedMember.id,
            amountPaise: amtPaise,
            amountRupees: amtRupees,
            toMemberName: matchedMember.display_name,
          },
        },
      };
    }
  }

  // 4. Delete Expense Intent
  if (/\b(remove|delete|cancel|erase|drop|hatao|hata\s*do|nikal\s*do|nikalo|delete\s*karo|kadhi\s*nakho)\b/i.test(lower)) {
    let matched = recentExpenses.find(
      e => e.description && lower.includes(e.description.toLowerCase())
    );
    if (!matched && (lower.includes('petrol') || lower.includes('fuel'))) {
      matched = recentExpenses.find(
        e => e.category === 'Fuel' || (e.description && e.description.toLowerCase().includes('petrol'))
      );
    }
    if (!matched && (lower.includes('food') || lower.includes('dinner') || lower.includes('lunch') || lower.includes('coffee') || lower.includes('chai'))) {
      matched = recentExpenses.find(
        e => e.category === 'Food' || (e.description && /dinner|lunch|food|coffee|chai/i.test(e.description))
      );
    }
    if (!matched && (lower.includes('last') || lower.includes('latest') || lower.includes('recent') || lower.includes('expense') || lower.includes('kharcha'))) {
      matched = recentExpenses[0];
    }

    if (matched) {
      return {
        reply: `I have removed the ₹${matched.amountRupees} ${matched.description} expense from ${matched.tripName}.`,
        action: {
          type: 'DELETE_EXPENSE',
          status: 'confirmed',
          deleteExpense: {
            tripId: matched.tripId,
            tripName: matched.tripName,
            expenseId: matched.id,
            description: matched.description,
            amountRupees: matched.amountRupees,
            amountPaise: matched.amountPaise,
          },
        },
      };
    } else {
      return {
        reply: "I couldn't find that expense in your recent expenses to remove.",
        action: null,
      };
    }
  }

  // 5. Check 1-on-1 Contact Split / Ambiguous Contact BEFORE generic trips[0] fallback
  const parsed = parseVoiceExpense(clean, trips as any, currentUserId, currentUserPhone, tripMembersMap as any);
  const mentionsTrip = /\btrip\b/i.test(lower);
  const activeTrip = trips.find(t => t.id === activeTripId);
  const fallbackContactQuery = extractTargetContactQuery(clean);
  const activeGroupTrip =
    parsed.matchedTrip ||
    (activeTrip && activeTrip.trip_type !== 'friend_split' && !activeTrip.name.toLowerCase().startsWith('split with ')
      ? activeTrip
      : null);
  const activeGroupMembers = activeGroupTrip && tripMembersMap ? tripMembersMap[activeGroupTrip.id] || [] : [];
  const matchedActiveMember =
    fallbackContactQuery && activeGroupMembers.some(m => matchesContactName(fallbackContactQuery, m.display_name));

  if (
    !parsed.matchedTrip &&
    !mentionsTrip &&
    !matchedActiveMember &&
    (/\b(split\s*with|contact\s*split|friend\s*split|sathe|ke\s*saath|ke\s*sath|named|called)\b/i.test(lower) ||
      Boolean(fallbackContactQuery))
  ) {
    const queryStr = fallbackContactQuery || lower;
    const matches = fallbackContactQuery ? findContactCandidates(fallbackContactQuery, contacts, trips as any) : [];
    if (matches.length > 1 && fallbackContactQuery) {
      return buildContactChoiceTurn({
        query: fallbackContactQuery,
        candidates: matches,
        amountRupees: parsed.amountRupees || '0',
        amountPaise: parsed.amountPaise || 0,
        description: parsed.description || 'Expense',
        category: parsed.category || 'General',
        paymentMode: parsed.paymentMode || 'upi',
      });
    }

    let matchedContact: CopilotContactSummary | undefined = matches[0]
      ? { id: matches[0].id, name: matches[0].name, phoneNumber: matches[0].phoneNumber }
      : undefined;
    if (!matchedContact && !fallbackContactQuery) {
      matchedContact = contacts.find(c => c.name && matchesContactName(queryStr, c.name));
    }
    if (!matchedContact && fallbackContactQuery && !CONTACT_NAME_STOPWORDS.test(fallbackContactQuery)) {
      matchedContact = {
        id: '',
        name: fallbackContactQuery
          .split(/\s+/)
          .map(w => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' '),
        phoneNumber: '',
      };
    }

    if (matchedContact) {
      return {
        reply: parsed.amountPaise > 0
          ? `Starting a 1-on-1 split with ${matchedContact.name} for ₹${parsed.amountRupees} (${parsed.description}).`
          : `Starting a 1-on-1 split with ${matchedContact.name}.`,
        action: {
          type: 'START_CONTACT_SPLIT',
          status: 'confirmed',
          contactSplit: {
            contactId: matchedContact.id,
            contactName: matchedContact.name,
            phoneNumber: matchedContact.phoneNumber,
            amountRupees: parsed.amountRupees || '0',
            amountPaise: parsed.amountPaise || 0,
            description: parsed.description || 'Expense',
            category: (parsed.category as any) || 'General',
          },
        },
      };
    }
  }

  // 6. Group / Default Trip Expense Intent with parseVoiceExpense
  const isGroupTripCandidate = parsed.matchedTrip || (activeTrip && activeTrip.trip_type !== 'friend_split' && !activeTrip.name.toLowerCase().startsWith('split with ')) || (trips.length > 0 && mentionsTrip);

  if (parsed.amountPaise > 0 && (isGroupTripCandidate || !/\b(contact\s*split|friend\s*split|split\s*with\s+(?:a\s+)?contact|from\s*(?:my\s*)?contacts?)\b/i.test(lower))) {
    const targetTrip = parsed.matchedTrip || (activeTrip && activeTrip.trip_type !== 'friend_split' ? activeTrip : null) || trips[0];
    if (targetTrip) {
      const tripMembers = tripMembersMap ? tripMembersMap[targetTrip.id] || [] : [];
      const myMember = tripMembers.find(
        m =>
          (currentUserId && (m.user_id === currentUserId || m.profile_id === currentUserId)) ||
          (currentUserPhone && m.phone_number && m.phone_number.includes(currentUserPhone.slice(-8))) ||
          (m.display_name && m.display_name.toLowerCase().includes('you'))
      ) || tripMembers[0];

      const paidBy = parsed.paidByMemberId || myMember?.id || tripMembers[0]?.id || '';
      const participantIds = parsed.selectedParticipantIds.length > 0
        ? parsed.selectedParticipantIds
        : tripMembers.map(m => m.id);

      let reply = `I have added ₹${parsed.amountRupees} for ${parsed.description} to ${targetTrip.name}.`;
      if (!parsed.splitAll && parsed.matchedParticipantNames.length > 0) {
        const otherNames = parsed.matchedParticipantNames.filter(n => !/^(?:you|\(you\))$/i.test(n.trim()));
        if (otherNames.length > 0) {
          reply = `I have added ₹${parsed.amountRupees} for ${parsed.description} to ${targetTrip.name} split with ${otherNames.join(' and ')}.`;
        }
      }

      return {
        reply,
        action: {
          type: 'ADD_EXPENSE',
          status: 'confirmed',
          expense: {
            amountPaise: parsed.amountPaise,
            amountRupees: parsed.amountRupees,
            description: parsed.description,
            category: parsed.category,
            tripId: targetTrip.id,
            tripName: targetTrip.name,
            paidByMemberId: paidBy,
            paidByMemberName: parsed.paidByMemberName || 'You',
            participantMemberIds: participantIds,
            splitAll: parsed.splitAll,
            paymentMode: parsed.paymentMode,
          },
        },
      };
    }
  }

  // 7. General Inquiry / Help
  if (/\b(what\s*can\s*you\s*do|features|help|commands|kya\s*kar\s*sakte)\b/i.test(lower)) {
    return {
      reply: 'I can add expenses, delete past expenses, split with contacts, check who owes what, settle balances, and navigate the app. Try saying "Add 500 for dinner in Goa" or "Who owes me money?".',
      action: null,
    };
  }

  // 8. Greetings, Casual Talk & Courtesies in Fallback
  if (/\b(hello|hi|hey|kem\s*cho|namaste|good\s*morning|good\s*evening|kaise\s*ho)\b/i.test(lower)) {
    return {
      reply: "Hello! I'm your SplitYourTrip Assistant. How can I help you with your trips or expenses today?",
      action: null,
    };
  }
  if (/\b(thank\s*you|thanks|dhanyawad|aabhar|shukriya)\b/i.test(lower)) {
    return {
      reply: "You're very welcome! Let me know if you need any more updates or balance checks.",
      action: null,
    };
  }
  if (/\b(bye|goodbye|see\s*you|alvida|tata)\b/i.test(lower)) {
    return {
      reply: "Goodbye! Have a great trip!",
      action: null,
    };
  }
  if (/\b(how\s*are\s*you|kaisa\s*hai|kem\s*chho)\b/i.test(lower)) {
    return {
      reply: "I'm doing great and ready to help manage your trips and expenses! What would you like to do?",
      action: null,
    };
  }

  // Context-aware fallback confirming what was heard
  return {
    reply: `I heard: "${clean}". You can ask me to add an expense (e.g. "Add ₹500 for lunch in Goa"), check balances ("Who owes me?"), or split with a friend.`,
    action: null,
  };
}

/**
 * Complete Structured Directory of Voice Copilot Features & How Each Command is Recognized
 */
export interface VoiceCommandExample {
  title: string;
  prompt: string;
  language: 'en' | 'hi' | 'gu';
  intent: string;
}

export interface VoiceFeatureCategory {
  id: string;
  category: string;
  icon: string;
  color: string;
  description: string;
  howRecognized: string;
  commands: VoiceCommandExample[];
}

export const VOICE_COPILOT_FEATURE_CATEGORIES: VoiceFeatureCategory[] = [
  {
    id: 'add_expense',
    category: 'Add Expense',
    icon: 'receipt-outline',
    color: '#10B981',
    description: 'Add expenses with custom amounts, participants (all or 50-50), categories, and payers.',
    howRecognized: 'Triggers when user mentions amounts, items/descriptions, or adding costs. Resolves trip, payer, and members.',
    commands: [
      {
        title: 'Dinner for everyone',
        prompt: 'Add 850 rupees for dinner in Goa trip paid by me split with all',
        language: 'en',
        intent: 'Creates an equal split across all trip members.',
      },
      {
        title: '50-50 Split with a person',
        prompt: 'Add 100 rupees for coffee in Goa trip and split with me and Khushi 50-50',
        language: 'en',
        intent: 'Guarantees both speaker and named member are included (50-50 split).',
      },
      {
        title: 'Taxi fare in Hindi',
        prompt: 'Goa trip me 400 rupaye taxi ka kharcha maine bhara sabhi members me baant do',
        language: 'hi',
        intent: 'Converts Hindi spoken numbers & splits among all members.',
      },
      {
        title: 'Lunch in Gujarati',
        prompt: 'Jamvanu 600 rupiya me apya badha vache split kar',
        language: 'gu',
        intent: 'Extracts Gujarati food expense and sets equal split.',
      },
    ],
  },
  {
    id: 'update_expense',
    category: 'Update & Edit Expense',
    icon: 'create-outline',
    color: '#3B82F6',
    description: 'Update the amount, description, category, or participants of any recent or named expense.',
    howRecognized: 'Triggers on keywords like "update", "change", "edit", "modify", "50-50 kar do", "badli ne". Modifies existing store entry.',
    commands: [
      {
        title: 'Change to 50-50 with Khushi',
        prompt: 'Update this expense and split it with me and Khushi, so the amount will be 50-50',
        language: 'en',
        intent: 'Updates participant list to [Speaker, Khushi] and recalculates balances.',
      },
      {
        title: 'Update amount',
        prompt: 'Update my last expense to 500 rupees',
        language: 'en',
        intent: 'Changes amount to ₹500 and updates splits.',
      },
      {
        title: 'Update in Hindi',
        prompt: 'Mera aakhri kharcha update karke Khushi aur mere me 50-50 kar do',
        language: 'hi',
        intent: 'Updates participants to 50-50 in Hindi.',
      },
      {
        title: 'Update in Gujarati',
        prompt: 'Chhello kharch badli ne 50-50 kar do',
        language: 'gu',
        intent: 'Updates recent expense split in Gujarati.',
      },
    ],
  },
  {
    id: 'delete_expense',
    category: 'Delete Expense',
    icon: 'trash-outline',
    color: '#EF4444',
    description: 'Delete or cancel recent or named expenses from a trip with interactive confirmation.',
    howRecognized: 'Triggers on "delete", "remove", "cancel", "hata do", "kadhi nakh". Matches target from recent expenses.',
    commands: [
      {
        title: 'Delete latest expense',
        prompt: 'Delete my last expense',
        language: 'en',
        intent: 'Picks the latest entry, asks confirmation, and removes it upon confirm.',
      },
      {
        title: 'Delete by description',
        prompt: 'Delete the dinner expense from Goa trip',
        language: 'en',
        intent: 'Finds matching "Dinner" expense and deletes it.',
      },
      {
        title: 'Delete in Hindi',
        prompt: 'Mera aakhri kharcha delete karo',
        language: 'hi',
        intent: 'Cancels recent expense in Hindi.',
      },
      {
        title: 'Delete in Gujarati',
        prompt: 'Maro chhello kharch delete kar',
        language: 'gu',
        intent: 'Cancels recent expense in Gujarati.',
      },
    ],
  },
  {
    id: 'contact_split',
    category: 'Contact & Friend Splits',
    icon: 'people-outline',
    color: '#8B5CF6',
    description: 'Search device/saved contacts and start a 1-on-1 split (with or without initial expense).',
    howRecognized: 'Triggers when a person is mentioned with "contact", "friend", "split with [Person]". Searches phone contacts.',
    commands: [
      {
        title: 'Start split with contact',
        prompt: 'Start a split with Rohan from contacts',
        language: 'en',
        intent: 'Locates Rohan in device contacts and creates/opens 1-on-1 split trip.',
      },
      {
        title: 'Add expense with contact',
        prompt: 'Add 500 for lunch with Rohan from contacts',
        language: 'en',
        intent: 'Finds Rohan and immediately records ₹500 lunch split 50-50.',
      },
      {
        title: 'Split with contact in Hindi',
        prompt: 'Contacts me Rohan ke sath split shuru karo',
        language: 'hi',
        intent: 'Finds contact and starts 1-on-1 split in Hindi.',
      },
      {
        title: 'Split with contact in Gujarati',
        prompt: 'Contacts ma Rohan sathe split kar',
        language: 'gu',
        intent: 'Finds contact and starts 1-on-1 split in Gujarati.',
      },
    ],
  },
  {
    id: 'balances_debts',
    category: 'Balances & Debts',
    icon: 'wallet-outline',
    color: '#F59E0B',
    description: 'Check who owes you, how much you owe, pairwise debts, and overall net financial balances.',
    howRecognized: 'Triggers on "who owes", "balance", "debts", "how much do I owe", "kitne lene hai", "hisaab". Queries live balances store.',
    commands: [
      {
        title: 'Who owes me money',
        prompt: 'Who owes me money and what is my total balance?',
        language: 'en',
        intent: 'Summarizes all members who owe the user across trips and friends.',
      },
      {
        title: 'How much do I owe',
        prompt: 'How much do I owe across all trips?',
        language: 'en',
        intent: 'Calculates total pending debts payable by the user.',
      },
      {
        title: 'Balances in Hindi',
        prompt: 'Mujhe kis se kitne paise lene hai?',
        language: 'hi',
        intent: 'Speaks breakdown of who owes the user in Hindi.',
      },
      {
        title: 'Balances in Gujarati',
        prompt: 'Mane kona pase thi ketla rupiya leva na chhe?',
        language: 'gu',
        intent: 'Speaks net owed amounts in Gujarati.',
      },
    ],
  },
  {
    id: 'settle_up',
    category: 'Settle Up',
    icon: 'cash-outline',
    color: '#10B981',
    description: 'Record cash or UPI debt settlements between members.',
    howRecognized: 'Triggers on "settle", "settle up", "clear dues", "chuko kar", "hisaab clear". Emits settlement action.',
    commands: [
      {
        title: 'Settle with a member',
        prompt: 'Settle up with Rohan',
        language: 'en',
        intent: 'Prepares settlement transaction and prompts for confirmation.',
      },
      {
        title: 'Settle in Hindi',
        prompt: 'Rohan ka hisaab clear kar do',
        language: 'hi',
        intent: 'Records debt settlement in Hindi.',
      },
    ],
  },
  {
    id: 'navigation',
    category: 'App Navigation',
    icon: 'compass-outline',
    color: '#6366F1',
    description: 'Navigate to any tab or trip screen directly with voice.',
    howRecognized: 'Triggers on "go to", "open", "show", followed by screen or trip name. Navigates automatically.',
    commands: [
      {
        title: 'Open Analyser',
        prompt: 'Go to analyser tab',
        language: 'en',
        intent: 'Opens the Spending Analyser dashboard.',
      },
      {
        title: 'Open Friends',
        prompt: 'Open friends tab',
        language: 'en',
        intent: 'Navigates to the 1-on-1 Friends & Splits screen.',
      },
      {
        title: 'Open Profile',
        prompt: 'Show my profile settings',
        language: 'en',
        intent: 'Navigates to the Profile & Settings tab.',
      },
      {
        title: 'Open Trip',
        prompt: 'Open Goa trip',
        language: 'en',
        intent: 'Matches the trip by name and navigates to its feed screen.',
      },
    ],
  },
];

/**
 * Quick smart expense phrases in all 3 languages for instant 1-tap speech simulation
 */
export const SMART_VOICE_SUGGESTIONS: Record<
  VoiceLanguage,
  Array<{ label: string; text: string }>
> = {
  auto: [
    { label: '🍕 Dinner ₹850', text: 'Add 850 rupees for dinner in Goa trip paid by me' },
    { label: '👥 50-50 Split', text: 'Add 100 rupees in Goa trip split with me and Khushi 50-50' },
    { label: '✏️ Update 50-50', text: 'Update my last expense to split 50-50 with Khushi' },
    { label: '👥 Split with Rohan', text: 'Start a split with Rohan from contacts' },
    { label: '🗑️ Delete Expense', text: 'Delete my last expense' },
    { label: '💰 Who owes me?', text: 'Who owes me money and what is my total balance?' },
    { label: '🧭 Open Analyser', text: 'Go to analyser tab' },
  ],
  en: [
    { label: '🍕 Dinner ₹850', text: 'Add 850 rupees for dinner in Goa trip paid by me' },
    { label: '👥 50-50 Split', text: 'Add 100 rupees in Goa trip split with me and Khushi 50-50' },
    { label: '✏️ Update 50-50', text: 'Update my last expense to split 50-50 with Khushi' },
    { label: '👥 Split with Rohan', text: 'Start a split with Rohan from contacts' },
    { label: '🗑️ Delete Expense', text: 'Delete my last expense' },
    { label: '💰 Who owes me?', text: 'Who owes me money and what is my total balance?' },
    { label: '🧭 Open Analyser', text: 'Go to analyser tab' },
  ],
  hi: [
    { label: '🍛 खाना ₹750', text: 'Goa trip me 750 rupaye ka khana maine pay kiya sabhi members me split hoga' },
    { label: '👥 50-50 स्प्लिट', text: 'Goa trip me 100 rupaye Khushi aur mere me 50-50 split kar do' },
    { label: '✏️ अपडेट 50-50', text: 'Mera aakhri kharcha update karke Khushi aur mere me 50-50 kar do' },
    { label: '👥 रोहन से स्प्लिट', text: 'Contacts me Rohan ke sath split shuru karo' },
    { label: '🗑️ खर्चे डिलीट', text: 'Mera aakhri kharcha delete karo' },
    { label: '💰 हिसाब बताओ', text: 'Mujhe kis se kitne paise lene hai?' },
    { label: '🧭 एनालाइजर खोलो', text: 'Analyser tab par jao' },
  ],
  gu: [
    { label: '🍽️ જમવાનું ₹600', text: 'Jamvanu 600 rupiya me apya badha vache split kar' },
    { label: '👥 50-50 સ્પ્લિટ', text: 'Goa trip ma 100 rupiya Khushi ane mara vache 50-50 split kar' },
    { label: '✏️ અપડેટ 50-50', text: 'Chhello kharch badli ne 50-50 kar do' },
    { label: '👥 રોહન સાથે સ્પ્લિટ', text: 'Contacts ma Rohan sathe split shuru kar' },
    { label: '🗑️ ખર્ચ ડિલીટ', text: 'Maro chhello kharch delete kar' },
    { label: '💰 હિસાબ જણાવો', text: 'Mane kona pase thi ketla rupiya leva na chhe?' },
    { label: '🧭 એનાલાઈઝર ખોલો', text: 'Analyser tab open kar' },
  ],
};
