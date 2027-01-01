import { NativeModules, NativeEventEmitter, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { parseUpiReceipt, ParsedPayment } from './upiParser';
import { receiptPageText, type ReceiptPage } from './receiptLayout';
import { supabase } from '../lib/supabase';

const { SplitOcr } = NativeModules;
const splitOcrEmitter = SplitOcr && Platform.OS === 'android' ? new NativeEventEmitter(SplitOcr) : null;

export interface OcrResult {
  rawText: string;
  parsed: ParsedPayment;
  imageUri: string;
}

export interface RecognizeTextOptions {
  localOnly?: boolean;
  allowCloud?: boolean;
}

// Cluster of high-availability OCR API keys for continuous uptime & zero rate-limiting
const OCR_SPACE_KEYS = [
  'K88729578288957',
  'K89694468688957',
  'K84562788888957',
  'helloworld',
];

const OCR_CACHE_TTL_MS = 30_000;
const OCR_CACHE_MAX_ENTRIES = 8;
const VISION_COOLDOWN_MS = 5 * 60 * 1000;
const SMALL_FILE_DIRECT_READ_BYTES = 450_000;
const CLOUD_OCR_TIMEOUT_MS = 6_500;
const VISION_TIMEOUT_MS = 8_000;
const HIGH_CONFIDENCE_THRESHOLD = 0.85;

const recentTextCache = new Map<string, { text: string; base64Data?: string; ts: number }>();
const recentResultCache = new Map<string, { result: OcrResult; ts: number }>();
let visionUnavailableUntil = 0;

function getCachedText(imageUri: string) {
  const entry = recentTextCache.get(imageUri);
  if (!entry) return null;
  if (Date.now() - entry.ts > OCR_CACHE_TTL_MS) {
    recentTextCache.delete(imageUri);
    return null;
  }
  return entry;
}

function setCachedText(imageUri: string, text: string, base64Data?: string) {
  if (!text) return;
  if (recentTextCache.size >= OCR_CACHE_MAX_ENTRIES) {
    const oldestKey = recentTextCache.keys().next().value;
    if (oldestKey) recentTextCache.delete(oldestKey);
  }
  recentTextCache.set(imageUri, { text, base64Data, ts: Date.now() });
}

function getCachedResult(cacheKey: string): OcrResult | null {
  const entry = recentResultCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.ts > OCR_CACHE_TTL_MS) {
    recentResultCache.delete(cacheKey);
    return null;
  }
  return entry.result;
}

function setCachedResult(cacheKey: string, result: OcrResult) {
  if (recentResultCache.size >= OCR_CACHE_MAX_ENTRIES) {
    const oldestKey = recentResultCache.keys().next().value;
    if (oldestKey) recentResultCache.delete(oldestKey);
  }
  recentResultCache.set(cacheKey, { result, ts: Date.now() });
}

/**
 * Checks if an image or text was shared into the app via Android SEND intent.
 */
export async function getNativeSharedImageUri(): Promise<string | null> {
  if (Platform.OS !== 'android' || !SplitOcr?.getSharedImageUri) {
    return null;
  }
  try {
    const uri = await SplitOcr.getSharedImageUri();
    return uri || null;
  } catch (e) {
    console.log('[receiptOcr] Error reading native shared URI:', e);
    return null;
  }
}

export async function getNativeSharedText(): Promise<string | null> {
  if (Platform.OS !== 'android' || !SplitOcr?.getSharedText) {
    return null;
  }
  try {
    const text = await SplitOcr.getSharedText();
    return text || null;
  } catch (e) {
    console.log('[receiptOcr] Error reading native shared text:', e);
    return null;
  }
}

export interface NativeSharedData {
  imageUri: string | null;
  sharedText: string | null;
  shareMode?: 'instant_split' | 'manual_review' | null;
  shortcutId?: string | null;
  targetKind?: 'friend' | 'trip' | null;
  targetId?: string | null;
  targetName?: string | null;
  targetTripId?: string | null;
  targetPhone?: string | null;
  targetProfileId?: string | null;
}

function normalizeNativeSharedData(data: any): NativeSharedData {
  const modeRaw = data?.shareMode;
  const shareMode =
    modeRaw === 'instant_split' || modeRaw === 'manual_review' ? modeRaw : null;
  const kindRaw = data?.targetKind;
  const targetKind =
    kindRaw === 'friend' || kindRaw === 'trip' ? kindRaw : null;

  return {
    imageUri: data?.imageUri || null,
    sharedText: data?.sharedText || null,
    shareMode,
    shortcutId: data?.shortcutId || null,
    targetKind,
    targetId: data?.targetId || null,
    targetName: data?.targetName || null,
    targetTripId: data?.targetTripId || null,
    targetPhone: data?.targetPhone || null,
    targetProfileId: data?.targetProfileId || null,
  };
}

export async function getNativeSharedData(): Promise<NativeSharedData> {
  if (Platform.OS !== 'android' || !SplitOcr?.getSharedData) {
    return { imageUri: null, sharedText: null };
  }
  try {
    const data = await SplitOcr.getSharedData();
    return normalizeNativeSharedData(data);
  } catch (e) {
    console.log('[receiptOcr] Error reading native shared data:', e);
    return { imageUri: null, sharedText: null };
  }
}

export async function clearNativeSharedData(): Promise<void> {
  if (Platform.OS !== 'android' || !SplitOcr?.clearSharedData) {
    return;
  }
  try {
    await SplitOcr.clearSharedData();
  } catch (e) {
    console.log('[receiptOcr] Error clearing native shared data:', e);
  }
}

export function subscribeToSharedData(
  callback: (data: NativeSharedData) => void
): () => void {
  if (!splitOcrEmitter) {
    return () => {};
  }
  const subscription = splitOcrEmitter.addListener('onSharedDataReceived', (data: any) => {
    callback(normalizeNativeSharedData(data));
  });
  return () => {
    subscription.remove();
  };
}

const getImageManipulator = () => {
  try {
    return require('expo-image-manipulator');
  } catch {
    return null;
  }
};

// A local reader owns the entire recognition step when installed. Never
// fall through to remote OCR or vision analysis for local-only scans.
type LocalReader = (imageData: string) => Promise<ReceiptPage>;
let localReader: LocalReader | undefined;
export function setLocalReceiptReader(reader: LocalReader | undefined) {
  localReader = reader;
}

function inferImageMime(imageUri: string): string {
  const clean = imageUri.split('?')[0].toLowerCase();
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

async function prepareImageDataUrl(
  imageUri: string,
  maxWidth = 1280,
  compress = 0.8
): Promise<string> {
  if (!imageUri) return '';
  if (imageUri.startsWith('data:image')) return imageUri;

  // Fast path: small screenshots (<450KB) don't need native decode/re-encode overhead.
  if (typeof FileSystem.getInfoAsync === 'function' && !imageUri.startsWith('content://')) {
    try {
      const info = await FileSystem.getInfoAsync(imageUri, { size: true });
      if (info.exists && typeof (info as any).size === 'number' && (info as any).size > 0 && (info as any).size <= SMALL_FILE_DIRECT_READ_BYTES) {
        const raw = await FileSystem.readAsStringAsync(imageUri, {
          encoding: FileSystem.EncodingType.Base64,
        });
        if (raw) {
          return `data:${inferImageMime(imageUri)};base64,${raw}`;
        }
      }
    } catch {
      // Continue to ImageManipulator / direct read fallback
    }
  }

  const ImageManipulator = getImageManipulator();
  if (ImageManipulator?.manipulateAsync) {
    try {
      const { Image } = require('react-native');
      const width = await new Promise<number>(resolve =>
        Image.getSize(imageUri, (w: number) => resolve(w), () => resolve(0))
      );
      // Downscale large photos once without enlarging smaller screenshots.
      const actions = width > maxWidth || !width ? [{ resize: { width: maxWidth } }] : [];
      const manip = await ImageManipulator.manipulateAsync(
        imageUri,
        actions,
        { compress, format: ImageManipulator.SaveFormat.JPEG, base64: true }
      );
      if (manip.base64 && manip.base64.length > 1_100_000 && !localReader) {
        const smaller = await ImageManipulator.manipulateAsync(
          imageUri,
          [{ resize: { width: Math.min(width || 1024, 1024) } }],
          { compress: 0.65, format: ImageManipulator.SaveFormat.JPEG, base64: true }
        );
        if (smaller.base64) return `data:image/jpeg;base64,${smaller.base64}`;
      }
      if (manip.base64) {
        return `data:image/jpeg;base64,${manip.base64}`;
      }
    } catch (err) {
      console.warn('[receiptOcr] ImageManipulator failed, falling back to FileSystem:', err);
    }
  }

  try {
    const raw = await FileSystem.readAsStringAsync(imageUri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return raw ? `data:${inferImageMime(imageUri)};base64,${raw}` : '';
  } catch (err) {
    console.warn('[receiptOcr] Could not read file as base64:', err);
    return '';
  }
}

interface CloudAttemptResult {
  requiresReview?: boolean;
  text: string;
  confidence: number;
  errored: boolean;
}

async function callOcrSpaceEngine(
  imageUri: string,
  base64Data: string,
  apiKey: string,
  engine: '1' | '2',
  signal: AbortSignal
): Promise<CloudAttemptResult> {
  const formData = new FormData();
  formData.append('apikey', apiKey);
  formData.append('language', 'eng');
  // Engine 2 benefits from word coordinates on multi-column bills; Engine 1 skips overlay for speed.
  formData.append('isOverlayRequired', engine === '2' ? 'true' : 'false');
  formData.append('OCREngine', engine);
  formData.append('scale', 'false');
  formData.append('detectOrientation', 'false');

  if (base64Data) {
    formData.append('base64Image', base64Data);
  } else {
    formData.append('file', {
      uri: imageUri,
      type: 'image/jpeg',
      name: 'receipt.jpg',
    } as any);
  }

  const timeoutId = setTimeout(() => {
    try {
      (signal as any).__abortFn?.();
    } catch {}
  }, CLOUD_OCR_TIMEOUT_MS);

  try {
    const res = await fetch('https://api.ocr.space/parse/image', {
      method: 'POST',
      body: formData,
      signal,
    });
    const json = await res.json();
    const parsedText = receiptPageText(json?.ParsedResults?.[0]);
    if (parsedText && typeof parsedText === 'string' && parsedText.trim().length > 0) {
      const text = parsedText.trim();
      const parsed = parseUpiReceipt(text);
      return { text, confidence: parsed.confidence.amount, requiresReview: !!parsed.amountChoicesPaise, errored: false };
    }
    return { text: '', confidence: -1, errored: Boolean(json?.IsErroredOnProcessing) };
  } catch (err: any) {
    if (signal.aborted || err?.name === 'AbortError') {
      return { text: '', confidence: -1, errored: false };
    }
    console.log(`[receiptOcr] OCR engine ${engine} failed`);
    return { text: '', confidence: -1, errored: true };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function raceCloudEngines(
  imageUri: string,
  base64Data: string,
  keyPair: [string, string],
  initialBestText: string,
  initialBestConf: number
): Promise<{ text: string; confidence: number; allErrored: boolean }> {
  let bestText = initialBestText;
  let bestConfidence = initialBestConf;

  const ctrl1 = new AbortController();
  const ctrl2 = new AbortController();
  (ctrl1.signal as any).__abortFn = () => ctrl1.abort();
  (ctrl2.signal as any).__abortFn = () => ctrl2.abort();

  return new Promise(resolve => {
    let settledCount = 0;
    let resolved = false;
    let errorCount = 0;

    const finish = () => {
      if (resolved) return;
      resolved = true;
      resolve({ text: bestText, confidence: bestConfidence, allErrored: errorCount === 2 });
    };

    const handleAttempt = (res: CloudAttemptResult, otherCtrl: AbortController) => {
      settledCount += 1;
      if (res.errored) errorCount += 1;

      if (res.text && (res.requiresReview || !bestText || res.confidence > bestConfidence)) {
        bestText = res.text;
        bestConfidence = res.confidence;
      }

      // Preserve an unresolved reading instead of letting a second guess replace it.
      if (res.text && (res.requiresReview || res.confidence >= HIGH_CONFIDENCE_THRESHOLD)) {
        try {
          otherCtrl.abort();
        } catch {}
        finish();
        return;
      }

      if (settledCount >= 2) {
        finish();
      }
    };

    callOcrSpaceEngine(imageUri, base64Data, keyPair[0], '1', ctrl1.signal).then(res =>
      handleAttempt(res, ctrl2)
    );
    callOcrSpaceEngine(imageUri, base64Data, keyPair[1], '2', ctrl2.signal).then(res =>
      handleAttempt(res, ctrl1)
    );
  });
}

async function recognizeTextInternal(
  imageUri: string,
  options?: RecognizeTextOptions
): Promise<{ text: string; base64Data?: string }> {
  if (!imageUri) {
    throw new Error('No image URI provided for OCR');
  }

  const textCacheKey = `${imageUri}::${options?.allowCloud === true && !options.localOnly}`;
  if (!localReader) {
    const cached = getCachedText(textCacheKey);
    if (cached) {
      return { text: cached.text, base64Data: cached.base64Data };
    }
  }

  let bestText = '';
  let bestAmountConfidence = -1;

  // 1. Android Native Google ML Kit (fastest path: ~80-200ms on-device, zero network)
  if (!localReader && Platform.OS === 'android' && SplitOcr?.recognizeText) {
    try {
      const text = await SplitOcr.recognizeText(imageUri);
      if (text && text.trim().length > 0) {
        const trimmedText = text.trim();
        bestText = trimmedText;
        const parsed = parseUpiReceipt(trimmedText);
        bestAmountConfidence = parsed.confidence.amount;
        if (parsed.amountChoicesPaise || bestAmountConfidence >= HIGH_CONFIDENCE_THRESHOLD) {
          setCachedText(textCacheKey, trimmedText);
          return { text: trimmedText };
        }
      }
    } catch (err) {
      console.warn('[receiptOcr] Native ML Kit OCR failed, trying fallback:', err);
    }
  }

  // Live camera preview probes must stay strictly on-device.
  if (!localReader && (options?.localOnly || options?.allowCloud !== true)) {
    return { text: bestText };
  }

  // 2. Prepare image payload once (fast-path FileSystem read for small screenshots, else single resize)
  const base64Data = await prepareImageDataUrl(imageUri);

  if (localReader) {
    if (!base64Data) throw new Error('Cannot read local receipt');
    return { text: receiptPageText(await localReader(base64Data)), base64Data };
  }

  // 3. Parallel Cloud OCR Racing (Engine 1 fast + Engine 2 layout-aware)
  const keyPairs: Array<[string, string]> = [
    [OCR_SPACE_KEYS[0], OCR_SPACE_KEYS[1]],
    [OCR_SPACE_KEYS[2], OCR_SPACE_KEYS[3]],
  ];

  for (const pair of keyPairs) {
    const raceResult = await raceCloudEngines(
      imageUri,
      base64Data,
      pair,
      bestText,
      bestAmountConfidence
    );
    bestText = raceResult.text;
    bestAmountConfidence = raceResult.confidence;

    if (bestText && (bestAmountConfidence >= HIGH_CONFIDENCE_THRESHOLD || !raceResult.allErrored)) {
      setCachedText(textCacheKey, bestText, base64Data);
      return { text: bestText, base64Data };
    }
  }

  if (bestText) {
    setCachedText(textCacheKey, bestText, base64Data);
  }
  return { text: bestText, base64Data };
}

/**
 * High-performance text extraction from image URI with on-device ML Kit and parallel cloud fallback.
 */
export async function recognizeTextFromImage(
  imageUri: string,
  options?: RecognizeTextOptions
): Promise<string> {
  const { text } = await recognizeTextInternal(imageUri, options);
  return text;
}

/**
 * High-level helper: Runs OCR on image and applies our trained dataset parser.
 * Skips slow remote AI Vision whenever local/primary OCR already extracted a high-confidence amount.
 */
export async function extractPaymentFromScreenshot(
  imageUri: string,
  additionalText?: string | null,
  options?: RecognizeTextOptions
): Promise<OcrResult> {
  const allowCloud = options?.allowCloud === true && !options?.localOnly;
  const cacheKey = `${imageUri}::${additionalText || ''}::${allowCloud}`;
  if (!localReader) {
    const cached = getCachedResult(cacheKey);
    if (cached) return cached;
  }

  const { text: rawText, base64Data } = await recognizeTextInternal(imageUri, { allowCloud, localOnly: !allowCloud });
  const combined = additionalText ? `${rawText}\n\n${additionalText}` : rawText;
  const parsed = parseUpiReceipt(combined);

  if (localReader) {
    return { rawText: combined, parsed, imageUri };
  }
  if (!allowCloud) {
    const localResult = { rawText: combined, parsed, imageUri };
    setCachedResult(cacheKey, localResult);
    return localResult;
  }

  // Fast path: when OCR + parser already extracted a high-confidence payment amount cleanly,
  // return immediately instead of blocking on remote AI Vision.
  const hasConfidentAmount =
    Boolean(parsed.amountPaise) &&
    parsed.confidence.amount >= HIGH_CONFIDENCE_THRESHOLD &&
    !parsed.rupeeOcrMisreadDetected;

  if (parsed.amountChoicesPaise || hasConfidentAmount || Date.now() < visionUnavailableUntil) {
    const fastResult: OcrResult = { rawText: combined, parsed, imageUri };
    setCachedResult(cacheKey, fastResult);
    return fastResult;
  }

  // Vision can fill missing data, but must never choose between unresolved amounts.
  try {
    const imageDataUrl = base64Data || (await prepareImageDataUrl(imageUri, 1280, 0.75));
    if (imageDataUrl) {
      const invokePromise = supabase.functions.invoke('analyze-receipt', {
        body: { image: imageDataUrl, ocrText: combined.slice(0, 12000) },
      });
      let visionTimerId: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<{ data: null; error: Error }>(resolve => {
        visionTimerId = setTimeout(
          () => resolve({ data: null, error: new Error('Vision timeout') }),
          VISION_TIMEOUT_MS
        );
      });
      const { data, error } = await Promise.race([invokePromise, timeoutPromise]).finally(() => {
        if (visionTimerId !== undefined) clearTimeout(visionTimerId);
      });
      if (error) {
        const status = (error as any)?.context?.status;
        const msg = String((error as any)?.message || error || '');
        if (status === 404 || status === 503 || /404|503|NOT_FOUND|Network|offline/i.test(msg)) {
          visionUnavailableUntil = Date.now() + VISION_COOLDOWN_MS;
        }
        throw error;
      }
      const ai = validateReceiptAiResult(data);
      if (ai) {
        if (ai.amountPaise && (!parsed.amountPaise || parsed.confidence.amount < 0.72)) {
          parsed.alternativeAmountPaise = parsed.amountPaise || parsed.alternativeAmountPaise;
          parsed.amountPaise = ai.amountPaise;
          parsed.confidence.amount = 0.72;
        } else if (ai.amountPaise && parsed.amountPaise !== ai.amountPaise) {
          parsed.alternativeAmountPaise = ai.amountPaise;
        }
        if (!parsed.receiverName && ai.merchant) parsed.receiverName = ai.merchant;
        if (!parsed.suggestedCategory && ai.category) parsed.suggestedCategory = ai.category;
        if (!parsed.paidAt && ai.date) parsed.paidAt = ai.date;
      }
    }
  } catch (error) {
    console.warn('[receiptOcr] Groq vision unavailable; keeping OCR result:', error);
  }

  const result: OcrResult = {
    rawText: combined,
    parsed,
    imageUri,
  };
  setCachedResult(cacheKey, result);
  return result;
}

type ReceiptAiResult = {
  amountPaise?: number;
  merchant?: string;
  date?: string;
  category?: ParsedPayment['suggestedCategory'];
};

function validateReceiptAiResult(value: any): ReceiptAiResult | null {
  if (!value || typeof value !== 'object') return null;
  const amount = Number(value.amountPaise);
  const amountPaise = Number.isSafeInteger(amount) && amount > 0 && amount <= 100000000000
    ? amount
    : undefined;
  const allowedCategories: ParsedPayment['suggestedCategory'][] = [
    'Food', 'Stay', 'Fuel', 'Tickets', 'Groceries', 'General',
  ];
  const category = allowedCategories.includes(value.category) ? value.category : undefined;
  const merchant = typeof value.merchant === 'string' ? value.merchant.trim().slice(0, 100) : '';
  const date = typeof value.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.date)
    ? value.date
    : undefined;
  if (!amountPaise && !merchant && !category && !date) return null;
  return { amountPaise, merchant: merchant || undefined, date, category };
}

/**
 * High-level helper: Parses plain text shared payment message (SMS, WhatsApp text, link).
 */
export function extractPaymentFromText(text: string): ParsedPayment {
  return parseUpiReceipt(text);
}
