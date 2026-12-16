import { expect, it } from '@jest/globals';
import { verifiedItemVat } from './receiptItemVat';

const rows = [{ rate: 1, grossAmount: 1200 }, { rate: 10, grossAmount: 142.93 }];
const expected = [{ vatRate: 1, vatAmount: 11.88 }, { vatRate: 10, vatAmount: 12.99 }];
it('calculates the supplied pharmacy receipt from product gross amounts and printed totals', () => {
  expect(verifiedItemVat(rows, true, 1342.93, 24.87)).toEqual(expected);
});
it('groups repeated product rates without treating them as duplicate summary rows', () => {
  expect(verifiedItemVat([{ rate: 1, grossAmount: 600 }, { rate: 1, grossAmount: 600 }, rows[1]],
    true, 1342.93, 24.87)).toEqual(expected);
});
it.each([
  [rows, false, 1342.93, 24.87], [rows, true, 1342.93, 36.75], [rows, true, 1400, 24.87],
  [rows, true, null, 24.87], [rows, true, 1342.93, null], [[], true, 1342.93, 24.87],
  [[{ rate: 1, grossAmount: null }], true, 1200, 11.88],
  [[{ rate: 1, grossAmount: -1200 }], true, 1200, 11.88],
  [[{ rate: 1, grossAmount: 1200.001 }], true, 1200, 11.88],
  [[{ rate: 101, grossAmount: 1200 }], true, 1200, 11.88],
] as [Parameters<typeof verifiedItemVat>[0], boolean, number | null, number | null][])
('does not approve incomplete, inconsistent or unrepresentable product evidence (%j)', (items, complete, gross, vat) => {
  expect(verifiedItemVat(items, complete, gross, vat)).toBeNull();
});
it('supports explicit zero, older and decimal rates without a hardcoded rate list', () => {
  expect(verifiedItemVat([{ rate: 0, grossAmount: 10 }, { rate: 2.5, grossAmount: 102.5 }], true, 112.5, 2.5))
    .toEqual([{ vatRate: 0, vatAmount: 0 }, { vatRate: 2.5, vatAmount: 2.5 }]);
});
