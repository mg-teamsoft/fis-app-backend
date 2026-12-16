import { VatDetail } from '../types/receiptTypes';

type ItemVatRow = { rate: number; grossAmount: number | null };
const cents = (amount: number) => Math.round(amount * 100);

/** Use complete product evidence only if both printed fiscal totals corroborate it. */
export function verifiedItemVat(rows: ItemVatRow[], complete: boolean, gross: number | null, vat: number | null): VatDetail[] | null {
  if (!complete || !rows.length || gross === null || vat === null || !Number.isFinite(gross) ||
      !Number.isFinite(vat) || gross <= 0 || vat < 0 || vat > gross) return null;
  const grouped = new Map<number, number>();
  let totalCents = 0;
  for (const row of rows) {
    if (!Number.isFinite(row.rate) || row.rate < 0 || row.rate > 100 || row.grossAmount === null ||
        !Number.isFinite(row.grossAmount) || row.grossAmount < 0) return null;
    const amountCents = cents(row.grossAmount);
    if (!Number.isSafeInteger(amountCents) || Math.abs(row.grossAmount * 100 - amountCents) > 0.000001) return null;
    totalCents += amountCents;
    grouped.set(row.rate, (grouped.get(row.rate) ?? 0) + amountCents);
  }
  if (!Number.isSafeInteger(totalCents) || Math.abs(totalCents - cents(gross)) > 1) return null;
  const details = [...grouped].sort(([a], [b]) => a - b).map(([vatRate, grossCents]) => ({
    vatRate, vatAmount: Math.round(grossCents * vatRate / (100 + vatRate)) / 100,
  }));
  if (Math.abs(details.reduce((sum, d) => sum + cents(d.vatAmount), 0) - cents(vat)) > 1) return null;
  return details;
}
