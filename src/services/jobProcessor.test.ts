import { beforeEach, describe, expect, it, jest } from '@jest/globals';
jest.mock('./awsTextractService', () => ({ extractTextFromBuffer: jest.fn() }));
jest.mock('./openaiToReceiptDataService', () => ({ extractReceiptWithOpenAI: jest.fn() }));
jest.mock('./s3Service', () => ({ getObjectBuffer: jest.fn(), headObject: jest.fn(), uploadBufferToS3: jest.fn() }));
jest.mock('../models/JobModel', () => ({ JobModel: { create: jest.fn(), countDocuments: jest.fn(), findOne: jest.fn(), updateOne: jest.fn() } }));
jest.mock('./jobQueue', () => ({ renewSlot: jest.fn() }));
jest.mock('./quickReceiptService', () => ({ saveQuickReceipt: jest.fn(), quickReceiptBody: jest.fn() }));
jest.mock('./receiptExportService', () => ({ exportReceiptBatch: jest.fn() }));
import { startJobFromKey, processClaimedJob, isRetryable } from './jobProcessor';
import { getObjectBuffer, headObject } from './s3Service';
import { extractTextFromBuffer } from './awsTextractService';
import { extractReceiptWithOpenAI } from './openaiToReceiptDataService';
import { JobModel } from '../models/JobModel';
import { renewSlot } from './jobQueue';
import { saveQuickReceipt, quickReceiptBody } from './quickReceiptService';
import { exportReceiptBatch } from './receiptExportService';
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
  jest.mocked(extractTextFromBuffer).mockResolvedValue(['TOTAL 110']);
  jest.mocked(extractReceiptWithOpenAI).mockResolvedValue(receipt);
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
  it('validates, saves and auto-exports a QUICK scan', async () => {
    await processClaimedJob(claimed());
    expect(saveQuickReceipt).toHaveBeenCalledTimes(1);
    expect(exportReceiptBatch).toHaveBeenCalledTimes(1);
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DONE' }) }));
  });
  it('keeps STANDARD OCR-only behavior', async () => {
    await processClaimedJob(claimed({ scanMode: 'STANDARD' }));
    expect(extractReceiptWithOpenAI).toHaveBeenCalled();
    expect(saveQuickReceipt).not.toHaveBeenCalled();
    expect(exportReceiptBatch).not.toHaveBeenCalled();
  });
  it('keeps invalid data in review and never auto-exports it', async () => {
    jest.mocked(extractReceiptWithOpenAI).mockResolvedValue({ ...receipt, kdvAmount: null });
    await processClaimedJob(claimed());
    expect(exportReceiptBatch).not.toHaveBeenCalled();
    expect(writes()).toContainEqual(expect.objectContaining({ $set: expect.objectContaining({ queueState: 'DONE', processingStatus: 'REVIEW_REQUIRED' }) }));
  });
  it('resumes from persisted OCR without rerunning Textract', async () => {
    await processClaimedJob(claimed({ ocrLines: ['SAVED'] }));
    expect(headObject).not.toHaveBeenCalled();
    expect(extractTextFromBuffer).not.toHaveBeenCalled();
    expect(extractReceiptWithOpenAI).toHaveBeenCalledWith(['SAVED'], expect.anything());
  });
  it('retries busy exports using the saved parsed receipt', async () => {
    jest.mocked(exportReceiptBatch).mockResolvedValue({ status: 'busy', results: [] });
    await processClaimedJob(claimed({ receipt, needsReview: false, processingStatus: 'COMPLETED' }));
    expect(extractReceiptWithOpenAI).not.toHaveBeenCalled();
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
  expect(extractReceiptWithOpenAI).not.toHaveBeenCalled();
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
it('resumes parsing from persisted OpenAI output', async () => {
  await processClaimedJob(claimed({ ocrLines: ['saved'], openAiOutput: '{"stored":true}' }));
  expect(extractReceiptWithOpenAI).toHaveBeenCalledWith(['saved'], expect.objectContaining({ rawOutput: '{"stored":true}', onRawOutput: expect.any(Function) }));
});
