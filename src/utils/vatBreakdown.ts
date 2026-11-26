import { getVatRates } from "../configs/vatConfig";
import { VatDetail } from '../types/receiptTypes';

/** Validate explicit details without guessing a rate from the receipt total. */
export function validateVatBreakdown(value: unknown): VatDetail[] {
  if (!Array.isArray(value)) throw new Error('vatBreakdown must be an array');
  const rates = new Set<number>();
  return value.map((item) => {
    if (!item || typeof item.vatRate !== 'number' || !Number.isFinite(item.vatRate) || item.vatRate < 0 || item.vatRate > 100 ||
        typeof item.vatAmount !== 'number' || !Number.isFinite(item.vatAmount) || item.vatAmount < 0) {
      throw new Error('Each VAT detail requires a rate between 0 and 100 and a non-negative amount');
    }
    if (rates.has(item.vatRate)) throw new Error('VAT rates must be unique');
    rates.add(item.vatRate);
    return { vatRate: item.vatRate, vatAmount: item.vatAmount };
  });
}

export function getVatBreakdown(receipt: {
  vatBreakdown?: VatDetail[]; vatRate?: number | null; vatAmount?: number | null;
  kdvAmount?: number | null; transactionType?: { kdvRate: number | null } | string | null;
}): VatDetail[] {
  if (receipt.vatBreakdown?.length) return receipt.vatBreakdown;
  const rate = receipt.vatRate ?? (typeof receipt.transactionType === 'object' ? receipt.transactionType?.kdvRate : undefined);
  const amount = receipt.vatAmount ?? receipt.kdvAmount;
  return typeof rate === 'number' && typeof amount === 'number'
    ? [{ vatRate: rate, vatAmount: amount }] : [];
}

export function vatTotal(details: VatDetail[]): number {
  return Math.round(details.reduce((sum, item) => sum + item.vatAmount, 0) * 100) / 100;
}

export function vatExcelColumns(receipt: Parameters<typeof getVatBreakdown>[0], rates: readonly number[] = getVatRates()): number[] {
  const details = getVatBreakdown(receipt);
  return rates.map(rate => vatTotal(details.filter(item => item.vatRate === rate)));
}
