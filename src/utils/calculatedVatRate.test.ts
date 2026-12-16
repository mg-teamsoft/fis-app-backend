import { afterEach, beforeEach, expect, it } from '@jest/globals';
import { withCalculatedVatRate } from './calculatedVatRate';
import { ReceiptData } from '../types/receiptTypes';
const previousRates = process.env.VAT_RATES;
beforeEach(() => { delete process.env.VAT_RATES; });
afterEach(() => {
  if (previousRates === undefined) delete process.env.VAT_RATES;
  else process.env.VAT_RATES = previousRates;
});
const receipt = (extra: Partial<ReceiptData> = {}) => ({ totalAmount: 4860, kdvAmount: 48.12,
  transactionType: { type: 'ALIŞVERİŞ', kdvRate: null }, vatBreakdown: [], ...extra } as ReceiptData);

it('calculates the missing rate from gross minus VAT, allowing for cent rounding', () => {
  const result = withCalculatedVatRate(receipt());
  expect(result.transactionType?.kdvRate).toBe(1);
  expect(result.vatRateSource).toBe('calculated');
  expect(result.vatBreakdown).toEqual([]);
  expect(result.extractionWarnings).toContain('vat_rate_calculated');
  expect(withCalculatedVatRate(receipt({ totalAmount: 120, kdvAmount: 20 })).transactionType?.kdvRate).toBe(20);
});
it('uses decimal configured rates and retains an effective rate if there is no match', () => {
  process.env.VAT_RATES = '1,2.5,10,20';
  expect(withCalculatedVatRate(receipt({ totalAmount: 102.5, kdvAmount: 2.5 })).transactionType?.kdvRate).toBe(2.5);
  expect(withCalculatedVatRate(receipt({ totalAmount: 107, kdvAmount: 7 })).transactionType?.kdvRate).toBe(7);
});
it('does not arbitrarily choose between several rates that fit tiny rounded totals', () => {
  expect(withCalculatedVatRate(receipt({ totalAmount: 0.10, kdvAmount: 0.01 })).transactionType?.kdvRate).toBe(11.1111);
});
it('preserves printed or multiple rates, including incomplete multi-rate evidence', () => {
  for (const data of [receipt({ transactionType: { type: 'ALIŞVERİŞ', kdvRate: 10 } }),
    receipt({ vatBreakdown: [{ vatRate: 1, vatAmount: 4.44 }, { vatRate: 20, vatAmount: 19.99 }] }),
    receipt({ vatRateSource: 'multiple' })]) expect(withCalculatedVatRate(data)).toBe(data);
});
it.each([{ totalAmount: null }, { kdvAmount: null }, { totalAmount: 0 }, { kdvAmount: -1 },
  { kdvAmount: 4860 }, { kdvAmount: 5000 }, { totalAmount: Infinity }, { kdvAmount: NaN },
  { totalAmount: 120, kdvAmount: 100 }])('leaves invalid or unrepresentable totals unchanged: %j', extra => {
  const data = receipt(extra);
  expect(withCalculatedVatRate(data)).toBe(data);
});
it('can represent an effective zero rate without converting it into printed evidence', () => {
  expect(withCalculatedVatRate(receipt({ kdvAmount: 0 }))).toMatchObject({
    transactionType: { kdvRate: 0 }, vatRateSource: 'calculated', extractionWarnings: ['vat_rate_calculated'],
  });
});
it('keeps warnings and does not mutate or re-infer an already calculated result', () => {
  const data = receipt({ extractionWarnings: ['vat_evidence_incomplete'] });
  const result = withCalculatedVatRate(data);
  expect(result.extractionWarnings).toEqual(['vat_evidence_incomplete', 'vat_rate_calculated']);
  expect(data.transactionType?.kdvRate).toBeNull();
  expect(withCalculatedVatRate(result)).toBe(result);
});
