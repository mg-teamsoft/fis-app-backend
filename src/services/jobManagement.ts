import { JobModel, JobDoc } from '../models/JobModel';
import ReceiptModel from '../models/ReceiptModel';
import { manualRetryAllowed, retryDelay } from './jobRetry';
import { jobStatus, receiptStatus } from './receiptStatus';

const unsafeExport = ['EXPORTED', 'UNKNOWN', 'EXPORTING', 'OUTCOME_UNKNOWN'];
export function publicJobStatus(job: any, receipt?: any) {
  return { ...jobStatus(job), canRetry: manualRetryAllowed(job) && (!receipt || !unsafeExport.includes(receipt.exportStatus ?? 'UNKNOWN')),
    receiptStatus: receipt ? { id: String(receipt._id), ...receiptStatus(receipt) } : null };
}
export async function linkedReceipts(userId: string, jobs: JobDoc[]) {
  const ids = jobs.map(j => j.receiptId).filter(Boolean);
  if (!ids.length) return new Map<string, any>();
  const receipts = await ReceiptModel.find({ _id: { $in: ids }, userId });
  return new Map(receipts.map(r => [String(r._id), r]));
}
export async function retryJob(userId: string, jobId: string) {
  const job = await JobModel.findOne({ userId, jobId });
  if (!job) return { status: 404, body: { code: 'JOB_NOT_FOUND', message: 'Job not found' } };
  const receipt = job.receiptId ? await ReceiptModel.findOne({ _id: job.receiptId, userId }) : null;
  if (!publicJobStatus(job, receipt).canRetry)
    return { status: 409, body: { code: 'JOB_NOT_RETRYABLE', message: 'Job requires review or cannot be retried safely' } };
  const current = await JobModel.findOneAndUpdate({ jobId, userId, queueState: 'DEAD', retryable: true, updatedAt: job.updatedAt }, {
    $set: { queueState: 'RETRY', status: 'queued', nextRetryAt: new Date(Math.max(job.nextRetryAt?.getTime() ?? 0, Date.now() + retryDelay(1, {}))),
      analysisAttemptCount: 0, exportAttemptCount: 0, workbookBusyCount: 0, retryable: false,
      ...(job.receipt ? {} : { processingStatus: 'PENDING', processingError: null }) },
    $inc: { manualRetryCount: 1 }, $unset: { finishedAt: 1 },
  }, { new: true });
  if (!current) return { status: 409, body: { code: 'STATE_CHANGED', message: 'Job changed; reload and retry' } };
  return { status: 200, body: { status: 'success', jobId, job: publicJobStatus(current, receipt) } };
}
