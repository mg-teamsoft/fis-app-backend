import { beforeEach, expect, it, jest } from '@jest/globals';
import { processingFields, receiptStatus, validateReceipt, jobStatus } from './receiptStatus';
import { mapReceiptDataToReceiptModel } from '../utils/receiptMapper';

export const validReceipt = {
  businessName: 'Market', receiptNumber: 'R1', transactionDate: new Date('2026-11-01'),
  totalAmount: 120, vatAmount: 20, vatRate: 20, transactionType: 'purchase', paymentType: 'card',
  vatBreakdown: [{ vatRate: 20, vatAmount: 20 }], processingStatus: 'COMPLETED', exportStatus: 'NOT_EXPORTED',
};
it('keeps absent/invalid optional VKN and its historical warning from blocking valid receipts', () => {
  for (const businessTaxNo of [undefined, null, '']) {
    const r = { ...validReceipt, businessTaxNo, extractionWarnings: ['invalid_business_tax_number'] };
    expect(validateReceipt(r)).toBeNull();
    expect(processingFields(r).processingStatus).toBe('COMPLETED');
    expect(receiptStatus(r).canExport).toBe(true);
  }
});
it('continues to report financial warnings while ignoring the optional VKN warning', () => {
  expect(validateReceipt({ ...validReceipt,
    extractionWarnings: ['invalid_business_tax_number', 'vat_rate_calculated'],
  })).toMatchObject({ errorCode: 'EXTRACTION_WARNING', errorMessage: 'vat_rate_calculated' });
});
it('rejects malformed warning metadata without throwing during validation', () => {
  expect(validateReceipt({ ...validReceipt, extractionWarnings: {} })).toMatchObject({
    errorCode: 'EXTRACTION_WARNING', errorMessage: 'invalid_extraction_warnings',
  });
});
it('reports missing printed VAT evidence instead of treating an unknown OCR rate as zero', () => {
  const mapped = mapReceiptDataToReceiptModel({ businessName: 'Kasap', businessTaxNo: null,
    receiptNumber: '1', transactionDate: '23.11.2026', totalAmount: 4860, kdvAmount: 48.12,
    transactionType: { type: 'ALIŞVERİŞ', kdvRate: null }, paymentType: 'Kredi Kartı', products: [],
    vatBreakdown: [], extractionWarnings: ['vat_evidence_incomplete'],
  }, 'owner', '', 'image.jpg');
  expect(processingFields(mapped)).toMatchObject({ processingStatus: 'REVIEW_REQUIRED',
    processingError: { errorCode: 'VAT_EVIDENCE_INCOMPLETE', errorMessage: 'Printed VAT rate or breakdown could not be verified' } });
  expect(receiptStatus(mapped).canExport).toBe(false);
});
it('continues to reject an explicitly zero-rate detail with nonzero VAT', () => {
  expect(validateReceipt({ ...validReceipt, vatRate: 0, vatBreakdown: [{ vatRate: 0, vatAmount: 20 }] }))
    .toMatchObject({ errorCode: 'VAT_INCONSISTENT', errorMessage: 'Zero rate must have zero VAT' });
});
it('allows a validated completed receipt and retries only export failures', () => {
  expect(receiptStatus(validReceipt).canExport).toBe(true);
  expect(receiptStatus({ ...validReceipt, exportStatus: 'FAILED', exportError: { errorMessage: 'network' } }).canExport).toBe(true);
});
it.each(['PENDING', 'PROCESSING', 'FAILED', 'REVIEW_REQUIRED', 'REJECTED'])('blocks processing %s', processingStatus => {
  expect(receiptStatus({ ...validReceipt, processingStatus }).canExport).toBe(false);
});
it('exposes a terminal information-slip rejection to frontend polling', () => {
  expect(jobStatus({ status: 'done', processingStatus: 'REJECTED', queueState: 'DONE',
    receipt: { documentType: 'information_slip' }, retryable: false })).toMatchObject({
    documentType: 'information_slip', discarded: true, discardReason: 'INFORMATION_SLIP',
    processingStatus: 'REJECTED', canRetry: false,
  });
});
it.each(['EXPORTED', 'EXPORTING', 'OUTCOME_UNKNOWN'])('blocks export %s', exportStatus => {
  expect(receiptStatus({ ...validReceipt, exportStatus }).canExport).toBe(false);
});
it.each([
  { businessName: '' }, { totalAmount: -1 }, { vatAmount: NaN }, { transactionDate: null },
  { vatBreakdown: [{ vatRate: 20, vatAmount: 19 }] },
  { vatBreakdown: [{ vatRate: 20, vatAmount: 10 }, { vatRate: 20, vatAmount: 10 }] },
  { vatRate: 1, vatBreakdown: [{ vatRate: 1, vatAmount: 20 }] },
  { extractionWarnings: ['unreadable'] },
])('revalidates current data %j', changes => {
  expect(receiptStatus({ ...validReceipt, ...changes }).canExport).toBe(false);
  expect(processingFields({ ...validReceipt, ...changes }).processingStatus).toBe('REVIEW_REQUIRED');
});
it('preserves multirate VAT and zero-rate VAT', () => {
  expect(validateReceipt({ ...validReceipt, totalAmount: 230, vatAmount: 30, vatRate: 0,
    vatBreakdown: [{ vatRate: 10, vatAmount: 10 }, { vatRate: 20, vatAmount: 20 }] })).toBeNull();
  expect(validateReceipt({ ...validReceipt, vatAmount: 0, vatRate: 0, vatBreakdown: [{ vatRate: 0, vatAmount: 0 }] })).toBeNull();
});
it('keeps legacy export history unknown even with valid data', () => {
  expect(receiptStatus({ ...validReceipt, processingStatus: undefined, exportStatus: undefined })).toMatchObject({ processingStatus: 'COMPLETED', exportStatus: 'UNKNOWN', canExport: true });
});
it('revalidates corrections without erasing independent export errors', () => {
  const broken = { ...validReceipt, vatAmount: 19, exportStatus: 'FAILED', exportError: { errorStage: 'EXPORT', errorCode: 'EXPORT_FAILED', errorMessage: 'network' } };
  const corrected = { ...broken, vatAmount: 20, ...processingFields({ ...broken, vatAmount: 20 }) };
  expect(receiptStatus(corrected)).toMatchObject({ canExport: true, processingError: null, exportError: broken.exportError });
});

it('distinguishes unknown historical exports from an uncertain last attempt', () => {
  expect(receiptStatus({ ...validReceipt, exportStatus: undefined })).toMatchObject({
    exportStatus: 'UNKNOWN', cannotExportReason: null, canExport: true,
  });
  expect(receiptStatus({ ...validReceipt, exportStatus: 'OUTCOME_UNKNOWN' })).toMatchObject({
    exportStatus: 'OUTCOME_UNKNOWN', cannotExportReason: 'EXPORT_OUTCOME_UNKNOWN', canExport: false,
  });
});

it('allows explicitly unknown history only with completed processing and valid VAT', () => {
  expect(receiptStatus({ ...validReceipt, exportStatus: 'UNKNOWN' }).canExport).toBe(true);
  expect(receiptStatus({ ...validReceipt, exportStatus: 'UNKNOWN', processingStatus: 'FAILED' }).canExport).toBe(false);
  expect(receiptStatus({ ...validReceipt, exportStatus: 'UNKNOWN', vatAmount: 19 }).canExport).toBe(false);
});

it('blocks pending quota even when financial validation passes', () => {
  expect(receiptStatus({ ...validReceipt, quotaPending: true })).toMatchObject({ canExport: false, cannotExportReason: 'QUOTA_PENDING' });
});
it('keeps an export queue error separate from OCR processing errors', () => {
  expect(jobStatus({ status: 'error', processingStatus: 'COMPLETED', processingError: null, currentStage: 'EXPORT', error: 'Workbook busy' }))
    .toMatchObject({ processingStatus: 'COMPLETED', processingError: null, queueError: 'Workbook busy' });
});
