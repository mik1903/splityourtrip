import { Trip, TripMember } from '../types/database';

export const normalizePhone = (phone?: string | null): string => {
  if (!phone) return '';
  return phone.replace(/\D/g, '').slice(-10);
};

export interface ParsedVoiceExpense {
  rawTranscript: string;
  matchedTrip: Trip | null;
  amountRupees: string;
  amountPaise: number;
  description: string;
  category: string;
  paidByMemberId: string | null;
  paidByMemberName: string | null;
  splitAll: boolean;
  selectedParticipantIds: string[];
  matchedParticipantNames: string[];
  unmatchedNames: string[];
  confidence: number;
  paymentMode: 'upi' | 'cash' | 'other';
}

const DEVANAGARI_DIGITS: Record<string, string> = {
  // Devanagari numerals
  '\u0966': '0', '\u0967': '1', '\u0968': '2', '\u0969': '3', '\u096A': '4',
  '\u096B': '5', '\u096C': '6', '\u096D': '7', '\u096E': '8', '\u096F': '9',
  // Gujarati numerals
  '\u0AE6': '0', '\u0AE7': '1', '\u0AE8': '2', '\u0AE9': '3', '\u0AEA': '4',
  '\u0AEB': '5', '\u0AEC': '6', '\u0AED': '7', '\u0AEE': '8', '\u0AEF': '9',
};

export function normalizeDigits(str: string): string {
  return str.replace(/[०-९૦-૯]/g, d => DEVANAGARI_DIGITS[d] || d);
}

export function normalizePhonetic(name: string): string {
  if (!name) return '';
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]/g, '')
    // Normalize aspirated consonants common in Indian speech-to-text
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/ch/g, 'c')
    .replace(/jh/g, 'j')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/ph/g, 'f')
    .replace(/bh/g, 'b')
    .replace(/sh/g, 's')
    // Normalize vowels
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/v/g, 'w');
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  return matrix[b.length][a.length];
}

export function cleanContactName(name: string): string {
  if (!name) return '';
  return name
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Emoji}]/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function matchesContactName(spokenName: string, contactName: string): boolean {
  if (!spokenName || !contactName) return false;
  const sClean = cleanContactName(spokenName);
  const cClean = cleanContactName(contactName);
  if (!sClean || !cClean) return false;

  // 1. Exact clean match (e.g. "khushi" === "khushi" from "Khushi ❤️")
  if (sClean === cClean) return true;

  // 2. Full-word token match across multi-word names (e.g. "Khushi" in "Khushi Patel")
  const sWords = sClean.split(/\s+/).filter(Boolean);
  const cWords = cClean.split(/\s+/).filter(Boolean);

  if (cWords.includes(sClean) || sWords.includes(cClean)) return true;
  if (cWords.some(cw => cw === sClean) || sWords.some(sw => sw === cClean)) return true;

  // 3. Phonetic matching on normalized strings
  const sNorm = normalizePhonetic(spokenName);
  const cNorm = normalizePhonetic(contactName);
  if (!sNorm || !cNorm) return false;

  if (sNorm === cNorm) return true;

  // Check phonetic word-level matches (e.g. "kusi" in "kusi patel")
  const cNormWords = cWords.map(w => normalizePhonetic(w)).filter(Boolean);
  const sNormWords = sWords.map(w => normalizePhonetic(w)).filter(Boolean);

  if (cNormWords.includes(sNorm) || sNormWords.includes(cNorm)) return true;

  // Levenshtein distance check ONLY for words of similar length (difference at most 1 in length)
  // and having the same ending vowel structure, NOT for root truncations (like "khush" vs "khushi")!
  if (sNorm.length >= 4 && cNorm.length >= 4 && Math.abs(sNorm.length - cNorm.length) <= 1) {
    const sEndsWithVowel = /[aeiou]$/.test(sNorm);
    const cEndsWithVowel = /[aeiou]$/.test(cNorm);
    if (sEndsWithVowel === cEndsWithVowel) {
      const dist = levenshteinDistance(sNorm, cNorm);
      if (dist <= 1) return true;
    }
  }

  return false;
}

const SPECIFIC_CATEGORIES: Record<string, string[]> = {
  Food: [
    'food', 'dinner', 'lunch', 'breakfast', 'snack', 'snacks', 'coffee', 'tea', 'cafe',
    'restaurant', 'drinks', 'drink', 'beer', 'alcohol', 'bar', 'pub', 'club', 'wine',
    'burger', 'pizza', 'meal', 'zomato', 'swiggy', 'ice cream', 'dessert', 'dhaba',
    'khana', 'bhojan', 'chai', 'cha', 'nashta', 'nasto', 'jamvanu', 'mithai', 'dawat',
    'biryani', 'roti', 'rotli', 'sabzi', 'shak', 'shaak', 'thali', 'samosa', 'vadapav',
    'dosa', 'pav bhaji', 'momos', 'maggi', 'bakery', 'cake', 'pastry', 'cold drink',
    'juice', 'bisleri', 'water bottle', 'eatclub', 'magicpin',
    // Hindi Devanagari
    'खाना', 'भोजन', 'चाय', 'नाश्ता', 'कॉफी', 'डिनर', 'लंच', 'पानी', 'समोसा', 'रोटी',
    // Gujarati script
    'જમવાનું', 'ખાવાનું', 'ચા', 'નાસ્તો', 'કોફી', 'દિન્નર', 'લંચ', 'શાક', 'રોટલી',
  ],
  Stay: [
    'hotel', 'stay', 'room', 'resort', 'airbnb', 'hostel', 'villa', 'lodge', 'accommodation',
    'booking', 'checkout', 'check in', 'check out', 'kamra', 'kamro', 'rokan', 'dharamshala',
    'oyo', 'homestay', 'cottage', 'tent', 'camping', 'zostel', 'gostops', 'dorm',
    // Hindi & Gujarati
    'होटल', 'कमरा', 'रूम', 'रिसोर्ट', 'હોટલ', 'રૂમ', 'રિસોર્ટ', 'રોકાણ',
  ],
  Fuel: [
    'fuel', 'petrol', 'diesel', 'cng', 'gas', 'toll', 'toll tax', 'parking', 'fastag',
    'pump', 'petrol pump', 'gaadi', 'gadi', 'car wash', 'puncture', 'air',
    // Hindi & Gujarati
    'पेट्रोल', 'डीजल', 'टोल', 'गाड़ी', 'पंप', 'પેટ્રોલ', 'ડીઝલ', 'ટોલ', 'ગાડી',
  ],
  Tickets: [
    'ticket', 'tickets', 'flight', 'train', 'bus', 'metro', 'entry', 'entry fee', 'monument',
    'show', 'movie', 'cinema', 'pvr', 'inox', 'pass', 'safari', 'museum', 'ferry', 'cruise',
    'boat', 'shikara', 'cab', 'taxi', 'uber', 'ola', 'rapido', 'indrive', 'auto', 'rickshaw',
    'riksha', 'tuk tuk', 'bhada', 'bhadu', 'kiraya', 'waterpark', 'amusement park',
    'trekking', 'rafting', 'scuba', 'parasailing',
    // Hindi & Gujarati
    'टिकट', 'ट्रेन', 'फ्लाइट', 'बस', 'टैक्सी', 'ऑटो', 'किराया', 'भाड़ा', 'સિનેમા', 'ટિકિટ', 'ટ્રેન', 'ફ્લાઇટ', 'બસ', 'ભાડું',
  ],
  Groceries: [
    'groceries', 'grocery', 'supermarket', 'mart', 'kirana', 'vegetables', 'fruits', 'milk',
    'water', 'provisions', 'ration', 'dmart', 'blinkit', 'zepto', 'instamart', 'bigbasket',
    'doodh', 'dudh', 'shaak', 'shak', 'kariyana', 'paneer', 'dahi', 'curd', 'bread', 'butter',
    'दूध', 'फल', 'सब्जी', 'કિરાણા', 'દૂધ', 'ફળ', 'શાકભાજી',
  ],
  Entertainment: [
    'entertainment', 'bowling', 'arcade', 'gaming', 'snooker', 'pool', 'turf', 'cricket',
    'concert', 'live show', 'event', 'clubbing', 'party', 'activity', 'activities',
    'पार्टी', 'મનોરંજન', 'પાર્ટી',
  ],
  Shopping: [
    'shopping', 'gift', 'gifts', 'souvenir', 'souvenirs', 'clothes', 'dress', 'tshirt',
    't-shirt', 't shirt', 'shirt', 'shirts', 'clothing', 'cloth', 'top', 'pant', 'pants',
    'jeans', 'trousers', 'shoes', 'footwear', 'sunglasses', 'bazaar', 'market', 'handicrafts',
    'jacket', 'hoodie', 'kurta', 'saree',
    'कपड़े', 'खरीदारी', 'શોપિંગ', 'કપડાં', 'ટીશર્ટ', 'શર્ટ',
  ],
  Medical: [
    'medical', 'medicine', 'medicines', 'pharmacy', 'chemist', 'doctor', 'clinic',
    'hospital', 'first aid', 'tablet', 'syrup', 'bandage',
    'दवा', 'दवाई', 'ડોક્ટર', 'દવાઓ',
  ],
};

const GENERAL_KEYWORDS = [
  'tip', 'misc', 'general',
  'bill', 'expense', 'kharch', 'kharcha', 'hisab', 'payment', 'charge', 'chukaavani',
  'खर्च', 'खर्चा', 'बिल', 'પેમેન્ટ', 'ખર્ચ', 'બિલ',
];

const NUMBER_WORDS: Record<string, number> = {
  // English
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100, thousand: 1000, lakh: 100000, crore: 10000000,

  // Hindi & Hinglish
  ek: 1, do: 2, teen: 3, chaar: 4, char: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8,
  ath: 8, nau: 9, nav: 9, das: 10, dus: 10, gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15,
  solah: 16, satrah: 17, atharah: 18, unnis: 19, bees: 20, bis: 20, ikkis: 21, baais: 22, teis: 23,
  chaubis: 24, pachis: 25, pacchis: 25, chhabis: 26, sattais: 27, atthais: 28, untees: 29, tees: 30,
  chaalis: 40, chalis: 40, pachaas: 50, pachas: 50, saath: 60, sath: 60, sattar: 70, assi: 80,
  nabbe: 90, sau: 100, so: 100, hazar: 1000, hazaar: 1000,
  एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, सात: 7, आठ: 8, नौ: 9, दस: 10,
  ग्यारह: 11, बारह: 12, तेरह: 13, चौदह: 14, पंद्रह: 15, पन्द्रह: 15, सोलह: 16, सत्रह: 17,
  अठारह: 18, उन्नीस: 19, बीस: 20, तीस: 30, चालीस: 40, पचास: 50, साठ: 60, सत्तर: 70,
  अस्सी: 80, नब्बे: 90, सौ: 100, हजार: 1000, हज़ार: 1000, लाख: 100000, करोड़: 10000000,

  // Gujarati
  be: 2, tran: 3, chha: 6, sat: 7, agiyar: 11, bar: 12, ter: 13, chaud: 14, pandar: 15, sol: 16,
  vees: 20, vis: 20, trees: 30, tris: 30, hajar: 1000,
  એક: 1, બે: 2, ત્રણ: 3, ચાર: 4, પાંચ: 5, છ: 6, સાત: 7, આઠ: 8, નવ: 9, દસ: 10,
  અગિયાર: 11, બાર: 12, તેર: 13, ચૌદ: 14, પંદર: 15, સોળ: 16, સત્તર: 17, અઢાર: 18,
  ઓગણીસ: 19, વીસ: 20, ત્રીસ: 30, ચાલીસ: 40, પચાસ: 50, સાઠ: 60, સિત્તેર: 70,
  એંસી: 80, નેવું: 90, સો: 100, હજાર: 1000, લાખ: 100000, કરોડ: 10000000,
};

/**
 * Normalizes text while preserving Unicode letters, marks, and numbers
 */
export function cleanText(str: string): string {
  const norm = normalizeDigits(str || '');
  return norm
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const GENERIC_TRIP_WORDS = new Set([
  'trip', 'travel', 'journey', 'holiday', 'vacation', 'tour', 'group',
  'split', 'with', 'for', 'in', 'at', 'to', 'a', 'an', 'the', 'of', 'and', 'or', 'by', 'on', 'my', 'our'
]);

/** Match a trip by its full name or distinctive name tokens, without selecting an unrelated first trip. */
export function matchVoiceTrip<T extends { id: string; name: string }>(
  text: string,
  trips: T[]
): { trip: T | null; ambiguous: boolean } {
  const normalizedText = cleanText(text).toLowerCase();
  const textTokens = new Set(normalizedText.split(/\s+/).filter(Boolean));
  let bestScore = 0;
  let bestTrips: T[] = [];

  for (const trip of trips) {
    if (!trip?.name) continue;
    const normalizedName = cleanText(trip.name).toLowerCase();
    const tokens = normalizedName.split(/\s+/).filter(token => token && !GENERIC_TRIP_WORDS.has(token));
    if (tokens.length === 0) continue;

    const phraseMatch = ` ${normalizedText} `.includes(` ${normalizedName} `);
    const matchedTokens = tokens.filter(token => {
      if (textTokens.has(token)) return true;
      for (const tToken of textTokens) {
        if (matchesContactName(tToken, token)) return true;
      }
      return false;
    }).length;
    const score = phraseMatch
      ? 10000 + tokens.length + normalizedName.length / 1000
      : matchedTokens > 0
      ? matchedTokens * 100 + matchedTokens / tokens.length
      : 0;
    if (score > bestScore) {
      bestScore = score;
      bestTrips = [trip];
    } else if (score > 0 && score === bestScore && !bestTrips.some(candidate => candidate.id === trip.id)) {
      bestTrips.push(trip);
    }
  }

  return { trip: bestTrips.length === 1 ? bestTrips[0] : null, ambiguous: bestTrips.length > 1 };
}

/**
 * Extracts numeric amount in rupees from spoken text (digits, currency symbols, and multilingual phrases)
 */
export function parseSpokenAmount(text: string): { amountRupees: string; amountPaise: number } {
  const norm = normalizeDigits(text || '');
  // Clean commas in numbers like 1,500 -> 1500
  const clean = norm.replace(/(\d),(\d)/g, '$1$2');

  // 1. Currency patterns with numbers (e.g. ₹500, 500 rupees, 500 rupaye, 500 rupiya, 500 रुपये, 500 રૂપિયા)
  const currencyPatterns = [
    /(?:(?:rs\.?|rupees|rupaye|rupiya|rupya|inr|₹|bucks|रुपये|रुपया|रुपए|रु|રૂપિયા|રૂપિયાનું|રૂપિયો|રુપિયા)\s*)(\d+(?:\.\d{1,2})?)/i,
    /(\d+(?:\.\d{1,2})?)\s*(?:rs\.?|rupees|rupaye|rupiya|rupya|inr|₹|bucks|\/-|रुपये|रुपया|रुपए|रु|રૂપિયા|રૂપિયાનું|રૂપિયો|રુપિયા)/i,
    /(?:of|for|amount|worth|cost|kharch|kharcha|bhav|nu|no|ka|ki|ke|का|की|के|નું|નો)\s*(?:rs\.?|rupees|rupaye|rupiya|inr|₹|रुपये|રૂપિયા)?\s*(\d+(?:\.\d{1,2})?)/i,
  ];

  for (const pattern of currencyPatterns) {
    const match = clean.match(pattern);
    if (match && match[1]) {
      const num = parseFloat(match[1]);
      if (!isNaN(num) && num > 0) {
        return {
          amountRupees: match[1],
          amountPaise: Math.round(num * 100),
        };
      }
    }
  }

  // 2. Abbreviated numbers (e.g. 1.5k, 2k)
  const kMatch = clean.match(/\b(\d+(?:\.\d{1,2})?)\s*k\b/i);
  if (kMatch && kMatch[1]) {
    const kNum = parseFloat(kMatch[1]) * 1000;
    if (!isNaN(kNum) && kNum > 0) {
      return {
        amountRupees: kNum.toString(),
        amountPaise: Math.round(kNum * 100),
      };
    }
  }

  // 3. Indian colloquial compound phrases (dedh sau = 150, dhai sau = 250, etc.)
  const cleanLower = clean.toLowerCase();
  if (/\b(?:sawa|sava)\s+(?:sau|so|hundred)\b/.test(cleanLower)) {
    return { amountRupees: '125', amountPaise: 12500 };
  }
  if (/\b(?:dedh|dodh)\s+(?:sau|so|hundred)\b/.test(cleanLower)) {
    return { amountRupees: '150', amountPaise: 15000 };
  }
  if (/\b(?:dhai|adi)\s+(?:sau|so|hundred)\b/.test(cleanLower)) {
    return { amountRupees: '250', amountPaise: 25000 };
  }
  if (/\b(?:dedh|dodh)\s+(?:hazar|hazaar|hajar|thousand)\b/.test(cleanLower)) {
    return { amountRupees: '1500', amountPaise: 150000 };
  }
  if (/\b(?:dhai|adi)\s+(?:hazar|hazaar|hajar|thousand)\b/.test(cleanLower)) {
    return { amountRupees: '2500', amountPaise: 250000 };
  }
  if (/\bpaune\s+teen\s+(?:sau|so|hundred)\b/.test(cleanLower)) {
    return { amountRupees: '275', amountPaise: 27500 };
  }

  // 4. Standalone digits (e.g. "Dinner 500", "500 Petrol", "Cafe 250", "Chai 40")
  const allNumberMatches = Array.from(clean.matchAll(/\b(\d+(?:\.\d{1,2})?)\b/g));
  if (allNumberMatches.length > 0) {
    // Filter out obvious years (2024 to 2035) unless it is the only number
    const nonYearMatch = allNumberMatches.find(m => {
      const n = parseFloat(m[1]);
      return n > 0 && (n < 2020 || n > 2035);
    });

    const chosenMatch = nonYearMatch || allNumberMatches[0];
    if (chosenMatch && chosenMatch[1]) {
      const num = parseFloat(chosenMatch[1]);
      if (!isNaN(num) && num > 0) {
        return {
          amountRupees: chosenMatch[1],
          amountPaise: Math.round(num * 100),
        };
      }
    }
  }

  // 5. Spoken cardinal numbers ("one hundred and fifty", "do hazaar paanch sau").
  const words = cleanLower.split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    if (NUMBER_WORDS[words[i]] === undefined) continue;

    let total = 0;
    let group = 0;
    let consumed = false;
    for (let j = i; j < words.length; j++) {
      const token = words[j];
      if (token === 'and' && consumed && NUMBER_WORDS[words[j + 1]] !== undefined) continue;

      const value = NUMBER_WORDS[token];
      if (value === undefined) break;
      consumed = true;

      if (value === 100) {
        group = Math.max(1, group) * 100;
      } else if (value >= 1000) {
        total += Math.max(1, group) * value;
        group = 0;
      } else {
        group += value;
      }
    }

    const amount = total + group;
    if (consumed && amount > 0) {
      return {
        amountRupees: amount.toString(),
        amountPaise: Math.round(amount * 100),
      };
    }
  }

  return { amountRupees: '', amountPaise: 0 };
}

/**
 * Cleans an extracted expense description candidate by removing trailing
 * connectors, split clauses, prepositions, and trip references.
 */
function cleanExtractedDescription(raw: string, tripName?: string): string {
  if (!raw) return '';
  let candidate = raw.trim();

  // Strip trailing conjunctions, split phrases, prepositions, or payment indicators
  candidate = candidate.replace(
    /\s+(?:and\s+)?(?:split|splited|splitting|divide|divided|dividing|share|shared|sharing|baant|baanto|baato|vaho|vacho|between|among|except|excluding|equally|with|in|at|on|using|by|paid\s+by|ke\s*saath|ke\s*sath|sathe|from|via).*$/i,
    ''
  ).trim();

  // Strip trailing dangling prepositions/conjunctions
  candidate = candidate.replace(/\s+(?:and|or|for|of|to|in|at|on|with|by|via)$/i, '').trim();

  // Strip trip name if it was attached
  if (tripName && tripName.trim()) {
    const escapedTrip = tripName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    candidate = candidate.replace(new RegExp(`\\b(?:in\\s+|at\\s+)?${escapedTrip}(?:\\s+trip|\\s+tour)?\\b`, 'i'), '').trim();
  }

  // Reject generic words like 'expense', 'bill', 'kharch', 'kharcha', 'hisab', 'payment'
  if (/^(?:an?\s+)?(?:expense|bill|kharch|kharcha|hisab|payment|cost)$/i.test(candidate)) {
    return '';
  }

  if (candidate.length < 2) return '';
  return candidate.charAt(0).toUpperCase() + candidate.slice(1);
}

const PAYER_PHRASES: Array<{ words: string[]; nameFollows: boolean }> = [
  { words: ['paid', 'by'], nameFollows: true },
  { words: ['ne', 'pay', 'kiya'], nameFollows: false },
  { words: ['ne', 'diya'], nameFollows: false },
  { words: ['e', 'apya'], nameFollows: false },
  { words: ['e', 'pay', 'karyu'], nameFollows: false },
  { words: ['ने', 'दिया'], nameFollows: false },
  { words: ['એ', 'આપ્યા'], nameFollows: false },
];

/**
 * Finds the member named in a payer phrase such as "paid by Ravi" or "Ravi ne diya".
 * Also returns the text without that phrase, because paying does not make someone a split participant.
 */
function findNamedPayer(cleanLower: string, members: TripMember[]): { member: TripMember; splitText: string } | null {
  const words = cleanLower.split(' ');
  const fullName = (m: TripMember) => cleanText(m.display_name).toLowerCase();
  const hasNameWord = (m: TripMember, word: string) => fullName(m).split(' ').includes(word);

  for (const phrase of PAYER_PHRASES) {
    for (let start = 0; start < words.length; start++) {
      if (!phrase.words.every((word, offset) => words[start + offset] === word)) continue;

      const step = phrase.nameFollows ? 1 : -1;
      let nameEnd = phrase.nameFollows ? start + phrase.words.length : start - 1;
      const nameStart = nameEnd;
      const spoken = words[nameStart];
      if (!spoken || spoken.length < 2) continue;

      const exact = members.filter(m => hasNameWord(m, spoken));
      let candidates = exact.length > 0 ? exact : members.filter(m => matchesContactName(spoken, m.display_name));

      // Take in the rest of a multi-word name ("Ravi Sharma") while it still fits a candidate.
      while (candidates.length > 0) {
        const nextWord = words[nameEnd + step];
        const narrowed = nextWord ? candidates.filter(m => hasNameWord(m, nextWord)) : [];
        if (narrowed.length === 0) break;
        candidates = narrowed;
        nameEnd += step;
      }

      const from = Math.min(start, nameEnd);
      const to = Math.max(start + phrase.words.length - 1, nameEnd);
      const spokenName = words.slice(Math.min(nameStart, nameEnd), Math.max(nameStart, nameEnd) + 1).join(' ');
      const member = candidates.length === 1 ? candidates[0] : candidates.find(m => fullName(m) === spokenName);
      if (member) {
        return { member, splitText: [...words.slice(0, from), ...words.slice(to + 1)].join(' ') };
      }
    }
  }
  return null;
}

/**
 * Parses spoken voice text in English, Hindi, Gujarati, or Hinglish
 * and extracts expense details matching active trips and members.
 */
export function parseVoiceExpense(
  transcript: string,
  trips: Trip[],
  currentUserId?: string,
  currentUserPhone?: string | null,
  tripMembersMap?: Record<string, TripMember[]>
): ParsedVoiceExpense {
  const clean = cleanText(transcript);
  const cleanLower = clean.toLowerCase();

  // 1. MATCH TRIP
  const tripMatch = matchVoiceTrip(clean, trips);
  const matchedTrip: Trip | null = tripMatch.trip;

  // Fetch members of the matched trip
  const tripMembers: TripMember[] =
    matchedTrip && tripMembersMap ? tripMembersMap[matchedTrip.id] || [] : [];

  const currentMember =
    tripMembers.find(m => {
      if (currentUserId && (m.profile_id === currentUserId || m.user_id === currentUserId)) return true;
      if (currentUserPhone && m.phone_number && normalizePhone(currentUserPhone) === normalizePhone(m.phone_number))
        return true;
      const nameLower = m.display_name.toLowerCase();
      return nameLower === 'you' || nameLower.endsWith('(you)');
    }) ||
    tripMembers[0] ||
    null;

  // 2. MATCH AMOUNT
  const { amountRupees, amountPaise } = parseSpokenAmount(transcript);

  // 3. MATCH PAYER ("paid by me", "maine pay kiya", "me apya", "मैंने दिया", "મેં ચૂકવ્યા")
  let paidByMemberId: string | null = currentMember ? currentMember.id : null;
  let paidByMemberName: string | null = currentMember ? 'You' : null;

  const namedPayer = findNamedPayer(cleanLower, tripMembers);
  const isPaidByMe =
    // English
    cleanLower.includes('paid by me') ||
    cleanLower.includes('i paid') ||
    cleanLower.includes('paid by myself') ||
    cleanLower.includes('my bill') ||
    cleanLower.includes('by me') ||
    cleanLower.includes('my treat') ||
    cleanLower.includes('spent by me') ||
    cleanLower.includes('on my upi') ||
    // Hindi & Hinglish
    cleanLower.includes('maine pay kiya') ||
    cleanLower.includes('maine diya') ||
    cleanLower.includes('maine bhara') ||
    cleanLower.includes('mene diya') ||
    cleanLower.includes('humne diya') ||
    cleanLower.includes('humne pay kiya') ||
    cleanLower.includes('mera kharcha') ||
    clean.includes('मैंने दिया') ||
    clean.includes('मैंने पे किया') ||
    clean.includes('मैंने भरा') ||
    clean.includes('मेरी तरफ से') ||
    // Gujarati
    cleanLower.includes('me chukvya') ||
    cleanLower.includes('me apya') ||
    cleanLower.includes('me pay karyu') ||
    cleanLower.includes('me kharch karyo') ||
    clean.includes('મેં ચૂકવ્યા') ||
    clean.includes('મેં આપ્યા') ||
    clean.includes('મેં પે કર્યું') ||
    clean.includes('મારા તરફથી');

  if (namedPayer) {
    paidByMemberId = namedPayer.member.id;
    paidByMemberName = namedPayer.member.display_name;
  } else if (isPaidByMe && currentMember) {
    paidByMemberId = currentMember.id;
    paidByMemberName = 'You';
  }

  // 4. MATCH SPLIT PARTICIPANTS
  const explicitSplitAll =
    cleanLower.includes('all the members') ||
    cleanLower.includes('all members') ||
    cleanLower.includes('everyone') ||
    cleanLower.includes('split with all') ||
    cleanLower.includes('split all') ||
    cleanLower.includes('among all') ||
    cleanLower.includes('sab members') ||
    cleanLower.includes('sabhi members') ||
    cleanLower.includes('sab log') ||
    cleanLower.includes('sabme baant') ||
    cleanLower.includes('sab me') ||
    cleanLower.includes('badha member') ||
    cleanLower.includes('badha ma') ||
    cleanLower.includes('badha vache') ||
    clean.includes('सब में') ||
    clean.includes('सभी में') ||
    clean.includes('सब लोग') ||
    clean.includes('બધા માં') ||
    clean.includes('બધા વચ્ચે');

  // The payer joins the split only if named outside the payer phrase, or if the split names
  // nobody else and points back to them ("paid by Ravi, split with me").
  const splitText = namedPayer ? namedPayer.splitText : cleanLower;
  const splitsWithPayer =
    namedPayer !== null &&
    /\b(?:(?:with|between|among)\s+(?:just\s+|only\s+|both\s+)?(?:me|myself|him|her|them|us)|mere\s+(?:saath|sath))\b/i.test(splitText);

  // Check if user specified an exception clause (e.g. "split with all except Rahul", "everyone except Amit")
  const exceptMatch = splitText.match(/\b(?:except|excluding|chhodine|chodke|ko\s+chodkar|without)\s+([a-z0-9\s,and&]+)/i);
  const excludedText = exceptMatch && exceptMatch[1] ? exceptMatch[1].toLowerCase() : '';

  // Check if specific member names or target partners are mentioned in split context
  const hasSpecificSplitPhrase = /\b(?:split\s*(?:equally\s*)?(?:with|between|among)|between\s+[a-z0-9\s,and]+|among\s+[a-z0-9\s,and]+|with\s+[a-z0-9\s,and]+|ke\s*saath|ke\s*sath|sathe)\b/i.test(cleanLower);

  const matchedSpecificMembers: TripMember[] = [];
  const excludedMemberIds = new Set<string>();

  for (const m of tripMembers) {
    const mNormalized = cleanText(m.display_name).toLowerCase().replace(/\s*\(you\)\s*/, '');
    const firstName = mNormalized.split(' ')[0];

    // Check if this member is explicitly excluded (e.g. "except Rahul")
    if (excludedText && (
      (firstName.length >= 2 && excludedText.includes(firstName)) ||
      excludedText.split(/\s+/).some(w => w.length >= 2 && matchesContactName(w, mNormalized))
    )) {
      excludedMemberIds.add(m.id);
      continue;
    }

    // Check if this member is mentioned in the prompt
    const matchesMember =
      (firstName.length >= 2 && splitText.includes(firstName)) ||
      splitText.split(/\s+/).some(word => word.length >= 2 && matchesContactName(word, mNormalized));

    if (matchesMember) {
      matchedSpecificMembers.push(m);
    }
  }
  if (namedPayer && splitsWithPayer && matchedSpecificMembers.length === 0) {
    matchedSpecificMembers.push(namedPayer.member);
  }

  const selectedParticipantIds: string[] = [];
  const matchedParticipantNames: string[] = [];
  let splitAll = false;

  if (explicitSplitAll && excludedMemberIds.size === 0) {
    // Explicit split all with no exceptions
    splitAll = true;
    tripMembers.forEach(m => {
      selectedParticipantIds.push(m.id);
      matchedParticipantNames.push(m.display_name);
    });
  } else if (explicitSplitAll && excludedMemberIds.size > 0) {
    // Split all except named members
    splitAll = false;
    tripMembers.forEach(m => {
      if (!excludedMemberIds.has(m.id)) {
        selectedParticipantIds.push(m.id);
        matchedParticipantNames.push(m.display_name);
      }
    });
  } else if (matchedSpecificMembers.length > 0) {
    // Specific members mentioned (e.g. "split with Rahul and Amit", "between me and Rohan")
    splitAll = false;
    matchedSpecificMembers.forEach(m => {
      if (!selectedParticipantIds.includes(m.id)) {
        selectedParticipantIds.push(m.id);
        matchedParticipantNames.push(m.display_name);
      }
    });

    // Check if current user (Speaker) should be included:
    // Included unless user explicitly specified "without me" or "only [others]"
    const withoutMe = /\b(without\s+me|only\s+[a-z0-9\s,and]+|bina\s+mere|mere\s+bina|bina\s+mujhe)\b/i.test(cleanLower);
    if (!withoutMe && currentMember && !selectedParticipantIds.includes(currentMember.id)) {
      selectedParticipantIds.unshift(currentMember.id);
      matchedParticipantNames.unshift(currentMember.display_name || 'You');
    }
  } else if (cleanLower.includes('equally') && !hasSpecificSplitPhrase) {
    // Standalone "equally" without specific names defaults to all
    splitAll = true;
    tripMembers.forEach(m => {
      selectedParticipantIds.push(m.id);
      matchedParticipantNames.push(m.display_name);
    });
  } else {
    // Default fallback: split among all members of the trip
    splitAll = true;
    tripMembers.forEach(m => {
      selectedParticipantIds.push(m.id);
      matchedParticipantNames.push(m.display_name);
    });
  }

  // 5. MATCH CATEGORY & DESCRIPTION
  let category = 'General';
  let description = '';

  const FOR_DELIMITERS = /(?:\s+(?:and\s+)?(?:split|splited|splitting|divide|divided|dividing|share|shared|sharing|baant|baanto|baato|vaho|vacho|between|among|except|excluding|equally|with|in|at|on|using|by|paid\s+by|ke\s*saath|ke\s*sath|sathe|from|via)|\s*$)/i;

  // Extract explicit item description phrases:
  // e.g. "for a t-shirt with Kushi", "for coffee in Goa", "of 990 for lunch", "for dinner and split with Rahul"
  const forMatch = clean.match(new RegExp(`\\b(?:for|ke\\s*liye|maate|mate)\\s+(?:an?\\s+|the\\s+)?([a-z0-9\\s'-]+?)${FOR_DELIMITERS.source}`, 'i'));
  if (forMatch && forMatch[1]) {
    const candidate = cleanExtractedDescription(forMatch[1], matchedTrip?.name);
    if (candidate) {
      description = candidate;
    }
  }

  if (!description) {
    const ofForMatch = clean.match(new RegExp(`(?:of|worth)\\s+(?:₹|rs\\.?|inr)?\\s*\\d+\\s+for\\s+(?:an?\\s+|the\\s+)?([a-z0-9\\s'-]+?)${FOR_DELIMITERS.source}`, 'i'));
    if (ofForMatch && ofForMatch[1]) {
      const candidate = cleanExtractedDescription(ofForMatch[1], matchedTrip?.name);
      if (candidate) {
        description = candidate;
      }
    }
  }

  const matchesKeyword = (text: string, textLower: string, kw: string): boolean => {
    const kwLower = kw.toLowerCase();
    if (/^[a-z0-9\s-]+$/i.test(kw)) {
      const escaped = kwLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`(?:^|[^a-z0-9-])${escaped}(?:[^a-z0-9-]|$)`, 'i');
      return regex.test(textLower);
    }
    return text.includes(kw) || textLower.includes(kwLower);
  };

  let matchedSpecificCategory = false;
  const descLower = description.toLowerCase();
  for (const [catName, keywords] of Object.entries(SPECIFIC_CATEGORIES)) {
    for (const kw of keywords) {
      if (matchesKeyword(clean, cleanLower, kw) || (descLower && matchesKeyword(description, descLower, kw))) {
        category = catName;
        matchedSpecificCategory = true;
        if (!description) {
          description = cleanExtractedDescription(kw, matchedTrip?.name);
        }
        break;
      }
    }
    if (matchedSpecificCategory) break;
  }

  if (!matchedSpecificCategory) {
    for (const kw of GENERAL_KEYWORDS) {
      if (matchesKeyword(clean, cleanLower, kw)) {
        category = 'General';
        break;
      }
    }
  }

  if (!description) {
    if (matchedTrip) {
      description = `${matchedTrip.name} Expense`;
    } else {
      description = 'Voice Expense';
    }
  } else {
    description = cleanExtractedDescription(description, matchedTrip?.name) || description;
  }

  let confidence = 50;
  if (matchedTrip) confidence += 20;
  if (amountPaise > 0) confidence += 20;
  if (selectedParticipantIds.length > 0) confidence += 10;

  // Match Payment Mode
  let paymentMode: 'upi' | 'cash' | 'other' = 'upi';
  if (/\b(?:cash|rokhda|nagad|cash\s*(?:me|ma|se))\b/i.test(cleanLower)) {
    paymentMode = 'cash';
  } else if (/\b(?:card|credit|debit|net\s*banking|bank\s*transfer)\b/i.test(cleanLower)) {
    paymentMode = 'other';
  } else if (/\b(?:upi|gpay|google\s*pay|phonepe|paytm|bhim|qr|online)\b/i.test(cleanLower)) {
    paymentMode = 'upi';
  }

  return {
    rawTranscript: transcript,
    matchedTrip,
    amountRupees,
    amountPaise,
    description,
    category,
    paidByMemberId,
    paidByMemberName,
    splitAll,
    selectedParticipantIds,
    matchedParticipantNames,
    unmatchedNames: [],
    confidence,
    paymentMode,
  };
}

export interface VoiceExpenseAnalysis {
  isValid: boolean;
  status: 'valid' | 'no_amount' | 'no_expense_intent' | 'empty';
  errorMessage?: string;
  suggestion?: string;
  parsed: ParsedVoiceExpense;
}

/**
 * Validates and analyzes spoken expense text.
 */
export function analyzeVoiceExpense(
  transcript: string,
  trips: Trip[],
  currentUserId?: string,
  currentUserPhone?: string | null,
  tripMembersMap?: Record<string, TripMember[]>
): VoiceExpenseAnalysis {
  const clean = (transcript || '').trim();
  if (!clean) {
    return {
      isValid: false,
      status: 'empty',
      errorMessage: 'No speech detected yet.',
      suggestion: 'Speak your expense, e.g. "Dinner ₹500 in Goa trip"',
      parsed: parseVoiceExpense('', trips, currentUserId, currentUserPhone, tripMembersMap),
    };
  }

  const parsed = parseVoiceExpense(clean, trips, currentUserId, currentUserPhone, tripMembersMap);

  if (!parsed.amountPaise || parsed.amountPaise <= 0) {
    const isGreeting =
      /^(hello|hi|hey|good\s+morning|good\s+evening|kem\s+cho|namaste|kaise\s+ho|what\s+is|who\s+are)\b/i.test(
        clean
      );
    return {
      isValid: false,
      status: isGreeting ? 'no_expense_intent' : 'no_amount',
      errorMessage: isGreeting
        ? 'This sounds like conversation, not a travel expense.'
        : `Couldn't detect an expense amount in: "${clean.slice(0, 50)}${clean.length > 50 ? '...' : ''}"`,
      suggestion: 'Please include the amount (e.g., "₹120 for coffee" or "Petrol 500 rupaye").',
      parsed,
    };
  }

  return {
    isValid: true,
    status: 'valid',
    parsed,
  };
}
