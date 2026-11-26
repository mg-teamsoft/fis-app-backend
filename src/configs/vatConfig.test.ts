import { afterEach, describe, expect, it } from '@jest/globals';
import { getVatRates, parseVatRates, vatHeaders, workbookVatRates } from './vatConfig';
import { vatExcelColumns } from '../utils/vatBreakdown';

const original = process.env.VAT_RATES;
afterEach(() => {
  if (original === undefined) delete process.env.VAT_RATES;
  else process.env.VAT_RATES = original;
});
describe('configurable VAT rates', () => {
  it('defaults to existing rates', () => expect(parseVatRates()).toEqual([1, 10, 20]));
  it('normalizes duplicates and decimal rates', () => {
    expect(parseVatRates('20, 2.5, 8, 8, 0')).toEqual([0, 2.5, 8, 20]);
  });
  it.each(['', '1,,20', 'abc', '-1,20', '101', 'Infinity'])('rejects invalid configuration %s', value => {
    expect(() => parseVatRates(value)).toThrow();
  });
  it('changes both headers and amounts without changing code', () => {
    process.env.VAT_RATES = '2,8,18,25';
    expect(getVatRates()).toEqual([2, 8, 18, 25]);
    expect(vatHeaders()).toEqual(['KDV %2', 'KDV %8', 'KDV %18', 'KDV %25']);
    expect(vatExcelColumns({ vatBreakdown: [{ vatRate: 8, vatAmount: 12 }] })).toEqual([0, 12, 0, 0]);
  });
  it('retains historical column order when adding new rates', () => {
    process.env.VAT_RATES = '2,8,18';
    expect(workbookVatRates(['KDV %1', 'KDV %10', 'KDV %20'])).toEqual([1, 10, 20, 2, 8, 18]);
  });
});
