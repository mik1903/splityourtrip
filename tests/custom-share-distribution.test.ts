import { describe, expect, test } from '@jest/globals';
import { distributeRemaining, inputPaise, splitExact } from '../src/services/split';

const ids = ['asha', 'ben', 'chen'];

describe('Distribute Remaining Evenly', () => {
  test('keeps an entered share and splits the rest between blank shares', () => {
    const before = { asha: '500', ben: '', chen: '' };
    expect(distributeRemaining(before, 90000, ids)).toEqual({ asha: '500', ben: '200.00', chen: '200.00' });
    expect(before).toEqual({ asha: '500', ben: '', chen: '' });
    expect(distributeRemaining({ asha: '500' }, 90000, ids)).toEqual({ asha: '500', ben: '200.00', chen: '200.00' });
  });

  test.each(['0', '0.00'])('treats %s as entered and blank as open', zero => {
    expect(distributeRemaining({ asha: '500', ben: zero, chen: ' ' }, 90000, ids))
      .toEqual({ asha: '500', ben: zero, chen: '400.00' });
  });

  test('allocates every leftover paisa once', () => {
    for (let total = 1; total <= 200; total++) {
      for (const asha of ['', '0', '0.01', '0.50']) {
        const result = distributeRemaining({ asha, ben: '', chen: '' }, total, ids);
        if (total <= inputPaise(asha)) {
          expect(result).toBeNull();
          continue;
        }
        if (asha) expect(result!.asha).toBe(asha);
        const shares = ids.map(memberId => ({ memberId, shareAmount: inputPaise(result![memberId]) }));
        expect(splitExact(shares, total).valid).toBe(true);
      }
    }
    expect(distributeRemaining({ asha: '500' }, 90001, ids)).toEqual({ asha: '500', ben: '200.01', chen: '200.00' });
  });

  test('ignores shares of people who are not selected', () => {
    expect(distributeRemaining({ asha: '500', ben: '', chen: '300' }, 90000, ['asha', 'ben']))
      .toEqual({ asha: '500', ben: '400.00', chen: '300' });
  });

  test.each([
    ['no blank share', { asha: '100', ben: '300', chen: '300' }],
    ['entered shares over the total', { asha: '1000', ben: '', chen: '' }],
    ['nothing left', { asha: '900', ben: '', chen: '' }],
    ['a malformed share', { asha: '5x', ben: '', chen: '' }],
    ['a negative share', { asha: '-5', ben: '', chen: '' }],
  ] as [string, Record<string, string>][])('changes nothing with %s', (_, inputs) => {
    expect(distributeRemaining(inputs, 90000, ids)).toBeNull();
  });
});
