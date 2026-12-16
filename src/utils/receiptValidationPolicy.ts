/** Seller tax identity is optional; never retain an unreadable or malformed value. */
export function optionalBusinessTaxNo(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return /^\d{10,11}$/.test(normalized) ? normalized : null;
}

/** Ignore the historical warning for an optional field; keep financial warnings blocking. */
export function blockingExtractionWarnings(warnings?: unknown): string[] {
  if (warnings == null) return [];
  if (!Array.isArray(warnings) || warnings.some(warning => typeof warning !== 'string'))
    return ['invalid_extraction_warnings'];
  return warnings.filter(warning => warning !== 'invalid_business_tax_number');
}
