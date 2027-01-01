import { describe, expect, test, jest, beforeEach } from '@jest/globals';

describe('Optimized receiptOcr pipeline', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  test('skips remote Vision and ImageManipulator when Android ML Kit succeeds with high confidence', async () => {
    const mockRecognizeText = jest.fn(async () =>
      'Payment successful\nPaid to\nGOA BEACH TAXI\ngoabeachtaxi@okaxis\n₹ 780.00\nUPI Transaction ID\n626019483720'
    );
    const mockInvoke = jest.fn(async () => ({ data: null, error: null }));
    const mockManipulate = jest.fn(async () => ({ base64: 'abc' }));
    const mockFetch = jest.fn();
    (global as any).fetch = mockFetch;

    jest.doMock('react-native', () => ({
      Platform: { OS: 'android' },
      NativeModules: { SplitOcr: { recognizeText: mockRecognizeText } },
      NativeEventEmitter: class {
        addListener() {
          return { remove() {} };
        }
      },
    }));
    jest.doMock('expo-file-system/legacy', () => ({
      EncodingType: { Base64: 'base64' },
      getInfoAsync: jest.fn(async () => ({ exists: false })),
      readAsStringAsync: jest.fn(async () => ''),
    }));
    jest.doMock('expo-image-manipulator', () => ({
      SaveFormat: { JPEG: 'jpeg' },
      manipulateAsync: mockManipulate,
    }));
    jest.doMock('../src/lib/supabase', () => ({
      supabase: { functions: { invoke: mockInvoke } },
    }));

    const { extractPaymentFromScreenshot } = require('../src/services/receiptOcr');

    const first = await extractPaymentFromScreenshot('/tmp/gpay_test_1.png');
    expect(first.parsed.amountPaise).toBe(78000);
    expect(first.parsed.receiverName).toBe('Goa Beach Taxi');
    expect(mockRecognizeText).toHaveBeenCalledTimes(1);
    expect(mockManipulate).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();

    // Second call on same URI hits short-TTL cache without re-running ML Kit
    const second = await extractPaymentFromScreenshot('/tmp/gpay_test_1.png');
    expect(second.parsed.amountPaise).toBe(78000);
    expect(mockRecognizeText).toHaveBeenCalledTimes(1);

    mockRecognizeText.mockResolvedValueOnce('Payment successful\nPaid to Cafe\n2500');
    const firstUnclear = await extractPaymentFromScreenshot('/tmp/unclear.png');
    const cached = await extractPaymentFromScreenshot('/tmp/unclear.png');
    for (const result of [firstUnclear, cached]) {
      expect(result.parsed.amountChoicesPaise).toEqual([250000, 50000]);
      expect(result.parsed.amountPaise).toBeUndefined();
    }
    expect(mockRecognizeText).toHaveBeenCalledTimes(2);
    expect(mockManipulate).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  test('localOnly option never calls cloud OCR even if native OCR yields empty text', async () => {
    const mockRecognizeText = jest.fn(async () => '');
    const mockFetch = jest.fn();
    (global as any).fetch = mockFetch;

    jest.doMock('react-native', () => ({
      Platform: { OS: 'android' },
      NativeModules: { SplitOcr: { recognizeText: mockRecognizeText } },
      NativeEventEmitter: class {
        addListener() {
          return { remove() {} };
        }
      },
    }));
    jest.doMock('expo-file-system/legacy', () => ({
      EncodingType: { Base64: 'base64' },
      getInfoAsync: jest.fn(async () => ({ exists: true, size: 1000 })),
      readAsStringAsync: jest.fn(async () => 'AAAA'),
    }));
    jest.doMock('../src/lib/supabase', () => ({
      supabase: { functions: { invoke: jest.fn() } },
    }));

    const { recognizeTextFromImage } = require('../src/services/receiptOcr');
    const text = await recognizeTextFromImage('/tmp/probe.jpg', { localOnly: true });
    const { extractPaymentFromScreenshot } = require('../src/services/receiptOcr');
    const denied = await extractPaymentFromScreenshot('/tmp/probe-declined.jpg', null, { allowCloud: false });
    expect(denied.rawText).toBe('');
    expect(text).toBe('');
    expect(mockRecognizeText).toHaveBeenCalledTimes(2);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('races cloud engines in parallel and applies cooldown when analyze-receipt returns 404', async () => {
    const mockInvoke = jest.fn(async () => ({
      data: null,
      error: { message: 'Edge Function returned a non-2xx status code', context: { status: 404 } },
    }));
    const abortedSignals: boolean[] = [];

    (global as any).fetch = jest.fn((_url: string, init: any) => {
      const form: any = init.body;
      const engine = typeof form?.get === 'function' ? form.get('OCREngine') : undefined;
      if (engine === '1') {
        return Promise.resolve({
          json: async () => ({
            ParsedResults: [{ ParsedText: 'Payment successful\nPaid to Chai Point\n₹ 245.00' }],
          }),
        });
      }
      // Slower engine 2 should be aborted when engine 1 succeeds with high confidence
      return new Promise(resolve => {
        init.signal?.addEventListener('abort', () => {
          abortedSignals.push(true);
          resolve({ json: async () => ({}) });
        });
      });
    });

    jest.doMock('react-native', () => ({
      Platform: { OS: 'ios' },
      NativeModules: {},
      NativeEventEmitter: class {
        addListener() {
          return { remove() {} };
        }
      },
    }));
    jest.doMock('expo-file-system/legacy', () => ({
      EncodingType: { Base64: 'base64' },
      getInfoAsync: jest.fn(async () => ({ exists: true, size: 50_000 })),
      readAsStringAsync: jest.fn(async () => 'ZmFrZUJhc2U2NA=='),
    }));
    jest.doMock('../src/lib/supabase', () => ({
      supabase: { functions: { invoke: mockInvoke } },
    }));

    const { extractPaymentFromScreenshot } = require('../src/services/receiptOcr');

    const res = await extractPaymentFromScreenshot('/tmp/ios_gpay.png', null, { allowCloud: true });
    expect(res.parsed.amountPaise).toBe(24500);
    expect(abortedSignals.length).toBe(1);
    expect(mockInvoke).not.toHaveBeenCalled();

    (global as any).fetch = jest.fn(async () => ({
      json: async () => ({ ParsedResults: [{ ParsedText: 'Paid to Cafe\n7500' }] }),
    }));
    const ambiguous = await extractPaymentFromScreenshot('/tmp/ios_unclear.png', null, { allowCloud: true });
    expect(ambiguous.parsed.amountChoicesPaise).toEqual([750000, 50000]);
    expect(ambiguous.parsed.amountPaise).toBeUndefined();
    expect(mockInvoke).not.toHaveBeenCalled();

    // Now test low-confidence / empty OCR hitting 404 cooldown
    (global as any).fetch = jest.fn(async () => ({
      json: async () => ({ ParsedResults: [{ ParsedText: 'Unreadable blur' }] }),
    }));
    await extractPaymentFromScreenshot('/tmp/blur1.png', null, { allowCloud: true });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    await extractPaymentFromScreenshot('/tmp/blur2.png', null, { allowCloud: true });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });
});

describe('UPI Paid To receiver extraction', () => {
  test('prioritizes Paid to and line-start To: over mid-sentence "to" phrases', () => {
    const { parseUpiReceipt } = require('../src/services/upiParser');

    expect(
      parseUpiReceipt('Tap to view receipt\nPaid to\nGOA BEACH TAXI\n₹ 780.00').receiverName
    ).toBe('Goa Beach Taxi');

    expect(
      parseUpiReceipt('Up to ₹50 cashback\nPaid to Chai Point\n₹150').receiverName
    ).toBe('Chai Point');

    expect(
      parseUpiReceipt('PhonePe\nTransaction Successful\nPaid to\nR\nRAMESH KUMAR\n₹250').receiverName
    ).toBe('Ramesh Kumar');

    expect(
      parseUpiReceipt('Paid to +91 98765 43210\nBanking name: SURESH PATEL\n₹400').receiverName
    ).toBe('Suresh Patel');

    expect(
      parseUpiReceipt('Paytm\nPaid Successfully\nTo\nDILIP DABELI\n₹55\nBack to home').receiverName
    ).toBe('Dilip Dabeli');

    expect(
      parseUpiReceipt('How to pay\nLink to bank\n₹200').receiverName
    ).toBeUndefined();
  });
});
