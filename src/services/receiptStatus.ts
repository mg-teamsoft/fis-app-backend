import { manualRetryAllowed } from './jobRetry';
import { getVatBreakdown, validateVatBreakdown, vatTotal } from '../utils/vatBreakdown';
import { ReceiptData } from '../types/receiptTypes';
import { documentDisposition } from '../utils/documentDisposition';
import { blockingExtractionWarnings } from '../utils/receiptValidationPolicy';

export const processingStatuses = ['PENDING', 'PROCESSING', 'COMPLETED', 'REVIEW_REQUIRED', 'FAILED', 'REJECTED'] as const;
export const exportStatuses = ['NOT_EXPORTED', 'EXPORTING', 'EXPORTED', 'FAILED', 'UNKNOWN', 'OUTCOME_UNKNOWN'] as const;
// Shared by the API eligibility check and the atomic export reservation.
export const exportableStatuses = ['NOT_EXPORTED', 'FAILED', 'UNKNOWN'] as const;
export type ProcessingStatus = typeof processingStatuses[number];
export type ExportStatus = typeof exportStatuses[number];
export type ReceiptError = { errorStage: string; errorCode: string; errorMessage: string };
const error = (errorCode: string, errorMessage: string): ReceiptError => ({ errorStage: 'VALIDATION', errorCode, errorMessage });

export function validateReceipt(r: any): ReceiptError | null {
  const warnings = blockingExtractionWarnings(r.extractionWarnings);
  for (const key of ['businessName', 'receiptNumber', 'transactionType', 'paymentType']) {
    if (typeof r[key] !== 'string' || !r[key].trim() || ['Bilinmiyor', 'Bilinmeyen Şirket'].includes(r[key]))
      return error('REQUIRED_FIELD', `${key} is required`);
  }
  if (!r.transactionDate || !Number.isFinite(new Date(r.transactionDate).getTime()))
    return error('INVALID_DATE', 'transactionDate must be a valid date');
  if (typeof r.totalAmount !== 'number' || !Number.isFinite(r.totalAmount) || r.totalAmount <= 0 ||
      typeof r.vatAmount !== 'number' || !Number.isFinite(r.vatAmount) || r.vatAmount < 0 || r.vatAmount > r.totalAmount)
    return error('INVALID_AMOUNT', 'Invalid totalAmount or vatAmount');
  // Legacy mapper fallback 0 is not evidence of a printed zero VAT rate.
  if (!r.vatBreakdown?.length && warnings.includes('vat_evidence_incomplete'))
    return error('VAT_EVIDENCE_INCOMPLETE', 'Printed VAT rate or breakdown could not be verified');
  if (typeof r.vatRate !== 'number' || !Number.isFinite(r.vatRate) || r.vatRate < 0 || r.vatRate > 100)
    return error('VAT_INCONSISTENT', 'Invalid vatRate');
  try {
    const details = validateVatBreakdown(getVatBreakdown(r));
    if (!details.length || Math.abs(vatTotal(details) - r.vatAmount) > 0.010001)
      return error('VAT_INCONSISTENT', 'VAT breakdown must match vatAmount');
    if (details.length === 1 && details[0].vatRate !== r.vatRate)
      return error('VAT_INCONSISTENT', 'vatRate must match the single VAT detail');
    if (details.some(d => d.vatRate === 0 && d.vatAmount !== 0))
      return error('VAT_INCONSISTENT', 'Zero rate must have zero VAT');
    const taxableGross = details.reduce((sum, d) => sum + (d.vatRate ? d.vatAmount * (1 + 100 / d.vatRate) : 0), 0);
    const tolerance = Math.max(0.02, details.reduce((sum, d) => sum + (d.vatRate ? 0.005 * (1 + 100 / d.vatRate) : 0), 0));
    if (taxableGross - r.totalAmount > tolerance || (!details.some(d => d.vatRate === 0) && Math.abs(taxableGross - r.totalAmount) > tolerance))
      return error('VAT_INCONSISTENT', 'VAT taxable amounts are inconsistent with total');
  } catch (e: any) { return error('VAT_INCONSISTENT', e.message); }
  if (warnings.length) return error('EXTRACTION_WARNING', warnings.join('; '));
  return null;
}

export function processingFields(r: any) {
  const processingError = validateReceipt(r);
  return { processingStatus: processingError ? 'REVIEW_REQUIRED' : 'COMPLETED', processingError, processedAt: new Date() };
}

export function receiptStatus(r: any) {
  // Never infer a historical export from the existence of a receipt.
  const processingStatus: ProcessingStatus = r.processingStatus ?? (validateReceipt(r) ? 'REVIEW_REQUIRED' : 'COMPLETED');
  const exportStatus: ExportStatus = r.exportStatus ?? 'UNKNOWN';
  const validationError = validateReceipt(r);
  const cannotExportReason = r.quotaPending ? 'QUOTA_PENDING' : processingStatus !== 'COMPLETED' ? 'PROCESSING_NOT_COMPLETED'
    : validationError?.errorCode ?? (!(exportableStatuses as readonly string[]).includes(exportStatus) ? `EXPORT_${exportStatus}` : null);
  return { processingStatus, needsReview: processingStatus === 'REVIEW_REQUIRED', exportStatus, canExport: cannotExportReason === null, cannotExportReason,
    processingError: r.processingError ?? validationError, exportError: r.exportError ?? null,
    processedAt: r.processedAt ?? null, exportedAt: r.exportedAt ?? null, exportAttemptCount: r.exportAttemptCount ?? 0 };
}

export function receiptToExcelData(r: any): ReceiptData {
  return { businessName: r.businessName, businessTaxNo: r.businessTaxNo ?? null,
    receiptNumber: r.receiptNumber, transactionDate: new Date(r.transactionDate).toISOString().slice(0, 10),
    totalAmount: r.totalAmount, kdvAmount: r.vatAmount, vatBreakdown: getVatBreakdown(r),
    transactionType: { type: r.transactionType, kdvRate: r.vatRate }, paymentType: r.paymentType, products: [] };
}

export function jobStatus(j: any) {
  const processingStatus = j.processingStatus ?? ({ queued: 'PENDING', processing: 'PROCESSING', error: 'FAILED', done: 'REVIEW_REQUIRED' } as any)[j.status];
  return { ...documentDisposition(j.receipt), canRetry: manualRetryAllowed(j), analysisAttemptCount: j.analysisAttemptCount ?? 0, exportAttemptCount: j.exportAttemptCount ?? 0,
    workbookBusyCount: j.workbookBusyCount ?? 0, manualRetryCount: j.manualRetryCount ?? 0, queueErrorCode: j.queueErrorCode ?? null,
    queueError: j.error ?? null, autoExportResult: j.autoExportResult ?? null, stageHistory: j.stageHistory ?? [], scanMode: j.scanMode ?? 'STANDARD', clientScanId: j.clientScanId ?? null,
    autoExport: j.autoExport ?? false, queueState: j.queueState ?? null, currentStage: j.currentStage ?? null,
    attemptCount: j.attemptCount ?? 0, maxAttempts: j.maxAttempts ?? null, nextRetryAt: j.queueState === 'RETRY' ? j.nextRetryAt : null,
    receiptId: j.receiptId ?? null, duplicateReceipt: j.duplicateReceipt ?? false,
    processingStatus, processingError: j.processingError ?? (j.error && j.currentStage !== 'EXPORT' ? { errorStage: 'PROCESSING', errorCode: 'PROCESSING_FAILED', errorMessage: j.error } : null), processedAt: j.finishedAt ?? null };
}
