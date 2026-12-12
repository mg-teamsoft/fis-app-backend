import { beforeEach, expect, it, jest } from '@jest/globals';
const create = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('openai', () => ({ __esModule: true, default: jest.fn().mockImplementation(() => ({ responses: { create } })) }));
jest.mock('../utils/openAiTelemetry', () => ({
  traceOpenAiCall: (_metadata: unknown, run: () => unknown) => run(),
  tracedOpenAiFetch: jest.fn(),
}));
import { extractReceiptWithOpenAI } from './openaiToReceiptDataService';

beforeEach(() => { create.mockReset(); });
it('maps expected VAT values and includes table-column instructions in the prompt', async () => {
  // Manually transcribed example, not a live OCR result.
  const lines = ['KDV Oranı KDV Dahil Tutar KDV', '%1 448,50 4,44', '%20 119,95 19,99', 'TOPKDV 24,43', 'TOPLAM 568,45'];
  create.mockResolvedValue({ output_text: JSON.stringify({
    kdv: '24,43', tutar: '568,45', kdvOran: null, islemTuru: 'ALIŞVERİŞ',
    vatBreakdown: [{ vatRate: 1, vatAmount: 4.44 }, { vatRate: 20, vatAmount: 19.99 }],
  }) });
  const result = await extractReceiptWithOpenAI(lines);
  expect(result.kdvAmount).toBe(24.43);
  expect(result.totalAmount).toBe(568.45);
  expect(result.vatBreakdown).toEqual([{ vatRate: 1, vatAmount: 4.44 }, { vatRate: 20, vatAmount: 19.99 }]);
  expect(result.transactionType?.kdvRate).toBeNull();
  expect(create.mock.calls[0][0].input).toContain('KDV Oranı | KDV Dahil Tutar | KDV');
});

it('preserves the IMG_6936 expected values and separates fiscal receipt from POS slip', async () => {
  // Manual transcription and mocked model response; this does not verify live OCR/model accuracy.
  create.mockResolvedValue({ output_text: JSON.stringify({
    kdv: '134,24', tutar: '810,00', kdvOran: null, islemTuru: 'ALIŞVERİŞ',
    vatBreakdown: [{ vatRate: 10, vatAmount: 0.91 }, { vatRate: 20, vatAmount: 133.33 }],
  }) });
  const result = await extractReceiptWithOpenAI([
    'KDV Oranı | KDV Dahil Tutar | KDV', '10 | 10,00 | 0,91', '20 | 800,00 | 133,33',
    'TOPKDV | 134,24', 'TOPLAM | 810,00', 'BANKA POS SLİPİ', 'TUTAR 810,00',
  ]);
  expect(result.totalAmount).toBe(810);
  expect(result.kdvAmount).toBe(134.24);
  expect(result.vatBreakdown).toEqual([{ vatRate: 10, vatAmount: 0.91 }, { vatRate: 20, vatAmount: 133.33 }]);
  expect(create.mock.calls[0][0].input).toContain('POS slipindeki tutarları ekleme');
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
it('corrects the actual reported model failure using the actual supplied OCR text', async () => {
  const lines = readFileSync(path.join(__dirname, '../test/fixtures/img6936-ocr.txt'), 'utf8').trim().split('\n');
  create.mockResolvedValue({ output_text: JSON.stringify({
    firmaAd: 'Tic. A.S.', firmaVN: '0728086763100001', islemTarihi: '07.11.2026', fisNo: '0152',
    kdv: 10, tutar: 810, islemTuru: 'DİĞER', kdvOran: null,
    vatBreakdown: [{ vatRate: 10, vatAmount: 10 }],
  }) });
  const result = await extractReceiptWithOpenAI(lines);
  expect(result.kdvAmount).toBe(134.24);
  expect(result.totalAmount).toBe(810);
  expect(result.vatBreakdown).toEqual([{ vatRate: 10, vatAmount: .91 }, { vatRate: 20, vatAmount: 133.33 }]);
  expect(result.businessTaxNo).toBeNull();
  expect(result.extractionWarnings).toContain('vat_total_label_unreadable');
});
it('parses a stored provider response without calling OpenAI again', async () => {
  const stored = JSON.stringify({ firmaAd: 'Market', fisNo: 'R1', kdv: '20,00', tutar: '120,00', kdvOran: 20 });
  await extractReceiptWithOpenAI([], { rawOutput: stored });
  expect(create).not.toHaveBeenCalled();
});
it('checkpoints raw output before parsing and flags invalid JSON permanently', async () => {
  create.mockResolvedValue({ output_text: 'invalid JSON' });
  const checkpoint = jest.fn<(...args: any[]) => Promise<void>>().mockResolvedValue();
  await expect(extractReceiptWithOpenAI([], { onRawOutput: checkpoint })).rejects.toMatchObject({ code: 'JSON_PARSE_ERROR', permanent: true });
  expect(checkpoint).toHaveBeenCalledWith('invalid JSON');
});

import { processingFields } from './receiptStatus';
import { mapReceiptDataToReceiptModel } from '../utils/receiptMapper';
it('makes the reported 260 TL single-rate receipt pass shared validation without another model call', async () => {
  const lines = ['2 Adet X 74,50 TL', 'KEFİR %1 | *149,00', '2 Adet X 55,50 TL', 'SÜT %1 | *111,00',
    'TOPKDV | *2,57', 'TOPLAM | *260,00', 'EFT POS | *260,00'];
  const rawOutput = JSON.stringify({ firmaAd: 'Market', firmaVN: '0670092983', fisNo: '00314',
    tutar: '260,00', kdv: '2,57', kdvOran: null, islemTarihi: '02.12.2026', islemTuru: 'DİĞER', odemeTuru: 'Diğer',
    vatBreakdown: [{ vatRate: 1, vatAmount: 1.49 }] });
  const result = await extractReceiptWithOpenAI(lines, { rawOutput });
  expect(result.vatBreakdown).toEqual([{ vatRate: 1, vatAmount: 2.57 }]);
  expect(processingFields(mapReceiptDataToReceiptModel(result, 'user', '', 'key'))).toMatchObject({ processingStatus: 'COMPLETED', processingError: null });
  expect(create).not.toHaveBeenCalled();
});
