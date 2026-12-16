import { expect, it } from '@jest/globals';
import { verifiedSingleRateVat } from './singleRateVat';

it('verifies IMG_7007 post-discount totals against the complete printed 20% rate', () => {
  expect(verifiedSingleRateVat(1516.79, 252.8, [20], true)).toEqual([{ vatRate: 20, vatAmount: 252.8 }]);
});
it('accepts repeat observations of the same printed rate and old/decimal/zero rates', () => {
  expect(verifiedSingleRateVat(120, 20, [20, 20], true)).toEqual([{ vatRate: 20, vatAmount: 20 }]);
  expect(verifiedSingleRateVat(108, 8, [8], true)).toEqual([{ vatRate: 8, vatAmount: 8 }]);
  expect(verifiedSingleRateVat(102.5, 2.5, [2.5], true)).toEqual([{ vatRate: 2.5, vatAmount: 2.5 }]);
  expect(verifiedSingleRateVat(100, 0, [0], true)).toEqual([{ vatRate: 0, vatAmount: 0 }]);
});
it.each([
  [1516.79, 252.8, [20], false], [1516.79, 252.8, [], true],
  [1516.79, 252.8, [10, 20], true], [1516.79, 252.8, [10], true],
  [1516.79, 250, [20], true], [null, 252.8, [20], true], [1516.79, null, [20], true],
  [0, 0, [20], true], [120, -20, [20], true], [120, 200, [20], true],
  [120, 20, [101], true], [Infinity, 20, [20], true], [120, NaN, [20], true],
  [120, 20, [0], true], [120.001, 20, [20], true],
] as [number | null, number | null, number[], boolean][])
('does not verify missing, mixed, conflicting or invalid evidence: %j', (gross, vat, rates, complete) => {
  expect(verifiedSingleRateVat(gross, vat, rates, complete)).toBeNull();
});
