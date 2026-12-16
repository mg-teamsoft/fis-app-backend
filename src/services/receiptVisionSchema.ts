import { z } from 'zod';
import { ReceiptData } from '../types/receiptTypes';
import { reconcileReceiptOcr } from '../utils/receiptOcrEvidence';
import { validateVatBreakdown, vatTotal } from '../utils/vatBreakdown';
import { withCalculatedVatRate } from '../utils/calculatedVatRate';
import { verifiedItemVat } from '../utils/receiptItemVat';
import { verifiedSingleRateVat } from '../utils/singleRateVat';

const money = z.number().finite().nonnegative().nullable();
export const receiptVisionSchema = z.object({
  documentType: z.enum(['receipt', 'information_slip', 'not_receipt', 'multiple_receipts']),
  firmaAd: z.string().nullable(), firmaVN: z.string().nullable(), fisNo: z.string().nullable(),
  islemTarihi: z.string().nullable(), tutar: money, kdv: money,
  islemTuru: z.enum(['ALIŞVERİŞ', 'YEMEK', 'AKARYAKIT', 'OTOPARK', 'ELEKTRONİK', 'İLAÇ', 'KIRTASİYE', 'DİĞER']).nullable(),
  odemeTuru: z.enum(['Kredi Kartı', 'Nakit', 'Mobil Ödeme', 'Diğer']).nullable(),
  vatRows: z.array(z.object({
    source: z.enum(['summary', 'item']),
    rate: z.number().finite().min(0).max(100), vatAmount: money, grossAmount: money, netAmount: money,
  }).strict()),
  itemRowsComplete: z.boolean(),
  printedVatRates: z.array(z.number().finite().min(0).max(100)),
  vatRatesComplete: z.boolean(),
  extractionWarnings: z.array(z.enum(['cropped_receipt', 'unreadable_fields', 'conflicting_values', 'vat_evidence_incomplete'])),
}).strict();

const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const differs = (a: number, b: number) => Math.abs(a - b) > 0.010001;
const text = (s: string | null) => s?.trim() || null;

// Evidence is produced by the same vision model, not an independent OCR source.
// Only deterministic arithmetic and business rules run here; uncertainty blocks export.
export function mapVisionReceipt(ai: z.infer<typeof receiptVisionSchema>): ReceiptData {
  let warnings: string[] = [...ai.extractionWarnings];
  if (ai.documentType !== 'receipt') {
    return { documentType: ai.documentType, businessName: null, businessTaxNo: null, receiptNumber: null, transactionDate: null,
      totalAmount: null, kdvAmount: null, transactionType: null, paymentType: null, products: [],
      vatBreakdown: [], extractionWarnings: ai.documentType === 'information_slip' ? [] : [ai.documentType] };
  }
  let details: { vatRate: number; vatAmount: number }[] = [];
  const summaryRows = ai.vatRows.filter(row => row.source === 'summary');
  const itemRows = ai.vatRows.filter(row => row.source === 'item');
  const verifiedItems = verifiedItemVat(itemRows, ai.itemRowsComplete, ai.tutar, ai.kdv);
  const seen = new Set<number>([...ai.printedVatRates, ...ai.vatRows.map(row => row.rate)]);
  const verifiedSingleRate = verifiedSingleRateVat(ai.tutar, ai.kdv, [...seen], ai.vatRatesComplete);
  if (ai.vatRatesComplete && ai.vatRows.some(row => !ai.printedVatRates.includes(row.rate)))
    warnings.push('vat_rate_evidence_conflict');
  const summaryRates = new Set<number>();
  for (const row of summaryRows) {
    if (summaryRates.has(row.rate)) { warnings.push('duplicate_vat_rate'); continue; }
    summaryRates.add(row.rate);
    const fromGross = row.grossAmount === null ? null : round(row.grossAmount * row.rate / (100 + row.rate));
    const fromNet = row.netAmount === null ? null : round(row.netAmount * row.rate / 100);
    const vat = row.vatAmount ?? fromGross ?? fromNet;
    if (vat === null) { warnings.push('vat_evidence_incomplete'); continue; }
    if ((fromGross !== null && differs(vat, fromGross)) || (fromNet !== null && differs(vat, fromNet)) ||
        (row.grossAmount !== null && row.netAmount !== null && differs(row.grossAmount, row.netAmount + vat)))
      warnings.push('vat_evidence_inconsistent');
    details.push({ vatRate: row.rate, vatAmount: vat });
  }
  if (!summaryRows.length && (verifiedItems || verifiedSingleRate)) {
    details = verifiedItems ?? verifiedSingleRate!;
    // Only the missing VAT-evidence warning is resolved by complete, reconciled
    // evidence. Cropping, unreadable fields and conflicting values remain.
    warnings = warnings.filter(warning => warning !== 'vat_evidence_incomplete');
  } else if (summaryRows.length && verifiedItems) {
    if (details.length !== verifiedItems.length || verifiedItems.some(item =>
      !details.some(detail => detail.vatRate === item.vatRate && !differs(detail.vatAmount, item.vatAmount))))
      warnings.push('vat_evidence_inconsistent');
  } else if (itemRows.length) warnings.push('vat_evidence_incomplete');
  const vatBreakdown = validateVatBreakdown(details);
  const totalVat = vatBreakdown.length ? vatTotal(vatBreakdown) : null;
  // A printed rate remains known even when its VAT amount could not be read.
  const printedRates = [...seen];
  if (ai.kdv !== null && totalVat !== null && differs(ai.kdv, totalVat)) warnings.push('vat_total_inconsistent');
  if (!vatBreakdown.length) warnings.push('vat_evidence_incomplete');
  if (ai.tutar !== null && summaryRows.length && summaryRows.every(r => r.grossAmount !== null) &&
      differs(ai.tutar, summaryRows.reduce((sum, row) => sum + row.grossAmount!, 0))) warnings.push('vat_gross_inconsistent');
  const result: ReceiptData = {
    documentType: 'receipt',
    ...(printedRates.length > 1 ? { vatRateSource: 'multiple' as const } : {}),
    businessName: text(ai.firmaAd), businessTaxNo: text(ai.firmaVN), receiptNumber: text(ai.fisNo),
    transactionDate: text(ai.islemTarihi), totalAmount: ai.tutar, kdvAmount: ai.kdv ?? totalVat,
    transactionType: { type: ai.islemTuru, kdvRate: printedRates.length === 1 ? printedRates[0] : null },
    paymentType: ai.odemeTuru, products: [], vatBreakdown,
    ...(warnings.length ? { extractionWarnings: [...new Set(warnings)] } : {}),
  };
  // Reuse name/tax-number sanitation only. Never synthesize OCR lines from model output.
  return withCalculatedVatRate(reconcileReceiptOcr(result, []));
}
