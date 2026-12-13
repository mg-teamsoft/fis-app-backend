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
  vatRows: [{ rate: 20, vatAmount: 20, grossAmount: 120, netAmount: 100 }], extractionWarnings: [] });
const completion = (data = valid()) => ({ status: 'completed', output: [], output_text: JSON.stringify(data) });
const parse = (data: unknown) => extractReceiptFromImage(undefined, { rawOutput: JSON.stringify(data) });
const status = (r: any) => processingFields(mapReceiptDataToReceiptModel(r, 'user', '', 'key')).processingStatus;
beforeEach(() => { create.mockReset(); });

it('sends actual image bytes with a strict schema and bounded provider request', async () => {
  create.mockResolvedValue(completion());
  const signal = new AbortController().signal;
  const result = await extractReceiptFromImage(jpeg, { signal });
  const [request, options] = create.mock.calls[0];
  expect(request).toMatchObject({ model: 'gpt-6-luna', store: false, service_tier: 'default', reasoning: { effort: 'low' },
    max_output_tokens: 4096, text: { format: { type: 'json_schema', strict: true } } });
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
it('preserves printed totals and blocks conflicting VAT, duplicates, missing evidence and warnings', async () => {
  for (const extra of [
    { kdv: 19 }, { tutar: 121 }, { vatRows: [{ rate: 20, grossAmount: 120, netAmount: 100, vatAmount: 10 }] },
    { vatRows: [...valid().vatRows, ...valid().vatRows] }, { vatRows: [] },
    { extractionWarnings: ['cropped_receipt'] }, { firmaAd: 'Tic. A.Ş.' }, { firmaVN: '123' },
  ]) expect(status(await parse({ ...valid(), ...extra }))).toBe('REVIEW_REQUIRED');
  expect((await parse({ ...valid(), kdv: 19 })).kdvAmount).toBe(19);
});
it.each(['not_receipt', 'multiple_receipts'])('never persists invented receipt fields for %s', async documentType => {
  const r = await parse({ ...valid(), documentType });
  expect(r.totalAmount).toBeNull();
  expect(status(r)).toBe('REVIEW_REQUIRED');
});
it('validates image magic and size before calling the provider', async () => {
  for (const bytes of [Buffer.from('not a jpeg'), Buffer.alloc(0), Buffer.alloc(10 * 1024 * 1024 + 1)])
    await expect(extractReceiptFromImage(bytes)).rejects.toMatchObject({ code: 'INVALID_IMAGE', permanent: true });
  expect(receiptImageMime(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe('image/png');
  expect(create).not.toHaveBeenCalled();
});
