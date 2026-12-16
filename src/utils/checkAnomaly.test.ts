import { describe, expect, it } from '@jest/globals';
import { checkAnomaly } from './checkAnomaly';
import { ReceiptData } from '../types/receiptTypes';

const receipt: ReceiptData = {
  businessName: 'Market', businessTaxNo: null, transactionDate: '25.11.2026',
  receiptNumber: '0083', products: [], paymentType: 'Kredi Kartı',
  transactionType: { type: 'ALIŞVERİŞ', kdvRate: null },
  totalAmount: 568.45, kdvAmount: 24.43,
  vatBreakdown: [{ vatRate: 1, vatAmount: 4.44 }, { vatRate: 20, vatAmount: 19.99 }],
};
describe('VAT reconciliation', () => {
  it('does not classify optional seller tax identity as an anomaly', () => {
    expect(checkAnomaly({ ...receipt, extractionWarnings: ['invalid_business_tax_number'] })).toBe(false);
    expect(checkAnomaly({ ...receipt, extractionWarnings: ['invalid_business_tax_number', 'vat_evidence_incomplete'] })).toBe(true);
  });
  it('accepts the IMG_6934 expected amounts', () => expect(checkAnomaly(receipt)).toBe(false));
  it('flags VAT-inclusive amounts mistaken for VAT', () => {
    expect(checkAnomaly({ ...receipt, vatBreakdown: [
      { vatRate: 1, vatAmount: 448.5 }, { vatRate: 20, vatAmount: 119.95 },
    ] })).toBe(true);
  });
  it('flags missing VAT details in a partial breakdown', () => {
    expect(checkAnomaly({ ...receipt, vatBreakdown: [{ vatRate: 1, vatAmount: 4.44 }] })).toBe(true);
  });
  it('preserves the legacy flow without a breakdown', () => {
    expect(checkAnomaly({ ...receipt, vatBreakdown: undefined })).toBe(false);
  });
});
