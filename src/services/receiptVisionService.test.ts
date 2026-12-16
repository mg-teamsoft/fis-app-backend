import { beforeEach, expect, it, jest } from '@jest/globals';
const create = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('openai', () => ({ __esModule: true, default: jest.fn().mockImplementation(() => ({ responses: { create } })) }));
jest.mock('../utils/openAiTelemetry', () => ({ traceOpenAiCall: (_: unknown, run: () => unknown) => run(), tracedOpenAiFetch: jest.fn() }));
import { extractReceiptFromImage, receiptImageMime } from './receiptVisionService';
import { processingFields } from './receiptStatus';
import { mapReceiptDataToReceiptModel } from '../utils/receiptMapper';

const jpeg = Buffer.from([255, 216, 255, 224]);
const valid = () => ({ documentType: 'receipt', firmaAd: 'Market', firmaVN: '0670092983', fisNo: '00314',
  islemTarihi: '02.12.2026', tutar: 120, kdv: 20, islemTuru: 'ALIŞVERİŞ', odemeTuru: 'Nakit',
  itemRowsComplete: false, printedVatRates: [], vatRatesComplete: false,
  vatRows: [{ source: 'summary', rate: 20, vatAmount: 20, grossAmount: 120, netAmount: 100 }], extractionWarnings: [] });
const completion = (data = valid()) => ({ status: 'completed', output: [], output_text: JSON.stringify(data) });
const parse = (data: any) => extractReceiptFromImage(undefined, { rawOutput: JSON.stringify({
  ...data, vatRows: data.vatRows?.map((row: any) => ({ source: 'summary', ...row })),
}) });
const status = (r: any) => processingFields(mapReceiptDataToReceiptModel(r, 'user', '', 'key')).processingStatus;
beforeEach(() => { create.mockReset(); });

it('sends actual image bytes with a strict schema and bounded provider request', async () => {
  create.mockResolvedValue(completion());
  const signal = new AbortController().signal;
  const result = await extractReceiptFromImage(jpeg, { signal });
  const [request, options] = create.mock.calls[0];
  expect(request).toMatchObject({ model: 'gpt-6-luna', store: false, service_tier: 'default', reasoning: { effort: 'low' },
    max_output_tokens: 8192, text: { format: { type: 'json_schema', strict: true } } });
  expect(request.input[0].content[0]).toEqual({ type: 'input_image', detail: 'high', image_url: `data:image/jpeg;base64,${jpeg.toString('base64')}` });
  expect(options.signal).toBe(signal);
  expect(result.receiptNumber).toBe('00314');
  expect(status(result)).toBe('COMPLETED');
});

it('replays checkpoints without an image or provider call', async () => {
  expect((await parse(valid())).totalAmount).toBe(120);
  expect(create).not.toHaveBeenCalled();
});
it('checkpoints the raw result before schema validation', async () => {
  create.mockResolvedValue({ status: 'completed', output: [], output_text: '{}' });
  const checkpoint = jest.fn<(s: string) => Promise<void>>().mockResolvedValue();
  await expect(extractReceiptFromImage(jpeg, { onRawOutput: checkpoint })).rejects.toMatchObject({ code: 'INVALID_AI_DATA', permanent: true });
  expect(checkpoint).toHaveBeenCalledWith('{}');
});
it.each([
  [{ status: 'incomplete', output: [], output_text: '{}' }, 'VISION_INCOMPLETE'],
  [{ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal' }] }] }, 'VISION_REFUSAL'],
  [{ status: 'completed', output: [], output_text: '' }, 'VISION_EMPTY_OUTPUT'],
])('rejects unusable model completion without persisting a checkpoint', async (response, code) => {
  create.mockResolvedValue(response);
  const checkpoint = jest.fn<(s: string) => Promise<void>>();
  await expect(extractReceiptFromImage(jpeg, { onRawOutput: checkpoint })).rejects.toMatchObject({ code, permanent: true });
  expect(checkpoint).not.toHaveBeenCalled();
});
it('rejects invalid JSON, enums, string money, extra fields and negative amounts', async () => {
  await expect(extractReceiptFromImage(undefined, { rawOutput: 'no JSON' })).rejects.toMatchObject({ code: 'JSON_PARSE_ERROR' });
  for (const extra of [{ tutar: '120,00' }, { odemeTuru: 'card' }, { tutar: -1 }, { fabricated: 1 }])
    await expect(parse({ ...valid(), ...extra })).rejects.toMatchObject({ code: 'INVALID_AI_DATA' });
});
it('calculates missing VAT from explicit per-rate gross evidence in backend', async () => {
  const r = await parse({ ...valid(), tutar: 568.45, kdv: 24.43,
    vatRows: [{ rate: 1, grossAmount: 448.50, netAmount: null, vatAmount: null },
      { rate: 20, grossAmount: 119.95, netAmount: null, vatAmount: null }] });
  expect(r.vatBreakdown).toEqual([{ vatRate: 1, vatAmount: 4.44 }, { vatRate: 20, vatAmount: 19.99 }]);
  expect(r.transactionType?.kdvRate).toBeNull();
  expect(status(r)).toBe('COMPLETED');
});
it('calculates VAT from explicit net amounts and supports explicit zero-rate receipts', async () => {
  const r = await parse({ ...valid(), vatRows: [{ rate: 20, grossAmount: null, netAmount: 100, vatAmount: null }] });
  expect(r.kdvAmount).toBe(20);
  const zero = await parse({ ...valid(), kdv: 0, vatRows: [{ rate: 0, grossAmount: 120, netAmount: 120, vatAmount: 0 }] });
  expect(status(zero)).toBe('COMPLETED');
});
it('preserves the IMG_6982 single printed rate with TOPKDV and no separate summary table', async () => {
  // Manual reading of the supplied image plus a mocked model response, not a live Vision accuracy test.
  const r = await parse({ ...valid(), tutar: 4860, kdv: 48.12,
    vatRows: [{ rate: 1, vatAmount: 48.12, grossAmount: null, netAmount: null }] });
  expect(r.transactionType?.kdvRate).toBe(1);
  expect(r.vatBreakdown).toEqual([{ vatRate: 1, vatAmount: 48.12 }]);
  expect(status(r)).toBe('COMPLETED');
});
it('calculates a missing rate for the supplied v2-style totals without claiming a printed breakdown', async () => {
  const r = await parse({ ...valid(), tutar: 4860, kdv: 48.12, vatRows: [], extractionWarnings: ['vat_evidence_incomplete'] });
  expect(r.transactionType?.kdvRate).toBe(1);
  expect(r.vatRateSource).toBe('calculated');
  expect(r.vatBreakdown).toEqual([]);
  expect(status(r)).toBe('REVIEW_REQUIRED');
});
it('does not infer a single rate from known multiple rates whose amounts are all unreadable', async () => {
  const r = await parse({ ...valid(), vatRows: [
    { rate: 1, vatAmount: null, grossAmount: null, netAmount: null },
    { rate: 20, vatAmount: null, grossAmount: null, netAmount: null },
  ] });
  expect(r.transactionType?.kdvRate).toBeNull();
  expect(r.vatRateSource).toBe('multiple');
});
it('retains a printed rate with unreadable VAT amounts and a missing category without approving export', async () => {
  const r = await parse({ ...valid(), islemTuru: null, kdv: null,
    vatRows: [{ rate: 1, vatAmount: null, grossAmount: null, netAmount: null }] });
  expect(r.transactionType).toEqual({ type: null, kdvRate: 1 });
  expect(r.kdvAmount).toBeNull();
  expect(status(r)).toBe('REVIEW_REQUIRED');
});
it('does not discard a second printed rate whose VAT amount is unreadable', async () => {
  const r = await parse({ ...valid(), vatRows: [...valid().vatRows,
    { rate: 1, vatAmount: null, grossAmount: null, netAmount: null }] });
  expect(r.transactionType?.kdvRate).toBeNull();
  expect(r.extractionWarnings).toContain('vat_evidence_incomplete');
});
const pharmacy = () => ({ ...valid(), tutar: 1342.93, kdv: 24.87, itemRowsComplete: true,
  vatRows: [
    { source: 'item', rate: 1, grossAmount: 1200, netAmount: null, vatAmount: null as number | null },
    { source: 'item', rate: 10, grossAmount: 142.93, netAmount: null, vatAmount: null as number | null },
  ],
});
it('verifies IMG_6978 multi-rate item evidence and resolves only the missing VAT-evidence warning', async () => {
  // Manual transcription plus mocked model output; this does not test live model accuracy.
  const r = await parse({ ...pharmacy(), extractionWarnings: ['vat_evidence_incomplete'] });
  expect(r.vatBreakdown).toEqual([{ vatRate: 1, vatAmount: 11.88 }, { vatRate: 10, vatAmount: 12.99 }]);
  expect(r.kdvAmount).toBe(24.87);
  expect(r.totalAmount).toBe(1342.93);
  expect(r.transactionType?.kdvRate).toBeNull();
  expect(r.vatRateSource).toBe('multiple');
  expect(r.extractionWarnings).toBeUndefined();
  expect(status(r)).toBe('COMPLETED');
});
it('never uses a model-supplied item VAT amount, including the general VAT copied to the second item', async () => {
  const data = pharmacy();
  data.vatRows[1].vatAmount = 24.87;
  const r = await parse(data);
  expect(r.vatBreakdown).toEqual([{ vatRate: 1, vatAmount: 11.88 }, { vatRate: 10, vatAmount: 12.99 }]);
  expect(status(r)).toBe('COMPLETED');
});
it.each([
  { itemRowsComplete: false }, { tutar: 1342.94 + 1 }, { kdv: 36.75 }, { kdv: null },
  { extractionWarnings: ['cropped_receipt'] }, { extractionWarnings: ['conflicting_values'] },
])('keeps partial/contradictory or otherwise warned item evidence in review: %j', async changes => {
  expect(status(await parse({ ...pharmacy(), ...changes }))).toBe('REVIEW_REQUIRED');
});
it('does not double count summary and item evidence, and does not overwrite a conflicting printed summary', async () => {
  const data = pharmacy();
  const summary = [
    { source: 'summary', rate: 1, grossAmount: 1200, netAmount: null, vatAmount: 11.88 },
    { source: 'summary', rate: 10, grossAmount: 142.93, netAmount: null, vatAmount: 12.99 },
  ];
  expect(status(await parse({ ...data, vatRows: [...data.vatRows, ...summary] }))).toBe('COMPLETED');
  summary[1].vatAmount = 24.87;
  const r = await parse({ ...data, vatRows: [...data.vatRows, ...summary] });
  expect(r.vatBreakdown?.[1]?.vatAmount).toBe(24.87);
  expect(status(r)).toBe('REVIEW_REQUIRED');
});
const discountedSingleRate = () => ({ ...valid(), tutar: 1516.79, kdv: 252.8,
  vatRows: [], itemRowsComplete: false, printedVatRates: [20], vatRatesComplete: true,
  extractionWarnings: ['vat_evidence_incomplete'],
});
it('automatically resolves the IMG_7007 single-rate discounted receipt without per-item net amounts', async () => {
  const r = await parse(discountedSingleRate());
  expect(r.transactionType?.kdvRate).toBe(20);
  expect(r.vatBreakdown).toEqual([{ vatRate: 20, vatAmount: 252.8 }]);
  expect(r.extractionWarnings).toBeUndefined();
  expect(status(r)).toBe('COMPLETED');
});
it('does not require pre-discount product gross amounts to add up to the final discounted total', async () => {
  const r = await parse({ ...discountedSingleRate(), vatRows: [
    { source: 'item', rate: 20, grossAmount: 799.90, netAmount: null, vatAmount: null },
    { source: 'item', rate: 20, grossAmount: 799.90, netAmount: null, vatAmount: null },
    { source: 'item', rate: 20, grossAmount: 799.90, netAmount: null, vatAmount: null },
    { source: 'item', rate: 20, grossAmount: 1227.90, netAmount: null, vatAmount: null },
  ] });
  expect(r.vatBreakdown).toEqual([{ vatRate: 20, vatAmount: 252.8 }]);
  expect(status(r)).toBe('COMPLETED');
});
it.each([
  { vatRatesComplete: false }, { printedVatRates: [] }, { printedVatRates: [10, 20] },
  { printedVatRates: [10] }, { kdv: 250 },
  { extractionWarnings: ['vat_evidence_incomplete', 'cropped_receipt'] },
  { extractionWarnings: ['vat_evidence_incomplete', 'unreadable_fields'] },
  { extractionWarnings: ['vat_evidence_incomplete', 'conflicting_values'] },
])('retains review if a single printed rate and final totals do not prove eligibility: %j', async changes => {
  expect(status(await parse({ ...discountedSingleRate(), ...changes }))).toBe('REVIEW_REQUIRED');
});
it('blocks an inconsistent completeness declaration when product rates contradict the printed-rate list', async () => {
  const r = await parse({ ...discountedSingleRate(), vatRows: [
    { source: 'item', rate: 10, grossAmount: null, netAmount: null, vatAmount: null },
  ] });
  expect(r.extractionWarnings).toContain('vat_rate_evidence_conflict');
  expect(status(r)).toBe('REVIEW_REQUIRED');
});
it('does not override a conflicting separately printed summary using only single-rate totals', async () => {
  const r = await parse({ ...discountedSingleRate(), vatRows: [
    { source: 'summary', rate: 20, grossAmount: 1516.79, netAmount: null, vatAmount: 250 },
  ] });
  expect(r.vatBreakdown).toEqual([{ vatRate: 20, vatAmount: 250 }]);
  expect(status(r)).toBe('REVIEW_REQUIRED');
});
it('requires the new row source and completeness flag in raw model output', async () => {
  const data = valid();
  const { itemRowsComplete, ...old } = data;
  await expect(extractReceiptFromImage(undefined, { rawOutput: JSON.stringify(old) })).rejects.toMatchObject({ code: 'INVALID_AI_DATA' });
  const { source, ...row } = data.vatRows[0];
  await expect(extractReceiptFromImage(undefined, { rawOutput: JSON.stringify({ ...data, vatRows: [row] }) }))
    .rejects.toMatchObject({ code: 'INVALID_AI_DATA' });
});
it('preserves printed totals and blocks conflicting VAT, duplicates, missing evidence and warnings', async () => {
  for (const extra of [
    { kdv: 19 }, { tutar: 121 }, { vatRows: [{ rate: 20, grossAmount: 120, netAmount: 100, vatAmount: 10 }] },
    { vatRows: [...valid().vatRows, ...valid().vatRows] }, { vatRows: [] },
    { extractionWarnings: ['cropped_receipt'] }, { firmaAd: 'Tic. A.Ş.' },
  ]) expect(status(await parse({ ...valid(), ...extra }))).toBe('REVIEW_REQUIRED');
  expect((await parse({ ...valid(), kdv: 19 })).kdvAmount).toBe(19);
});
it.each([null, '', '123', '1209516897812'])('does not send the IMG_7006 receipt to review for optional VKN: %j', async firmaVN => {
  const r = await parse({ ...valid(), firmaVN, tutar: 495, kdv: 4.90, vatRows: [],
    printedVatRates: [1], vatRatesComplete: true, itemRowsComplete: false,
    extractionWarnings: ['vat_evidence_incomplete'],
  });
  expect(r.businessTaxNo).toBeNull();
  expect(r.vatBreakdown).toEqual([{ vatRate: 1, vatAmount: 4.90 }]);
  expect(r.transactionType?.kdvRate).toBe(1);
  expect(r.extractionWarnings).toBeUndefined();
  expect(status(r)).toBe('COMPLETED');
});
it.each(['not_receipt', 'multiple_receipts'])('never persists invented receipt fields for %s', async documentType => {
  const r = await parse({ ...valid(), documentType });
  expect(r.totalAmount).toBeNull();
  expect(status(r)).toBe('REVIEW_REQUIRED');
});
it('classifies an information slip separately and discards all financial fields even if the model provides them', async () => {
  const r = await parse({ ...valid(), documentType: 'information_slip' });
  expect(r).toMatchObject({ documentType: 'information_slip', businessName: null,
    totalAmount: null, kdvAmount: null, vatBreakdown: [], extractionWarnings: [] });
});
it('validates image magic and size before calling the provider', async () => {
  for (const bytes of [Buffer.from('not a jpeg'), Buffer.alloc(0), Buffer.alloc(10 * 1024 * 1024 + 1)])
    await expect(extractReceiptFromImage(bytes)).rejects.toMatchObject({ code: 'INVALID_IMAGE', permanent: true });
  expect(receiptImageMime(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe('image/png');
  expect(create).not.toHaveBeenCalled();
});
