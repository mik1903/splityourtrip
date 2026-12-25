import { describe, expect, test } from '@jest/globals';
import { formatCurrencyAmount } from '../src/services/currency';

describe('formatCurrencyAmount', () => {
  test('omits decimals for whole currency amounts', () => {
    expect(formatCurrencyAmount(0, 'INR')).toBe('₹ 0');
    expect(formatCurrencyAmount(150000, 'INR')).toBe('₹ 1,500');
    expect(formatCurrencyAmount(99000, 'INR')).toBe('₹ 990');
  });

  test('preserves trailing zero for fractional currency amounts', () => {
    expect(formatCurrencyAmount(25950, 'INR')).toBe('₹ 259.50');
    expect(formatCurrencyAmount(-25950, 'INR')).toBe('₹ -259.50');
    expect(formatCurrencyAmount(167049, 'INR')).toBe('₹ 1,670.49');
    expect(formatCurrencyAmount(1050, 'USD')).toBe('$ 10.50');
  });
});
