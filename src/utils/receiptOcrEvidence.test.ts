import { expect, it } from '@jest/globals';
import { reconcileReceiptOcr } from './receiptOcrEvidence';
import { checkAnomaly } from './checkAnomaly';
import { ReceiptData } from '../types/receiptTypes';
const wrong: ReceiptData = {
  vatBreakdown: [{ vatRate: 10, vatAmount: 10 }], businessName: 'Tic. A.S.',
  businessTaxNo: '0728086763100001', transactionDate: '07.11.2026', receiptNumber: '0152',
  products: [], kdvAmount: 10, totalAmount: 810,
  transactionType: { type: 'DİĞER', kdvRate: null }, paymentType: 'Kredi Kartı',
};
it('corrects the reported wrong response only when OCR corroborates all table amounts', () => {
  // Manually transcribed OCR fixture, not the actual service output.
  const result = reconcileReceiptOcr(wrong, [
    'TOPKDV | *134,24', 'TOPLAM | *810,00', 'KDV Oranı | KDV Dahil Tutar | KDV',
    '10 | *10,00 | *0,91', '20 | *800,00 | *133,33', 'POS',
  ]);
  expect(result.kdvAmount).toBe(134.24);
  expect(result.vatBreakdown).toEqual([{ vatRate: 10, vatAmount: .91 }, { vatRate: 20, vatAmount: 133.33 }]);
  expect(result.businessTaxNo).toBeNull();
  expect(checkAnomaly(result)).toBe(true);
  expect(wrong.kdvAmount).toBe(10);
});
it('does not invent missing values when OCR lacks the table', () => {
  const result = reconcileReceiptOcr(wrong, ['TOPLAM 810,00']);
  expect(result.vatBreakdown).toEqual(wrong.vatBreakdown);
  expect(result.kdvAmount).toBe(10);
  expect(result.extractionWarnings).toContain('invalid_business_tax_number');
});
it('preserves explicit total but rejects a misaligned or incomplete table', () => {
  const result = reconcileReceiptOcr(wrong, ['TOPKDV 134,24', 'KDV Oranı KDV Dahil Tutar KDV', '10 10,00 10,00']);
  expect(result.kdvAmount).toBe(134.24);
  expect(result.vatBreakdown).toEqual(wrong.vatBreakdown);
  expect(result.extractionWarnings).toContain('vat_table_not_verified');
});
it('never treats POS or product numbers as a VAT table', () => {
  const result = reconcileReceiptOcr({ ...wrong, businessTaxNo: null }, ['10 10,00 0,91', '20 800,00 133,33', 'POS 134,24']);
  expect(result.vatBreakdown).toEqual(wrong.vatBreakdown);
  expect(result.kdvAmount).toBe(10);
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
const actualOcr = readFileSync(path.join(__dirname, '../test/fixtures/img6936-ocr.txt'), 'utf8').trim().split('\n');
it('recovers the user supplied fragmented OCR and reported wrong model response', () => {
  const result = reconcileReceiptOcr(wrong, actualOcr);
  expect(result.totalAmount).toBe(810);
  expect(result.kdvAmount).toBe(134.24);
  expect(result.vatBreakdown).toEqual([{ vatRate: 10, vatAmount: .91 }, { vatRate: 20, vatAmount: 133.33 }]);
  expect(result.businessTaxNo).toBeNull();
  expect(result.extractionWarnings).toContain('vat_total_label_unreadable');
  expect(checkAnomaly(result)).toBe(true);
});
it('does not recover a missing VAT cell from the expected total', () => {
  const result = reconcileReceiptOcr(wrong, actualOcr.map(line => line.replace(' | *133,33', '')));
  expect(result.kdvAmount).toBe(10);
  expect(result.vatBreakdown).toEqual(wrong.vatBreakdown);
  expect(result.extractionWarnings).toContain('vat_table_not_verified');
});
it('rejects a table that no longer agrees with the receipt total', () => {
  expect(reconcileReceiptOcr({ ...wrong, totalAmount: 900 }, actualOcr).vatBreakdown).toEqual(wrong.vatBreakdown);
});
it('rejects a fragmented table without corroborating fiscal VAT summary', () => {
  const lines = actualOcr.filter(line => !line.includes('134,24'));
  expect(reconcileReceiptOcr(wrong, lines).vatBreakdown).toEqual(wrong.vatBreakdown);
});
it('matches configured-independent rates and amounts instead of fixture constants', () => {
  const lines = ['TOPKDV 22,22', 'KDV %8 %25 Orani KDV *108,00 Dahil Tutar', '*90,00 | KDV', '*20,00', 'KASIYER | *6,67'];
  // The printed VAT total intentionally disagrees; no correction is permitted.
  expect(reconcileReceiptOcr({ ...wrong, totalAmount: 198 }, lines).vatBreakdown).toEqual(wrong.vatBreakdown);
  const valid = ['TOPKDV 26,00', 'KDV %8 %25 Orani KDV *108,00 Dahil Tutar', '*90,00 | KDV', '*8,00', 'KASIYER | *18,00'];
  expect(reconcileReceiptOcr({ ...wrong, totalAmount: 198 }, valid).vatBreakdown).toEqual([
    { vatRate: 8, vatAmount: 8 }, { vatRate: 25, vatAmount: 18 },
  ]);
});

it.each(['Tic. A.S.', 'Tic. A.Ş.', 'LTD. ŞTİ.', 'SAN. VE TİC. A.Ş.'])(
  'flags a legal suffix without an actual business name: %s', businessName => {
    const result = reconcileReceiptOcr({ ...wrong, businessName }, actualOcr);
    expect(result.businessName).toBeNull();
    expect(result.extractionWarnings).toContain('incomplete_business_name');
  }
);
it.each(['FLYING TIGER CITYS', 'ÖRNEK TİC. A.Ş.', 'ABC LTD. ŞTİ.'])(
  'preserves a substantive business name: %s', businessName => {
    const result = reconcileReceiptOcr({ ...wrong, businessName }, actualOcr);
    expect(result.businessName).toBe(businessName);
    expect(result.extractionWarnings).not.toContain('incomplete_business_name');
  }
);
