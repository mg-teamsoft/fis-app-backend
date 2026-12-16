import { ReceiptData } from '../types/receiptTypes';
import { withCalculatedVatRate } from './calculatedVatRate';
import { documentDisposition } from './documentDisposition';

const rate = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;

/** Stable public shape, also for older saved OCR payloads with missing optional keys. */
export function receiptResponse(receipt: ReceiptData): ReceiptData & ReturnType<typeof documentDisposition> {
  receipt = withCalculatedVatRate(receipt);
  const details = receipt.vatBreakdown ?? [];
  const rates = [...new Set(details.map(d => rate(d.vatRate)).filter((r): r is number => r !== null))];
  const existingRate = rate(receipt.transactionType?.kdvRate);
  const incomplete = receipt.extractionWarnings?.includes('vat_evidence_incomplete');
  const kdvRate = receipt.vatRateSource === 'multiple' || rates.length > 1 ? null : rates.length === 1 && !(incomplete && existingRate === null)
    ? rates[0] : existingRate;
  return {
    ...documentDisposition(receipt),
    vatRateSource: receipt.vatRateSource ?? (rates.length > 1 ? 'multiple' : kdvRate !== null ? 'extracted' : 'unknown'),
    businessName: receipt.businessName ?? null,
    businessTaxNo: receipt.businessTaxNo ?? null,
    transactionDate: receipt.transactionDate ?? null,
    receiptNumber: receipt.receiptNumber ?? null,
    products: receipt.products ?? [],
    kdvAmount: receipt.kdvAmount ?? null,
    totalAmount: receipt.totalAmount ?? null,
    transactionType: { type: receipt.transactionType?.type ?? null, kdvRate },
    paymentType: receipt.paymentType ?? null,
    vatBreakdown: details,
    extractionWarnings: receipt.extractionWarnings ?? [],
  };
}
