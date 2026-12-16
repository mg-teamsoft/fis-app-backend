import { VatDetail } from '../types/receiptTypes';

/** Discounted gross totals remain sufficient when every printed tax rate is known. */
export function verifiedSingleRateVat(gross: number | null, vat: number | null,
  printedRates: number[], ratesComplete: boolean): VatDetail[] | null {
  const rates = [...new Set(printedRates)];
  if (!ratesComplete || rates.length !== 1 || gross === null || vat === null ||
      !Number.isFinite(gross) || !Number.isFinite(vat) || gross <= 0 || vat < 0 || vat > gross) return null;
  const rate = rates[0];
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return null;
  const grossCents = Math.round(gross * 100);
  const vatCents = Math.round(vat * 100);
  if (!Number.isSafeInteger(grossCents) || !Number.isSafeInteger(vatCents)) return null;
  if (Math.abs(gross * 100 - grossCents) > 0.000001 || Math.abs(vat * 100 - vatCents) > 0.000001) return null;
  if (rate === 0 && vatCents !== 0) return null;
  const expectedVatCents = Math.round(grossCents * rate / (100 + rate));
  if (Math.abs(expectedVatCents - vatCents) > 1) return null;
  return [{ vatRate: rate, vatAmount: vat }];
}
