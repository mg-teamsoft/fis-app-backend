const DEFAULT_VAT_RATES = [1, 10, 20];

export function parseVatRates(value?: string): number[] {
  if (value === undefined) return [...DEFAULT_VAT_RATES];
  const parts = value.split(',').map(part => part.trim());
  const rates = parts.map(Number);
  if (parts.some(part => !part) || rates.some(rate => !Number.isFinite(rate) || rate < 0 || rate > 100)) {
    throw new Error('VAT_RATES must be a comma-separated list of rates between 0 and 100');
  }
  return [...new Set(rates)].sort((a, b) => a - b);
}

export function getVatRates(): number[] {
  return parseVatRates(process.env.VAT_RATES);
}

export function vatHeaders(rates: readonly number[] = getVatRates()): string[] {
  return rates.map(rate => `KDV %${rate}`);
}

/** Keep historical columns in append-only workbooks when configured rates change. */
export function workbookVatRates(headers: unknown[]): number[] {
  const historical = headers.flatMap(header => {
    const match = typeof header === 'string' ? /^KDV %(\d+(?:\.\d+)?)$/.exec(header) : null;
    return match ? [Number(match[1])] : [];
  });
  return [...new Set([...historical, ...getVatRates()])];
}
