import {describe, expect, test} from '@jest/globals';
import {parseUpiReceipt} from '../src/services/upiParser';
import samples from '../scripts/qa-receipt-text.json';

describe('QA-09 local receipt totals', () => {
  test.each([182400,162400,78000,126100,undefined].map((amount,i)=>({i,amount})))(
    'Vision sample $i has the expected total', ({i,amount})=>{
      expect(samples[i]).not.toMatch(/expected amount/i);
      expect(parseUpiReceipt(samples[i]).amountPaise).toBe(amount);
    }
  );
  test.each([
    ['₹780.00',78000], ['• 780.25',78025], ['₹ 7,800',780000],
    ['INR 7500',750000], ['₹ 7.50',750], ['₹ 7 850',85000],
  ] as Array<[string, number]>)('keeps genuine digits and handles a separated duplicate glyph in %s', (line,amount)=>{
    expect(parseUpiReceipt('Payment successful\nPaid to Cafe\n'+line).amountPaise).toBe(amount);
  });
  test('recognizes an adjusted column total smaller than the first price', ()=>{
    const text='Store\nApples\nTea\nSubtotal\nDiscount\nAmount Paid\n₹ 900.00\n₹ 50.00\n₹ 950.00\n- ₹ 200.25\n₹ 749.75';
    expect(parseUpiReceipt(text).amountPaise).toBe(74975);
  });
  test('uses a supporting subtotal for a duplicated glyph', ()=>{
    expect(parseUpiReceipt('Cafe\nSubtotal 100.00\nGrand Total ₹7100.00').amountPaise).toBe(10000);
    expect(parseUpiReceipt('Cafe\nSubtotal 100.00\nGrand Total ₹2100.00').amountPaise).toBe(10000);
  });
  test.each([
    ['₹ 2 850', 85000],
    ['2 500', 50000],
    ['2. 100.00', 10000],
    ['₹ 2,500', 250000],
    ['7500', 50000],
    ['2500', 50000],
    ['71,200', 120000],
    ['21,200.50', 120050],
  ] as Array<[string, number]>)('handles rupee misread as 7 or 2 on UPI screenshots in %s', (line, amount) => {
    expect(parseUpiReceipt('Payment successful\nPaid to Cafe\n' + line).amountPaise).toBe(amount);
  });
  test('does not turn item qty 2 before unit price into currency', () => {
    const text = 'Cafe\nDosa 2 120.00 240.00\nGrand Total 240.00';
    expect(parseUpiReceipt(text).amountPaise).toBe(24000);
  });
});

import {receiptPageText} from '../src/services/receiptLayout';

describe('QA-09 image layout and source detection', () => {
  test('aligns labels with prices even when the OCR returns columns', () => {
    const word=(WordText:string,Left:number,Top:number)=>({Words:[{WordText,Left,Top,Height:20}]});
    const text=receiptPageText({ParsedText:'Grand Total\n35.00\n47.50', TextOverlay:{Lines:[
      word('Tea',10,10),word('Grand Total',10,50),word('35.00',220,9),word('47.50',220,48),
    ]}});
    expect(text).toBe('Tea 35.00\nGrand Total 47.50');
    expect(parseUpiReceipt(text).amountPaise).toBe(4750);
  });
  test('retains plain text when positions are missing',()=>{
    expect(receiptPageText({ParsedText:samples[2]})).toBe(samples[2]);
  });
  test('unbranded samples are not assigned Google Pay',()=>{
    for(const sample of samples)expect(parseUpiReceipt(sample).app).not.toBe('gpay');
  });
  test.each(['okaxis','oksbi','okhdfcbank','okicici'])('a payee address at %s is insufficient evidence', bank=>{
    const text='Paid to Cafe\ncafe@'+bank+'\n₹780.00';
    expect(parseUpiReceipt(text).app).toBe('unknown');
    expect(parseUpiReceipt('PhonePe\n'+text).app).toBe('phonepe');
    expect(parseUpiReceipt('Google Pay\n'+text).app).toBe('gpay');
  });
  test('printed Google Pay acceptance is not a payment source',()=>{
    expect(parseUpiReceipt('TAX INVOICE\nGrand Total 525.00\nWe accept Google Pay').app).toBe('unknown');
  });
});
