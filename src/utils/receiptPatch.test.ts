import { afterEach, expect, it } from '@jest/globals';
import { omitUnchangedReceiptFields, receiptEditDate } from './receiptPatch';

const previousZone = process.env.TZ;
afterEach(() => {
  if (previousZone === undefined) delete process.env.TZ;
  else process.env.TZ = previousZone;
});
it.each(['UTC', 'Europe/Istanbul', 'America/Los_Angeles'])('keeps the submitted receipt calendar day in %s', zone => {
  process.env.TZ = zone;
  for (const input of ['2026-12-01T00:00:00.000', '2026-12-01T00:00:00.000+03:00', '2026-12-01', '01.12.2026'])
    expect(receiptEditDate(input)?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
});
it.each(['2026-02-30', '31.11.2026', '2026-13-01', 'not-a-date', null, {}])('rejects invalid financial date %j', input => {
  expect(receiptEditDate(input)).toBeNull();
});
it('removes unchanged scalar, trimmed identity, same-day date and reordered VAT detail fields', () => {
  const current = { businessName: 'Market', receiptNumber: '0009', transactionDate: new Date('2026-12-01T12:21:00Z'),
    vatAmount: 21, vatBreakdown: [{ vatRate: 1, vatAmount: 1 }, { vatRate: 20, vatAmount: 20 }] };
  const changes = { businessName: ' Market ', receiptNumber: '0009', transactionDate: '2026-12-01T00:00:00.000',
    vatAmount: 21, vatBreakdown: [{ vatRate: 20, vatAmount: 20 }, { vatRate: 1, vatAmount: 1 }], paymentType: 'Nakit' };
  omitUnchangedReceiptFields(changes, current);
  expect(changes).toEqual({ paymentType: 'Nakit' });
  expect(current.transactionDate.toISOString()).toBe('2026-12-01T12:21:00.000Z');
});
it('keeps a real identity or amount change, including leading zeros', () => {
  const changes = { receiptNumber: '0009', vatAmount: 4.91 };
  omitUnchangedReceiptFields(changes, { receiptNumber: '9', vatAmount: 4.90 });
  expect(changes).toEqual({ receiptNumber: '0009', vatAmount: 4.91 });
});
