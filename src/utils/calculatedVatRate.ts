import { getVatRates } from '../configs/vatConfig';
import { ReceiptData } from '../types/receiptTypes';

/** Effective rate from gross/VAT totals, not proof of a single printed tax rate. */
export function withCalculatedVatRate(receipt: ReceiptData): ReceiptData {
  if (receipt.vatRateSource === 'multiple' || receipt.transactionType?.kdvRate != null || receipt.vatBreakdown?.length) return receipt;
  const gross = receipt.totalAmount;
  const vat = receipt.kdvAmount;
  if (typeof gross !== 'number' || !Number.isFinite(gross) || gross <= 0 ||
      typeof vat !== 'number' || !Number.isFinite(vat) || vat < 0 || vat >= gross) return receipt;
  const effective = vat / (gross - vat) * 100;
  if (!Number.isFinite(effective) || effective > 100) return receipt;
  // Allow for cent rounding in printed totals. Use a configured rate only if
  // exactly one candidate reproduces the VAT amount within one cent.
  const candidates = vat === 0 ? [0] : getVatRates().filter(rate => rate > 0 &&
    Math.abs(Math.round(gross * rate / (100 + rate) * 100) - Math.round(vat * 100)) <= 1);
  const kdvRate = candidates.length === 1 ? candidates[0] : Math.round(effective * 10000) / 10000;
  return {
    ...receipt,
    transactionType: { type: receipt.transactionType?.type ?? null, kdvRate },
    vatRateSource: 'calculated',
    extractionWarnings: [...new Set([...(receipt.extractionWarnings ?? []), 'vat_rate_calculated'])],
  };
}
