import { expect, it } from '@jest/globals';
import { receiptResponse } from './receiptResponse';
import { ReceiptData } from '../types/receiptTypes';

it('serializes every documented receipt field even for a partial historical payload', () => {
  const result = JSON.parse(JSON.stringify(receiptResponse({} as ReceiptData)));
  expect(result).toEqual({ documentType: 'unknown', discarded: false, discardReason: null, discardMessage: null,
    vatRateSource: 'unknown', businessName: null, businessTaxNo: null, transactionDate: null,
    receiptNumber: null, products: [], kdvAmount: null, totalAmount: null,
    transactionType: { type: null, kdvRate: null }, paymentType: null,
    vatBreakdown: [], extractionWarnings: [] });
});
it('marks information slips for direct frontend rejection without suggesting financial data', () => {
  expect(receiptResponse({ documentType: 'information_slip' } as ReceiptData)).toMatchObject({
    documentType: 'information_slip', discarded: true, discardReason: 'INFORMATION_SLIP',
    discardMessage: 'Bilgi fişi. Dijital e-Fatura/e-Arşiv belgesini kullanın.',
    businessName: null, totalAmount: null, transactionType: { type: null, kdvRate: null },
  });
});
it('recovers a single known rate independently of the transaction category', () => {
  const result = receiptResponse({ transactionType: null, vatBreakdown: [{ vatRate: 1, vatAmount: 48.12 }] } as ReceiptData);
  expect(result.transactionType).toEqual({ type: null, kdvRate: 1 });
});
it('does not collapse multiple or partly recovered rates into a misleading single rate', () => {
  expect(receiptResponse({ vatBreakdown: [{ vatRate: 1, vatAmount: 4.44 }, { vatRate: 20, vatAmount: 19.99 }] } as ReceiptData)
    .transactionType?.kdvRate).toBeNull();
  expect(receiptResponse({ transactionType: { type: 'ALIŞVERİŞ', kdvRate: null },
    vatBreakdown: [{ vatRate: 1, vatAmount: 4.44 }], extractionWarnings: ['vat_evidence_incomplete'] } as ReceiptData)
    .transactionType?.kdvRate).toBeNull();
});
it('preserves explicit zero rates and exposes a calculated rate when only totals are available', () => {
  expect(receiptResponse({ transactionType: { type: null, kdvRate: 0 } } as ReceiptData).transactionType?.kdvRate).toBe(0);
  expect(receiptResponse({ totalAmount: 4860, kdvAmount: 48.12 } as ReceiptData)).toMatchObject({
    transactionType: { kdvRate: 1 }, vatRateSource: 'calculated', extractionWarnings: ['vat_rate_calculated'],
  });
});
