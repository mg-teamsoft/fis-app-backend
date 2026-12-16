import { beforeEach, describe, expect, it, jest } from '@jest/globals';
jest.mock('./receiptVisionService', () => ({ extractReceiptFromImage: jest.fn(), RECEIPT_VISION_VERSION: 'vision-v8:gpt-6-luna' }));
jest.mock('./openaiToReceiptDataService', () => ({ extractReceiptWithOpenAI: jest.fn() }));
jest.mock('./s3Service', () => ({ getObjectBuffer: jest.fn(), headObject: jest.fn(), uploadBufferToS3: jest.fn() }));
jest.mock('../models/JobModel', () => ({ JobModel: { create: jest.fn(), countDocuments: jest.fn(), findOne: jest.fn(), updateOne: jest.fn() } }));
jest.mock('./jobQueue', () => ({ renewSlot: jest.fn() }));
jest.mock('./quickReceiptService', () => ({ saveQuickReceipt: jest.fn(), quickReceiptBody: jest.fn() }));
jest.mock('./receiptExportService', () => ({ exportReceiptBatch: jest.fn() }));
import { startJobFromKey, processClaimedJob, isRetryable } from './jobProcessor';
import { getObjectBuffer, headObject } from './s3Service';
import { extractReceiptFromImage, RECEIPT_VISION_VERSION } from './receiptVisionService';
import { extractReceiptWithOpenAI } from './openaiToReceiptDataService';
import { JobModel } from '../models/JobModel';
import { renewSlot } from './jobQueue';
import { saveQuickReceipt, quickReceiptBody } from './quickReceiptService';
import { exportReceiptBatch } from './receiptExportService';
import { mapVisionReceipt } from './receiptVisionSchema';
const receipt: any = {
  businessName: 'Market', businessTaxNo: null, transactionDate: '01.11.2026',
  receiptNumber: 'R1', products: [], totalAmount: 110, kdvAmount: 10,
  transactionType: { type: 'purchase', kdvRate: 10 }, paymentType: 'card',
};
const params = { userId: 'user', sourceKey: 'receipt.jpg', mime: 'image/jpeg', clientScanId: 'scan-1', scanMode: 'QUICK' as const };
const claimed = (overrides = {}) => ({ ...params, autoExport: true, jobId: 'job', leaseToken: 'token', queueState: 'RUNNING', attemptCount: 1, maxAttempts: 3, ...overrides }) as any;
const writes = () => jest.mocked(JobModel.updateOne).mock.calls.map(c => (c as any[])[1]);
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(quickReceiptBody).mockReturnValue({} as any);
  jest.mocked(JobModel.updateOne).mockResolvedValue({ matchedCount: 1 } as any);
  jest.mocked(renewSlot).mockResolvedValue({ matchedCount: 1 } as any);
  jest.mocked(headObject).mockResolvedValue({ ContentLength: 4, ContentType: 'image/jpeg', ETag: 'etag' } as any);
  jest.mocked(getObjectBuffer).mockResolvedValue(Buffer.from('jpeg'));

  jest.mocked(extractReceiptFromImage).mockResolvedValue(receipt);
  jest.mocked(saveQuickReceipt).mockResolvedValue({ receipt: { _id: 'receipt' }, duplicate: false });
  jest.mocked(exportReceiptBatch).mockResolvedValue({ status: 'completed', results: [{ id: 'receipt', status: 'success' }] });
});
describe('durable job intake', () => {
  it('persists work without starting OCR inside the request', async () => {
    jest.mocked(JobModel.create).mockResolvedValue({ jobId: 'new' } as never);
    expect((await startJobFromKey(params)).jobId).toBe('new');
    expect(JobModel.create).toHaveBeenCalledWith(expect.objectContaining({ queueState: 'READY', scanMode: 'QUICK', autoExport: true }));
    expect(getObjectBuffer).not.toHaveBeenCalled();
  });
  it('returns the existing job on duplicate delivery', async () => {
    jest.mocked(JobModel.findOne).mockResolvedValue({ ...params, autoExport: true, jobId: 'existing' } as any);
    expect((await startJobFromKey(params)).jobId).toBe('existing');
    expect(JobModel.create).not.toHaveBeenCalled();
  });
  it('rejects reuse with another image', async () => {
    jest.mocked(JobModel.findOne).mockResolvedValue({ ...params, autoExport: true, sourceKey: 'other' } as any);
    await expect(startJobFromKey(params)).rejects.toMatchObject({ status: 409 });
  });
  it('resolves a racing unique-index collision to the winning job', async () => {
    jest.mocked(JobModel.findOne).mockResolvedValueOnce(null).mockResolvedValueOnce({ ...params, autoExport: true, jobId: 'winner' } as any);
    jest.mocked(JobModel.create).mockRejectedValue({ code: 11000 } as never);
    expect((await startJobFromKey(params)).jobId).toBe('winner');
  });
});
describe('leased processing', () => {
  it('completes and auto-exports the verified discounted single-rate QUICK receipt without review', async () => {
    const parsed = mapVisionReceipt({ documentType: 'receipt', firmaAd: 'Kozmetik mağazası', firmaVN: '6300386157',
      fisNo: '0006', islemTarihi: '03.12.2026', tutar: 1516.79, kdv: 252.8, islemTuru: 'ALIŞVERİŞ', odemeTuru: 'Kredi Kartı',
      vatRows: [], itemRowsComplete: false, printedVatRates: [20], vatRatesComplete: true, extractionWarnings: ['vat_evidence_incomplete'],
    });
    jest.mocked(extractReceiptFromImage).mockResolvedValue(parsed);
    await processClaimedJob(claimed());
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({
      processingStatus: 'COMPLETED', needsReview: false, processingError: null,
    }) }));
    expect(saveQuickReceipt).toHaveBeenCalledTimes(1);
    expect(exportReceiptBatch).toHaveBeenCalledTimes(1);
  });
  it.each(['QUICK', 'STANDARD'])('rejects information slips in %s without review, receipt creation, quota debit or export', async scanMode => {
    jest.mocked(extractReceiptFromImage).mockResolvedValue({ ...receipt, documentType: 'information_slip' });
    await processClaimedJob(claimed({ scanMode }));
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({
      queueState: 'DONE', status: 'done', processingStatus: 'REJECTED', needsReview: false,
      processingError: null, retryable: false,
    }) }));
    expect(quickReceiptBody).not.toHaveBeenCalled();
    expect(saveQuickReceipt).not.toHaveBeenCalled();
    expect(exportReceiptBatch).not.toHaveBeenCalled();
  });
  it('keeps the information-slip rejection on recovery from a saved classification', async () => {
    await processClaimedJob(claimed({ receipt: { ...receipt, documentType: 'information_slip' } }));
    expect(extractReceiptFromImage).not.toHaveBeenCalled();
    expect(saveQuickReceipt).not.toHaveBeenCalled();
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({
      processingStatus: 'REJECTED', needsReview: false, queueState: 'DONE',
    }) }));
  });
  it('validates, saves and auto-exports a QUICK scan', async () => {
    await processClaimedJob(claimed());
    expect(saveQuickReceipt).toHaveBeenCalledTimes(1);
    expect(exportReceiptBatch).toHaveBeenCalledTimes(1);
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DONE' }) }));
  });
  it('keeps STANDARD OCR-only behavior', async () => {
    await processClaimedJob(claimed({ scanMode: 'STANDARD' }));
    expect(extractReceiptFromImage).toHaveBeenCalled();
    expect(saveQuickReceipt).not.toHaveBeenCalled();
    expect(exportReceiptBatch).not.toHaveBeenCalled();
  });
  it('keeps invalid data in review and never auto-exports it', async () => {
    jest.mocked(extractReceiptFromImage).mockResolvedValue({ ...receipt, kdvAmount: null });
    await processClaimedJob(claimed());
    expect(exportReceiptBatch).not.toHaveBeenCalled();
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DONE', processingStatus: 'REVIEW_REQUIRED' }) }));
  });
  it('uses the source image for old jobs with OCR lines but no model checkpoint', async () => {
    await processClaimedJob(claimed({ ocrLines: ['SAVED'] }));
    expect(headObject).toHaveBeenCalled();
    expect(extractReceiptFromImage).toHaveBeenCalledWith(Buffer.from('jpeg'), expect.anything());
  });
  it('retries busy exports using the saved parsed receipt', async () => {
    jest.mocked(exportReceiptBatch).mockResolvedValue({ status: 'busy', results: [] });
    await processClaimedJob(claimed({ receipt, needsReview: false, processingStatus: 'COMPLETED' }));
    expect(extractReceiptFromImage).not.toHaveBeenCalled();
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'RETRY', processingStatus: 'COMPLETED' }) }));
  });
  it('never auto-exports a duplicate physical receipt', async () => {
    jest.mocked(saveQuickReceipt).mockResolvedValue({ receipt: { _id: 'existing' }, duplicate: true });
    await processClaimedJob(claimed());
    expect(exportReceiptBatch).not.toHaveBeenCalled();
  });
  it('losing a fencing token prevents all downstream side effects', async () => {
    jest.mocked(JobModel.updateOne).mockResolvedValue({ matchedCount: 0 } as any);
    await processClaimedJob(claimed());
    expect(getObjectBuffer).not.toHaveBeenCalled();
    expect(saveQuickReceipt).not.toHaveBeenCalled();
    expect(exportReceiptBatch).not.toHaveBeenCalled();
  });
  it('terminalizes exhausted crash recovery without another OCR call', async () => {
    await processClaimedJob(claimed({ attemptCount: 4 }));
    expect(getObjectBuffer).not.toHaveBeenCalled();
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DEAD' }) }));
  });
  it('does not retry permanent S3 failures', async () => {
    jest.mocked(headObject).mockRejectedValue({ name: 'NoSuchKey', message: 'missing' });
    await processClaimedJob(claimed());
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DEAD', processingStatus: 'FAILED' }) }));
  });
  it('retries transient provider errors', () => {
    expect(isRetryable({ status: 429 })).toBe(true);
    expect(isRetryable({ status: 503 })).toBe(true);
    expect(isRetryable({ status: 401 })).toBe(false);
  });
});
it('workbook busy does not spend the analysis retry budget', async () => {
  jest.mocked(exportReceiptBatch).mockResolvedValue({ status: 'busy', results: [] });
  await processClaimedJob(claimed({ receipt, needsReview: false, processingStatus: 'COMPLETED', attemptCount: 12, analysisAttemptCount: 3, workbookBusyCount: 0 }));
  expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'RETRY', processingStatus: 'COMPLETED' }) }));
  expect(writes()).toContainEqual({ $set: { workbookBusyCount: 1 } });
  expect(extractReceiptFromImage).not.toHaveBeenCalled();
});
it('workbook busy stops at its own bounded wait count', async () => {
  jest.mocked(exportReceiptBatch).mockResolvedValue({ status: 'busy', results: [] });
  await processClaimedJob(claimed({ receipt, needsReview: false, processingStatus: 'COMPLETED', workbookBusyCount: 19 }));
  expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DEAD', processingStatus: 'COMPLETED' }) }));
});
it('does not retry an uncertain write', async () => {
  jest.mocked(exportReceiptBatch).mockResolvedValue({ status: 'completed', results: [{ id: 'receipt', status: 'failed', code: 'EXPORT_OUTCOME_UNKNOWN', retryable: false }] });
  await processClaimedJob(claimed({ receipt, needsReview: false, processingStatus: 'COMPLETED' }));
  expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DONE', processingStatus: 'COMPLETED', retryable: false }) }));
});
it('resumes parsing from a versioned Vision checkpoint without fetching S3', async () => {
  await processClaimedJob(claimed({ extractionVersion: RECEIPT_VISION_VERSION, openAiOutput: '{"stored":true}' }));
  expect(headObject).not.toHaveBeenCalled();
  expect(extractReceiptFromImage).toHaveBeenCalledWith(undefined, expect.objectContaining({ rawOutput: '{"stored":true}', onRawOutput: expect.any(Function) }));
});
it('parses old text checkpoints with the legacy parser without a new Vision call', async () => {
  jest.mocked(extractReceiptWithOpenAI).mockResolvedValue(receipt);
  await processClaimedJob(claimed({ ocrLines: ['saved'], openAiOutput: '{"stored":true}' }));
  expect(extractReceiptWithOpenAI).toHaveBeenCalledWith(['saved'], { rawOutput: '{"stored":true}' });
  expect(extractReceiptFromImage).not.toHaveBeenCalled();
  expect(headObject).not.toHaveBeenCalled();
});
it('refuses an incompatible checkpoint instead of silently calling or parsing another model', async () => {
  await processClaimedJob(claimed({ extractionVersion: 'vision-v999:other', openAiOutput: '{}' }));
  expect(extractReceiptFromImage).not.toHaveBeenCalled();
  expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DEAD', queueErrorCode: 'CHECKPOINT_VERSION' }) }));
});
it('fences the raw Vision checkpoint and its version in one write', async () => {
  jest.mocked(extractReceiptFromImage).mockImplementationOnce(async (_bytes, context) => {
    await context!.onRawOutput!('{}');
    return receipt;
  });
  await processClaimedJob(claimed());
  expect(writes()).toContainEqual({ $set: { openAiOutput: '{}', extractionVersion: RECEIPT_VISION_VERSION } });
});
it('rejects changed S3 source before Vision is called', async () => {
  await processClaimedJob(claimed({ imageETag: 'old' }));
  expect(extractReceiptFromImage).not.toHaveBeenCalled();
  expect(getObjectBuffer).not.toHaveBeenCalled();
});
