import { expect, it } from '@jest/globals';
import { quickReceiptBody } from './quickReceiptService';
import { processingFields } from './receiptStatus';
const raw = { businessName: 'Market', receiptNumber: 'R1', transactionDate: '01.11.2026', totalAmount: 120,
  kdvAmount: 20, transactionType: { type: 'purchase', kdvRate: 20 }, paymentType: 'card' };
const job = (receipt: any) => ({ userId: 'user', sourceKey: 'key', receipt });
it.each(['businessName', 'receiptNumber', 'transactionDate', 'totalAmount', 'paymentType'])('never fabricates missing %s', field => {
  expect(quickReceiptBody(job({ ...raw, [field]: null }))).toBeNull();
});
it('does not fabricate missing VAT even when the source rate is zero', () => {
  expect(quickReceiptBody(job({ ...raw, kdvAmount: null, transactionType: { type: 'purchase', kdvRate: 0 } }))).toBeNull();
});
it('retains safely persistable inconsistencies for review', () => {
  const body = quickReceiptBody(job({ ...raw, totalAmount: 100 }));
  expect(body!.totalAmount).toBe(100);
  expect(processingFields(body).processingStatus).toBe('REVIEW_REQUIRED');
});
it('never acknowledges OCR warnings', () => {
  const body = quickReceiptBody(job({ ...raw, extractionWarnings: ['check_business_name'] }));
  expect(body!.extractionWarnings).toContain('check_business_name');
  expect(processingFields(body).processingStatus).toBe('REVIEW_REQUIRED');
});
it.each([[1], [1, 10], [1, 20], [10, 20], [1, 10, 20], [0]])('supports validated VAT rate set %j', (...rates: number[]) => {
  const details = rates.map(rate => ({ vatRate: rate, vatAmount: rate }));
  const totalAmount = rates.reduce((sum, rate) => sum + 100 + rate, 0);
  const body = quickReceiptBody(job({ ...raw, totalAmount, kdvAmount: rates.reduce((a, b) => a + b, 0),
    vatBreakdown: details, transactionType: { type: 'purchase', kdvRate: rates.length === 1 ? rates[0] : null } }));
  expect(processingFields(body).processingStatus).toBe('COMPLETED');
});
