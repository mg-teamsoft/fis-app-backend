import { expect, it } from '@jest/globals';
import { blockingExtractionWarnings, optionalBusinessTaxNo } from './receiptValidationPolicy';

it.each([null, undefined, '', 'null', '123', '123456789012', 'VKN 1234567890'])('treats unreadable/absent optional VKN as missing: %j', input => {
  expect(optionalBusinessTaxNo(input)).toBeNull();
});
it('preserves valid seller identifiers and leading zeros', () => {
  expect(optionalBusinessTaxNo(' 0123456789 ')).toBe('0123456789');
  expect(optionalBusinessTaxNo('12345678901')).toBe('12345678901');
});
it('ignores only the historical optional-field warning', () => {
  expect(blockingExtractionWarnings(['invalid_business_tax_number'])).toEqual([]);
  expect(blockingExtractionWarnings(['vat_evidence_incomplete', 'invalid_business_tax_number', 'vat_rate_calculated']))
    .toEqual(['vat_evidence_incomplete', 'vat_rate_calculated']);
  expect(blockingExtractionWarnings(['new_unknown_warning'])).toEqual(['new_unknown_warning']);
});
it('does not silently accept malformed warning metadata', () => {
  expect(blockingExtractionWarnings('invalid_business_tax_number')).toEqual(['invalid_extraction_warnings']);
  expect(blockingExtractionWarnings([null])).toEqual(['invalid_extraction_warnings']);
});
