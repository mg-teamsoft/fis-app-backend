import { ReceiptData, VatDetail } from '../types/receiptTypes';
import { vatTotal } from './vatBreakdown';
import { blockingExtractionWarnings, optionalBusinessTaxNo } from './receiptValidationPolicy';

const money = '(?:\\d{1,3}(?:\\.\\d{3})+|\\d+)[,.]\\d{2}';
function amount(text: string): number {
  return Number(text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text);
}
const cents = (n: number) => Math.round(n * 100);

/** Recover fragmented columns only when arithmetic produces one complete assignment. */
function fragmentedTable(lines: string[], header: number, total: number, explicitVat: number | null): VatDetail[] | null {
  const table: string[] = [];
  for (const line of lines.slice(header, header + 10)) {
    // OCR can attach the final VAT cell to the cashier label; retain that cell only.
    if (/KAS[İI]YER|POS|PROV[İI]ZYON|MERS[İI]S|EMV|TOPLAM/i.test(line) && table.length) {
      table.push((line.match(new RegExp(money, 'g')) ?? []).join(' '));
      break;
    }
    table.push(line);
  }
  const text = table.join(' ');
  const rates = [...new Set([...text.matchAll(/%(\d{1,3}(?:[.,]\d+)?)/g)].map(match => Number(match[1].replace(',', '.'))))];
  const values = (text.match(new RegExp(money, 'g')) ?? []).map(amount);
  if (!rates.length || rates.length > 6 || rates.some(rate => rate <= 0 || rate > 100) || values.length !== rates.length * 2) return null;
  // A missing TOPKDV label is allowed only if the computed VAT also appears in the fiscal summary.
  const summaryValues = lines.slice(Math.max(0, header - 8), header)
    .flatMap(line => (line.match(new RegExp(money, 'g')) ?? []).map(amount));
  const solutions = new Map<string, VatDetail[]>();
  let visits = 0;
  let exhausted = false;
  function search(index: number, used: Set<number>, details: VatDetail[], gross: number) {
    if (++visits > 10000) { exhausted = true; return; }
    if (solutions.size > 1) return;
    if (index === rates.length) {
      const sum = vatTotal(details);
      if (Math.abs(cents(gross) - cents(total)) > 1) return;
      if (explicitVat !== null ? Math.abs(cents(sum) - cents(explicitVat)) > 1 :
          !summaryValues.some(value => cents(value) === cents(sum))) return;
      solutions.set(JSON.stringify(details), details);
      return;
    }
    const rate = rates[index];
    for (let g = 0; g < values.length; g++) {
      if (used.has(g)) continue;
      for (let v = 0; v < values.length; v++) {
        if (g === v || used.has(v) || values[v] > values[g] ||
            Math.abs(cents(values[g] * rate / (100 + rate)) - cents(values[v])) > 1) continue;
        search(index + 1, new Set([...used, g, v]), [...details, { vatRate: rate, vatAmount: values[v] }], gross + values[g]);
      }
    }
  }
  search(0, new Set(), [], 0);
  return !exhausted && solutions.size === 1 ? [...solutions.values()][0] : null;
}

/** Reconcile item-printed VAT only when every gross amount is accounted for. */
function singleRateItems(lines: string[], total: number | null, explicitVat: number | null): VatDetail | null {
  if (total === null || !Number.isFinite(total) || total <= 0 || explicitVat === null) return null;
  const summary = lines.findIndex(line => /^\s*TOP\s*KDV\b/i.test(line));
  if (summary < 0) return null;
  const fiscal = lines.slice(0, summary);
  const printedTotals = lines.flatMap(line => {
    const match = new RegExp(`^\\s*TOPLAM\\s*[:|*\\s]*(${money})\\s*(?:TL)?\\s*$`, 'i').exec(line);
    return match ? [amount(match[1])] : [];
  });
  if (new Set(printedTotals).size !== 1 || cents(printedTotals[0]) !== cents(total)) return null;
  const rates = [...new Set(fiscal.flatMap(line => [...line.matchAll(/%\s*(\d{1,3}(?:[.,]\d+)?)/g)]
    .map(match => Number(match[1].replace(',', '.')))))];
  if (rates.length !== 1 || rates[0] < 0 || rates[0] > 100) return null;
  let grossCents = 0, itemCount = 0, started = false;
  for (const line of fiscal) {
    const item = new RegExp(`^.+%\\s*(\\d{1,3}(?:[.,]\\d+)?)\\s*(?:\\|\\s*)?\\*?(${money})\\s*(?:TL)?\\s*$`, 'i').exec(line);
    if (item) {
      if (Number(item[1].replace(',', '.')) !== rates[0]) return null;
      grossCents += cents(amount(item[2]));
      itemCount++;
      started = true;
    } else if (started && new RegExp(money).test(line)) {
      // Quantity/unit-price helpers are not additional purchased gross amounts.
      const quantity = new RegExp(`^\\s*\\d+(?:[.,]\\d+)?\\s*ADET\\s*[X×]\\s*${money}\\s*(?:TL)?\\s*$`, 'i');
      if (!quantity.test(line)) return null;
    }
  }
  if (!itemCount || grossCents !== cents(total) ||
      Math.abs(cents(total * rates[0] / (100 + rates[0])) - cents(explicitVat)) > 1) return null;
  return { vatRate: rates[0], vatAmount: explicitVat };
}

/** Only use explicit, internally consistent fiscal evidence, never expected fixture values. */
export function reconcileReceiptOcr(receipt: ReceiptData, lines: string[]): ReceiptData {
  const warnings = blockingExtractionWarnings(receipt.extractionWarnings);
  const result = { ...receipt };
  const nameTokens = result.businessName?.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(/\s+/);
  const legalSuffixTokens = new Set(['TIC', 'TICARET', 'A', 'S', 'AS', 'LTD', 'STI', 'LIMITED', 'ANONIM', 'SIRKETI', 'VE', 'SAN', 'SANAYI']);
  if (nameTokens?.length && nameTokens.every(token => legalSuffixTokens.has(token))) {
    result.businessName = null;
    warnings.push('incomplete_business_name');
  }
  result.businessTaxNo = optionalBusinessTaxNo(result.businessTaxNo);
  const totals = lines.flatMap(line => {
    const match = new RegExp(`^\\s*TOP\\s*KDV\\s*[:|*\\s]*(${money})\\s*(?:TL)?\\s*$`, 'i').exec(line);
    return match ? [amount(match[1])] : [];
  });
  const uniqueTotals = [...new Set(totals)];
  const explicitVat = uniqueTotals.length === 1 ? uniqueTotals[0] : null;
  if (explicitVat !== null) {
    if (result.kdvAmount !== null && cents(result.kdvAmount) !== cents(explicitVat)) warnings.push('model_vat_disagrees_with_ocr');
    result.kdvAmount = explicitVat;
  }

  const header = lines.findIndex(line => /KDV/i.test(line) && /DAH[İI]L/i.test(line) && /ORAN/i.test(line));
  const details: VatDetail[] = [];
  const gross: number[] = [];
  if (header >= 0) {
    for (const line of lines.slice(header + 1)) {
      const row = new RegExp(`^\\s*%?(\\d{1,3}(?:[.,]\\d+)?)\\s*%?\\s*(?:\\|\\s*)?\\*?(${money})\\s*(?:\\|\\s*|\\s+)\\*?(${money})\\s*(?:TL)?\\s*$`).exec(line);
      if (!row) { if (details.length) break; else if (!line.trim()) continue; else break; }
      const rate = Number(row[1].replace(',', '.'));
      const inclusive = amount(row[2]);
      const vat = amount(row[3]);
      if (rate < 0 || rate > 100 || details.some(item => item.vatRate === rate) ||
          Math.abs(cents(inclusive * rate / (100 + rate)) - cents(vat)) > 1) break;
      details.push({ vatRate: rate, vatAmount: vat });
      gross.push(inclusive);
    }
  }
  // Require printed TOPKDV and receipt total to corroborate the whole table.
  if (details.length && explicitVat !== null && result.totalAmount !== null &&
      Math.abs(cents(vatTotal(details)) - cents(explicitVat)) <= 1 &&
      Math.abs(cents(gross.reduce((sum, n) => sum + n, 0)) - cents(result.totalAmount)) <= 1) {
    result.vatBreakdown = details;
    if (result.transactionType) result.transactionType = { ...result.transactionType, kdvRate: details.length === 1 ? details[0].vatRate : null };
  } else if (header >= 0) {
    const recovered = result.totalAmount !== null ? fragmentedTable(lines, header, result.totalAmount, explicitVat) : null;
    if (recovered) {
      result.vatBreakdown = recovered;
      result.kdvAmount = explicitVat ?? vatTotal(recovered);
      if (receipt.kdvAmount !== null && cents(receipt.kdvAmount) !== cents(result.kdvAmount)) warnings.push('model_vat_disagrees_with_ocr');
      if (explicitVat === null) warnings.push('vat_total_label_unreadable');
      if (result.transactionType) result.transactionType = { ...result.transactionType, kdvRate: recovered.length === 1 ? recovered[0].vatRate : null };
    } else warnings.push('vat_table_not_verified');
  }
  if (header < 0 && new Set((result.vatBreakdown ?? []).map(detail => detail.vatRate)).size <= 1) {
    const verified = singleRateItems(lines, result.totalAmount, explicitVat);
    if (verified) {
      result.vatBreakdown = [verified];
      if (result.transactionType) result.transactionType = { ...result.transactionType, kdvRate: verified.vatRate };
    }
  }
  if (warnings.length) result.extractionWarnings = [...new Set(warnings)];
  else delete result.extractionWarnings;
  return result;
}
