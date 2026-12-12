import { beforeEach, expect, it, jest } from '@jest/globals';
jest.mock('../models/JobModel', () => ({ JobModel: { findOne: jest.fn(), findOneAndUpdate: jest.fn() } }));
jest.mock('../models/ReceiptModel', () => ({ __esModule: true, default: { findOne: jest.fn() } }));
import { JobModel } from '../models/JobModel';
import ReceiptModel from '../models/ReceiptModel';
import { retryJob, publicJobStatus } from './jobManagement';
const failed = { jobId: 'job', userId: 'owner', queueState: 'DEAD', retryable: true, manualRetryCount: 0, updatedAt: new Date() };
beforeEach(() => { jest.resetAllMocks(); jest.mocked(JobModel.findOne).mockResolvedValue(failed as any); });
it('does not reveal another user job', async () => {
  jest.mocked(JobModel.findOne).mockResolvedValue(null);
  expect((await retryJob('owner', 'foreign')).status).toBe(404);
  expect(JobModel.findOne).toHaveBeenCalledWith({ userId: 'owner', jobId: 'foreign' });
});
it.each(['UNKNOWN', 'OUTCOME_UNKNOWN', 'EXPORTING', 'EXPORTED'])('prevents unsafe retry when the linked receipt is %s', async exportStatus => {
  jest.mocked(JobModel.findOne).mockResolvedValue({ ...failed, receiptId: 'receipt' } as any);
  jest.mocked(ReceiptModel.findOne).mockResolvedValue({ _id: 'receipt', exportStatus } as any);
  expect((await retryJob('owner', 'job')).status).toBe(409);
  expect(JobModel.findOneAndUpdate).not.toHaveBeenCalled();
});
it('atomically requeues a transient terminal failure without accepting client fields', async () => {
  jest.mocked(JobModel.findOneAndUpdate).mockResolvedValue({ ...failed, queueState: 'RETRY', retryable: false } as any);
  const result = await retryJob('owner', 'job');
  expect(result.status).toBe(200);
  expect(JobModel.findOneAndUpdate).toHaveBeenCalledWith(expect.objectContaining({ userId: 'owner', queueState: 'DEAD', updatedAt: failed.updatedAt }),
    expect.objectContaining({ $inc: { manualRetryCount: 1 }, $set: expect.objectContaining({ queueState: 'RETRY' }) }), { new: true });
});
it('refuses racing manual retry requests after the first state change', async () => {
  jest.mocked(JobModel.findOneAndUpdate).mockResolvedValue(null);
  expect((await retryJob('owner', 'job')).status).toBe(409);
});
it('does not offer retries for user review or permanent errors', () => {
  expect(publicJobStatus({ queueState: 'DONE', needsReview: true }).canRetry).toBe(false);
  expect(publicJobStatus({ ...failed, retryable: false }).canRetry).toBe(false);
});
