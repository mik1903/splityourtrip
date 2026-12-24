import { describe, expect, test } from '@jest/globals';
import { equalInputs, inputPaise, reconcileShares, splitExact } from '../src/services/split';

const rows = (...values: number[]) => values.map((shareAmount,i) => ({ memberId: String(i), shareAmount }));

describe('QA-11 integer paise reconciliation', () => {
  test.each([
    [50,50,50,50], [50,49,51,49], [55,56,50,50], [100,11,90,10],
  ])('reconciles %i + %i to exactly 100', (a,b,x,y) => {
    expect(reconcileShares(rows(a,b),100,false)).toEqual([x,y]);
    expect(reconcileShares(rows(a,b).reverse(),100,false)).toEqual([y,x]);
    expect(reconcileShares(rows(x,y),100,false)).toEqual([x,y]);
  });
  test('equal shares distribute odd paise consistently in the form and ledger', () => {
    expect(equalInputs(100,['a','b','c'])).toEqual({a:'0.34',b:'0.33',c:'0.33'});
    expect(reconcileShares(rows(33,33,33),100,true)).toEqual([34,33,33]);
    expect(reconcileShares(rows(1,0,0),1,true)).toEqual([1,0,0]);
  });
  test('custom zero shares stay zero and invalid inputs do not become debts', () => {
    expect(reconcileShares(rows(0,1,2),100,false)).toEqual([0,33,67]);
    for (const invalid of [[0,0],[-1,101],[0.1,99.9],[NaN,100]]) {
      expect(reconcileShares(rows(...invalid),100,false)).toBeNull();
      expect(splitExact(rows(...invalid),100).valid).toBe(false);
    }
    expect(splitExact(rows(50,49),100).valid).toBe(false);
    expect(splitExact(rows(50,51),100).valid).toBe(false);
    expect(splitExact(rows(50,50),100).valid).toBe(true);
  });
  test('form input rejects malformed or sub-paise values', () => {
    expect(inputPaise('10.01')).toBe(1001);
    expect(inputPaise('.1')).toBe(10);
    for (const value of ['1.001','-1','1.2.3','1e2']) expect(inputPaise(value)).toBeNaN();
  });
  test('conserves each paise across varying group sizes and totals', () => {
    for(let n=1;n<=12;n++) for(let total=1;total<=200;total++) {
      const values=Array.from({length:n},(_,i)=>i===0?1:(i*total)%37);
      const result=reconcileShares(rows(...values),total,false)!;
      if (!result.every(x=>Number.isSafeInteger(x)&&x>=0) || result.reduce((a,b)=>a+b,0)!==total) {
        throw new Error('Allocation failed for '+n+' members and '+total+' paise');
      }
    }
  });
});

describe('QA-02 signed custom shares', () => {
  test.each(['-0.01', '−0.01', '(0.01)'])('rejects %s even when stripping the sign would balance the bill', text => {
    expect(splitExact(rows(inputPaise(text), 99), 100).valid).toBe(false);
    expect(splitExact(rows(inputPaise('0.01'), 99), 100).valid).toBe(true);
  });
  test('rejects an offsetting negative in either position but allows zero', () => {
    expect(splitExact(rows(-1, 101), 100).valid).toBe(false);
    expect(splitExact(rows(101, -1), 100).valid).toBe(false);
    expect(splitExact(rows(0, 100), 100).valid).toBe(true);
  });
});
