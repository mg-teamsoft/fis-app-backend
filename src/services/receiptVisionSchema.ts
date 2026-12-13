import { z } from 'zod';
import { ReceiptData } from '../types/receiptTypes';
import { reconcileReceiptOcr } from '../utils/receiptOcrEvidence';
import { validateVatBreakdown, vatTotal } from '../utils/vatBreakdown';

const money = z.number().finite().nonnegative().nullable();
export const receiptVisionSchema = z.object({
  documentType: z.enum(['receipt', 'not_receipt', 'multiple_receipts']),
  firmaAd: z.string().nullable(), firmaVN: z.string().nullable(), fisNo: z.string().nullable(),
  islemTarihi: z.string().nullable(), tutar: money, kdv: money,
  islemTuru: z.enum(['ALIŞVERİŞ', 'YEMEK', 'AKARYAKIT', 'OTOPARK', 'ELEKTRONİK', 'İLAÇ', 'KIRTASİYE', 'DİĞER']).nullable(),
  odemeTuru: z.enum(['Kredi Kartı', 'Nakit', 'Mobil Ödeme', 'Diğer']).nullable(),
  vatRows: z.array(z.object({
    rate: z.number().finite().min(0).max(100), vatAmount: money, grossAmount: money, netAmount: money,
  }).strict()),
  extractionWarnings: z.array(z.enum(['cropped_receipt', 'unreadable_fields', 'conflicting_values', 'vat_evidence_incomplete'])),
}).strict();

const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const differs = (a: number, b: number) => Math.abs(a - b) > 0.010001;
const text = (s: string | null) => s?.trim() || null;

// Evidence is produced by the same vision model, not an independent OCR source.
// Only deterministic arithmetic and business rules run here; uncertainty blocks export.
export function mapVisionReceipt(ai: z.infer<typeof receiptVisionSchema>): ReceiptData {
  const warnings: string[] = [...ai.extractionWarnings];
  if (ai.documentType !== 'receipt') {
    return { businessName: null, businessTaxNo: null, receiptNumber: null, transactionDate: null,
      totalAmount: null, kdvAmount: null, transactionType: null, paymentType: null, products: [],
      vatBreakdown: [], extractionWarnings: [ai.documentType] };
  }
  const details: { vatRate: number; vatAmount: number }[] = [];
  const seen = new Set<number>();
  for (const row of ai.vatRows) {
    if (seen.has(row.rate)) { warnings.push('duplicate_vat_rate'); continue; }
    seen.add(row.rate);
    const fromGross = row.grossAmount === null ? null : round(row.grossAmount * row.rate / (100 + row.rate));
    const fromNet = row.netAmount === null ? null : round(row.netAmount * row.rate / 100);
    const vat = row.vatAmount ?? fromGross ?? fromNet;
    if (vat === null) { warnings.push('vat_evidence_incomplete'); continue; }
    if ((fromGross !== null && differs(vat, fromGross)) || (fromNet !== null && differs(vat, fromNet)) ||
        (row.grossAmount !== null && row.netAmount !== null && differs(row.grossAmount, row.netAmount + vat)))
      warnings.push('vat_evidence_inconsistent');
    details.push({ vatRate: row.rate, vatAmount: vat });
  }
  const vatBreakdown = validateVatBreakdown(details);
  const totalVat = vatBreakdown.length ? vatTotal(vatBreakdown) : null;
  if (ai.kdv !== null && totalVat !== null && differs(ai.kdv, totalVat)) warnings.push('vat_total_inconsistent');
  if (!vatBreakdown.length) warnings.push('vat_evidence_incomplete');
  if (ai.tutar !== null && ai.vatRows.length && ai.vatRows.every(r => r.grossAmount !== null) &&
      differs(ai.tutar, ai.vatRows.reduce((sum, row) => sum + row.grossAmount!, 0))) warnings.push('vat_gross_inconsistent');
  const result: ReceiptData = {
    businessName: text(ai.firmaAd), businessTaxNo: text(ai.firmaVN), receiptNumber: text(ai.fisNo),
    transactionDate: text(ai.islemTarihi), totalAmount: ai.tutar, kdvAmount: ai.kdv ?? totalVat,
    transactionType: ai.islemTuru ? { type: ai.islemTuru, kdvRate: vatBreakdown.length === 1 ? vatBreakdown[0].vatRate : null } : null,
    paymentType: ai.odemeTuru, products: [], vatBreakdown,
    ...(warnings.length ? { extractionWarnings: [...new Set(warnings)] } : {}),
  };
  // Reuse name/tax-number sanitation only. Never synthesize OCR lines from model output.
  return reconcileReceiptOcr(result, []);
}
