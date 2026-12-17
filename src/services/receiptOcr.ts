import { NativeModules, NativeEventEmitter, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { parseUpiReceipt, ParsedPayment } from './upiParser';
import { supabase } from '../lib/supabase';

const { SplitOcr } = NativeModules;
const splitOcrEmitter = SplitOcr && Platform.OS === 'android' ? new NativeEventEmitter(SplitOcr) : null;

export interface OcrResult {
  rawText: string;
  parsed: ParsedPayment;
  imageUri: string;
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

/** Read the receipt locally. The caller handles authenticated vision fallback. */
export async function recognizeTextFromImage(imageUri: string): Promise<string> {
  if (!imageUri) {
    throw new Error('No image URI provided for OCR');
  }

  if (Platform.OS === 'android' && SplitOcr?.recognizeText) {
    try {
      return (await SplitOcr.recognizeText(imageUri))?.trim() || '';
    } catch (err) {
      console.warn('[receiptOcr] Native ML Kit OCR failed', err);
    }
  }
  return '';
}

/**
 * High-level helper: Runs OCR on image and applies our trained dataset parser.
 */
export async function extractPaymentFromScreenshot(
  imageUri: string,
  additionalText?: string | null
): Promise<OcrResult> {
  const rawText = await recognizeTextFromImage(imageUri);
  const combined = additionalText ? `${rawText}\n\n${additionalText}` : rawText;
  console.log('[receiptOcr] RAW OCR TEXT:\n' + combined);
  const parsed = parseUpiReceipt(combined);
  // Groq vision is a second opinion: OCR remains the primary extraction source.
  // The Groq key lives only in the authenticated Supabase Edge Function.
  try {
    const imageDataUrl = await imageUriToDataUrl(imageUri);
    if (imageDataUrl) {
      const { data, error } = await supabase.functions.invoke('analyze-receipt', {
        body: { image: imageDataUrl, ocrText: combined.slice(0, 12000) },
      });
      if (error) throw error;
      const ai = validateReceiptAiResult(data);
      if (ai) {
        // Only use AI as the primary amount when OCR is missing or low confidence.
        // Keep the OCR candidate as an alternative whenever the two disagree.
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
  console.log('[receiptOcr] PARSED PAYMENT:', JSON.stringify(parsed));

  return {
    rawText: combined,
    parsed,
    imageUri,
  };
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

async function imageUriToDataUrl(imageUri: string): Promise<string | null> {
  if (imageUri.startsWith('data:image/')) return imageUri;
  const ImageManipulator = getImageManipulator();
  if (ImageManipulator?.manipulateAsync) {
    try {
      const image = await ImageManipulator.manipulateAsync(
        imageUri,
        [{ resize: { width: 1600 } }],
        { compress: 0.75, format: ImageManipulator.SaveFormat.JPEG, base64: true },
      );
      if (image.base64) return `data:image/jpeg;base64,${image.base64}`;
    } catch (error) {
      console.warn('[receiptOcr] Could not prepare image for vision:', error);
    }
  }
  try {
    const base64 = await FileSystem.readAsStringAsync(imageUri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return `data:image/jpeg;base64,${base64}`;
  } catch {
    return null;
  }
}

/**
 * High-level helper: Parses plain text shared payment message (SMS, WhatsApp text, link).
 */
export function extractPaymentFromText(text: string): ParsedPayment {
  return parseUpiReceipt(text);
}
