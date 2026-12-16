import { parseTransactionDate } from './receiptMapper';

/** A receipt date is a calendar day; do not interpret a date-picker value in host time. */
export function receiptEditDate(value: unknown): Date | null {
  if (typeof value === 'string') {
    const input = value.trim();
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(input);
    if (iso) {
      const check = input.includes('T') && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(input) ? `${input}Z` : input;
      if (!Number.isFinite(new Date(check).getTime())) return null;
      return parseTransactionDate(`${iso[3]}.${iso[2]}.${iso[1]}`);
    }
  }
  return parseTransactionDate(value);
}

/** Do not rewrite identity fields for a repeated edit of the same receipt. */
export function omitUnchangedReceiptFields(changes: Record<string, any>, current: Record<string, any>) {
  for (const key of Object.keys(changes)) {
    const requested = changes[key];
    const stored = current[key];
    if (key === 'transactionDate') {
      const a = receiptEditDate(requested);
      const b = receiptEditDate(stored);
      if (a && b && a.getTime() === b.getTime()) delete changes[key];
    } else if (key === 'vatBreakdown') {
      const canonical = (value: any) => Array.isArray(value) ? JSON.stringify(value
        .map(row => ({ vatRate: row.vatRate, vatAmount: row.vatAmount }))
        .sort((a, b) => a.vatRate - b.vatRate)) : undefined;
      if (canonical(requested) === canonical(stored)) delete changes[key];
    } else if (typeof requested === 'string' && typeof stored === 'string') {
      if (requested.trim() === stored.trim()) delete changes[key];
    } else if (requested === stored || (key === 'businessTaxNo' && requested == null && stored == null)) {
      delete changes[key];
    }
  }
}
