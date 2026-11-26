import { describe, it, expect } from '@jest/globals';
import { getVatBreakdown, validateVatBreakdown, vatExcelColumns, vatTotal } from './vatBreakdown';

describe('VAT details', () => {
  const details = [{ vatRate: 1, vatAmount: 1.25 }, { vatRate: 10, vatAmount: 10 }, { vatRate: 20, vatAmount: 20 }];
  it('exports each rate independently and preserves other dynamic rates', () => {
    expect(vatExcelColumns({ vatBreakdown: [...details, { vatRate: 5, vatAmount: 4 }] })).toEqual([1.25, 10, 20]);
    expect(vatTotal(details)).toBe(31.25);
  });
  it('supports old records without inventing unknown rates', () => {
    expect(vatExcelColumns({ vatRate: 10, vatAmount: 9 })).toEqual([0, 9, 0]);
    expect(getVatBreakdown({ vatAmount: 30 })).toEqual([]);
  });
  it.each<unknown>([null, {}, [{ vatRate: 10, vatAmount: -1 }], [{ vatRate: 101, vatAmount: 2 }],
    [{ vatRate: 10, vatAmount: 1 }, { vatRate: 10, vatAmount: 2 }]])('rejects invalid details %j', value => {
    expect(() => validateVatBreakdown(value)).toThrow();
  });
});
