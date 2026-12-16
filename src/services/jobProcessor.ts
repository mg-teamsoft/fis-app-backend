import { isRetryable, retryDelay } from './jobRetry';
export { isRetryable } from './jobRetry';
import { logJob } from './jobObservability';
import config from '../configs/config';
import { checkAnomaly } from '../utils/checkAnomaly';
import { extractReceiptFromImage, RECEIPT_VISION_VERSION } from './receiptVisionService';
import { extractReceiptWithOpenAI } from './openaiToReceiptDataService';
import { getObjectBuffer, headObject, uploadBufferToS3 } from './s3Service';
import { JobModel, JobDoc } from '../models/JobModel';
import { randomUuid } from '../utils/cryptoUtil';
import { mapReceiptDataToReceiptModel } from '../utils/receiptMapper';
import { processingFields } from './receiptStatus';
import { exportReceiptBatch } from './receiptExportService';
import { saveQuickReceipt, quickReceiptBody } from './quickReceiptService';
import { initializeAdmission, reserveSlot, releaseSlot, renewSlot } from './jobQueue';
import { JobAdmission } from '../models/JobAdmission';

export type JobParams = { userId: string; sourceKey: string; mime: string; fullname?: string;
  clientScanId?: string; scanMode?: 'STANDARD' | 'QUICK'; autoExport?: boolean };
export class JobConflict extends Error { status = 409; }
export async function findExistingJob(params: JobParams) {
  if (!params.clientScanId) return null;
  const existing = await JobModel.findOne({ userId: params.userId, clientScanId: params.clientScanId });
  if (existing && (existing.sourceKey !== params.sourceKey || (existing.scanMode ?? 'STANDARD') !== (params.scanMode ?? 'STANDARD') ||
    (existing.autoExport ?? false) !== (params.scanMode === 'QUICK' && params.autoExport !== false)))
    throw new JobConflict('clientScanId already belongs to a different image or scan configuration');
  return existing;
}
export async function startJobFromKey(params: JobParams) {
  const existing = await findExistingJob(params);
  if (existing) return { jobId: existing.jobId, job: existing, duplicate: true };
  if (await JobModel.countDocuments({ userId: params.userId, queueState: { $in: ['READY', 'RETRY', 'RUNNING'] } }) >= config.jobMaxPendingPerUser) {
    const concurrent = await findExistingJob(params);
    if (concurrent) return { jobId: concurrent.jobId, job: concurrent, duplicate: true };
    throw Object.assign(new Error('Pending job capacity reached'), { status: 429, code: 'QUEUE_CAPACITY' });
  }
  try {
    const job = await JobModel.create({ ...params, jobId: randomUuid(), scanMode: params.scanMode ?? 'STANDARD',
      autoExport: params.scanMode === 'QUICK' && params.autoExport !== false,
      status: 'queued', processingStatus: 'PENDING', queueState: 'READY', currentStage: 'QUEUED',
      stageHistory: [{ stage: 'QUEUED', at: new Date(), attempt: 0 }],
      analysisAttemptCount: 0, exportAttemptCount: 0, workbookBusyCount: 0, manualRetryCount: 0,
      attemptCount: 0, maxAttempts: config.jobMaxAttempts, nextRetryAt: new Date() });
    return { jobId: job.jobId, job, duplicate: false };
  } catch (e: any) {
    if (e.code !== 11000) throw e;
    const job = await findExistingJob(params);
    if (!job) throw e;
    return { jobId: job.jobId, job, duplicate: true };
  }
}
// Buffer callers also persist the input; closures are never used as queued work.
export async function startJobFromBuffer(params: JobParams & { buffer: Buffer }) {
  const existing = await findExistingJob(params);
  if (existing) return { jobId: existing.jobId, job: existing, duplicate: true };
  await uploadBufferToS3({ key: params.sourceKey, buffer: params.buffer, contentType: params.mime });
  const { buffer, ...rest } = params;
  return startJobFromKey(rest);
}
const workerId = randomUuid();
const running = new Set<Promise<void>>();
let stopping = true;
let timer: NodeJS.Timeout | undefined;
let polling: Promise<void> | undefined;
const lostLease = () => Object.assign(new Error('Worker lease lost'), { leaseLost: true });

export function runnableJobs(now = new Date()) {
  return { $or: [
    { queueState: { $in: ['READY', 'RETRY'] }, nextRetryAt: { $lte: now } },
    { queueState: 'RUNNING', lockExpiresAt: { $lte: now } },
  ] };
}
export async function processClaimedJob(job: JobDoc) {
  const started = Date.now();
  const token = job.leaseToken!;
  let leaseLost = false;
  const controller = new AbortController();
  let stage = job.currentStage ?? 'S3';
  let heartbeat: Promise<void> | undefined;
  const filter = () => ({ jobId: job.jobId, leaseToken: token, queueState: 'RUNNING', lockExpiresAt: { $gt: new Date() } });
  async function write(fields: any, history = false) {
    if (leaseLost) throw lostLease();
    const result = await JobModel.updateOne(filter(), { $set: fields, ...(history ? { $push: { stageHistory: { stage: fields.currentStage, at: new Date(), attempt: job.attemptCount } } } : {}) });
    if (!result.matchedCount) { leaseLost = true; controller.abort(); throw lostLease(); }
    Object.assign(job, fields);
  }
  async function at(name: string) { stage = name; await write({ currentStage: name }, true); logJob('job.stage_started', job, { stage, durationMs: Date.now() - started }); }
  const tick = setInterval(() => {
    if (heartbeat) return;
    heartbeat = (async () => {
      try {
        const slot = await renewSlot(token);
        if (!slot.matchedCount) throw lostLease();
        await write({ lockExpiresAt: new Date(Date.now() + config.jobLeaseMs) });
      } catch { leaseLost = true; controller.abort(); }
    })().finally(() => { heartbeat = undefined; });
  }, Math.max(100, Math.floor(config.jobLeaseMs / 3)));
  try {
    if (!(await renewSlot(token)).matchedCount) throw lostLease();
    if (!job.receipt && (job.analysisAttemptCount ?? job.attemptCount ?? 0) > (job.maxAttempts ?? config.jobMaxAttempts))
      throw Object.assign(new Error('Job attempts exhausted during crash recovery'), { permanent: true });
    if (!job.receipt) {
      // Old text checkpoints are parsed with their original contract. OCR lines alone
      // are insufficient for Vision; unfinished jobs without output use the image.
      if (job.openAiOutput !== undefined && job.extractionVersion && job.extractionVersion !== RECEIPT_VISION_VERSION)
        throw Object.assign(new Error('Unsupported extraction checkpoint version'), { permanent: true, code: 'CHECKPOINT_VERSION' });
      let receipt;
      if (job.openAiOutput !== undefined && !job.extractionVersion) {
        await at('PARSING_MAPPING');
        receipt = await extractReceiptWithOpenAI(job.ocrLines ?? [], { rawOutput: job.openAiOutput });
      } else {
        let buffer: Buffer | undefined;
        if (job.openAiOutput === undefined) {
          await at('S3');
          const head = await headObject(job.sourceKey, controller.signal);
          if (!head.ContentLength || head.ContentLength > 10 * 1024 * 1024 ||
              (head.ContentType && !['image/jpeg', 'image/png', 'application/octet-stream'].includes(head.ContentType)))
            throw Object.assign(new Error('Expected a JPEG/PNG image up to 10 MB'), { permanent: true, code: 'INVALID_IMAGE' });
          if (job.imageETag && job.imageETag !== head.ETag) throw Object.assign(new Error('Source image changed'), { permanent: true });
          await write({ imageETag: head.ETag });
          buffer = await getObjectBuffer(job.sourceKey, head.ETag, controller.signal);
        }
        await at('VISION');
        receipt = await extractReceiptFromImage(buffer, { jobId: job.jobId, signal: controller.signal, onStage: at,
          rawOutput: job.openAiOutput,
          onRawOutput: output => write({ openAiOutput: output, extractionVersion: RECEIPT_VISION_VERSION }) });
      }
      if (receipt.documentType === 'information_slip') {
        await write({ receipt });
      } else {
        await at('MAPPING_VALIDATION');
        const validation = processingFields(mapReceiptDataToReceiptModel(receipt, job.userId, '', job.sourceKey));
        // QUICK accepts valid zero-rate receipts; STANDARD retains its anomaly policy.
        const missingQuickData = job.scanMode === 'QUICK' && !quickReceiptBody({ receipt, userId: job.userId, sourceKey: job.sourceKey });
        if (missingQuickData && !validation.processingError) Object.assign(validation, { processingError: { errorStage: 'VALIDATION', errorCode: 'REQUIRED_FIELD', errorMessage: 'Required source data is missing; no receipt was fabricated' } });
        const needsReview = missingQuickData || validation.processingStatus !== 'COMPLETED' || (job.scanMode !== 'QUICK' && checkAnomaly(receipt));
        await write({ receipt, needsReview, ...validation, processingStatus: needsReview ? 'REVIEW_REQUIRED' : 'COMPLETED' });
      }
    }
    if (job.receipt?.documentType === 'information_slip') {
      await write({ needsReview: false, processingStatus: 'REJECTED', processingError: null,
        retryable: false, queueErrorCode: null, durationMs: Date.now() - started, queueState: 'DONE',
        currentStage: 'COMPLETED', status: 'done', finishedAt: new Date(), error: null }, true);
      return;
    }
    if (job.scanMode === 'QUICK') {
      await at('RECEIPT');
      const saved = await saveQuickReceipt(job);
      if (saved) await write({ receiptId: String(saved.receipt._id), duplicateReceipt: saved.duplicate });
      if (saved && !job.needsReview && job.autoExport && !saved.duplicate) {
        await at('EXPORT_ELIGIBILITY');
        await at('EXPORT');
        const result = await exportReceiptBatch(job.userId, job.fullname ?? '', [String(saved.receipt._id)], undefined, () => write({ currentStage: 'EXPORT' }), async () => {
          if ((job.exportAttemptCount ?? 0) >= config.jobExportMaxAttempts)
            throw Object.assign(new Error('Export retry limit reached'), { code: 'EXPORT_FAILED' });
          await write({ exportAttemptCount: (job.exportAttemptCount ?? 0) + 1 });
        }, true);
        await write({ autoExportResult: { ...result, results: result.results.map(({ filePath, ...item }) => item) } });
        logJob('job.export_result', job, { stage, exportStatus: result.status });
        if (result.status === 'busy') await write({ workbookBusyCount: (job.workbookBusyCount ?? 0) + 1 });
        // Busy is safe to retry without rerunning OCR or charging quota.
        const failed = result.results.find(r => r.code === 'EXPORT_FAILED' && r.retryable);
        if (result.status === 'busy' || failed) throw Object.assign(new Error(result.status === 'busy' ? 'Workbook busy' : 'Transient workbook failure'),
          { code: result.status === 'busy' ? 'WORKBOOK_BUSY' : 'EXPORT_FAILED', headers: { 'retry-after-ms': failed?.retryAfterMs } });
      }
    }
    await write({ processingStatus: job.needsReview ? 'REVIEW_REQUIRED' : 'COMPLETED', retryable: false, queueErrorCode: null, durationMs: Date.now() - started, queueState: 'DONE', currentStage: 'COMPLETED', status: 'done', finishedAt: new Date(), error: null }, true);
  } catch (error: any) {
    if (leaseLost || error.leaseLost) return;
    const canRetry = isRetryable(error);
    const busy = error.code === 'WORKBOOK_BUSY';
    const attempt = busy ? job.workbookBusyCount ?? 1 : stage === 'EXPORT' ? job.exportAttemptCount ?? 1 : job.analysisAttemptCount ?? job.attemptCount ?? 1;
    const limit = busy ? config.jobMaxBusyWaits : stage === 'EXPORT' ? config.jobExportMaxAttempts : job.maxAttempts ?? config.jobMaxAttempts;
    const retry = canRetry && attempt < limit;
    logJob(retry ? 'job.retry_scheduled' : 'job.failed', job, { stage, errorCode: error.code ?? error.name ?? 'PROCESSING_FAILED', durationMs: Date.now() - started });
    await write({ retryable: canRetry, queueErrorCode: error.code ?? error.name ?? 'PROCESSING_FAILED', durationMs: Date.now() - started, queueState: retry ? 'RETRY' : 'DEAD', status: retry ? 'queued' : 'error',
      processingStatus: stage === 'EXPORT' ? job.processingStatus : retry ? 'PENDING' : 'FAILED',
      processingError: stage === 'EXPORT' ? job.processingError : { errorStage: stage, errorCode: error.code ?? 'PROCESSING_FAILED', errorMessage: error.message },
      ...(error.receiptId ? { receiptId: error.receiptId } : {}),
      error: error.message, nextRetryAt: new Date(Date.now() + retryDelay(attempt, error)),
      ...(!retry ? { finishedAt: new Date() } : {}) });
  } finally {
    logJob('job.attempt_finished', job, { stage, durationMs: Date.now() - started });
    clearInterval(tick);
    if (heartbeat) await heartbeat;
  }
}
async function poll() {
  // Round robin across eligible users, regardless of one user's backlog size.
  const users = await JobModel.aggregate([{ $match: runnableJobs() }, { $group: { _id: '$userId' } }, { $sort: { _id: 1 } }]);
  const state = await JobAdmission.findById('ocr');
  const last = state?.lastUser ?? '';
  const ordered = [...users.filter(u => u._id > last), ...users.filter(u => u._id <= last)];
  for (const user of ordered) {
    if (stopping || running.size >= config.jobConcurrency) break;
    const token = randomUuid();
    if (!await reserveSlot(user._id, token)) continue;
    try {
      const job = await JobModel.findOneAndUpdate({ userId: user._id, ...runnableJobs() }, [{ $set: {
        queueState: 'RUNNING', status: 'processing',
        processingStatus: { $cond: [{ $ne: [{ $ifNull: ['$receipt', null] }, null] }, '$processingStatus', 'PROCESSING'] },
        workerId: { $literal: workerId }, leaseToken: { $literal: token },
        lockedAt: new Date(), lockExpiresAt: new Date(Date.now() + config.jobLeaseMs),
        attemptCount: { $add: [{ $ifNull: ['$attemptCount', 0] }, 1] },
        analysisAttemptCount: { $add: [{ $ifNull: ['$analysisAttemptCount', 0] },
          { $cond: [{ $eq: [{ $ifNull: ['$receipt', null] }, null] }, 1, 0] }] },
      } }], { sort: { createdAt: 1 }, new: true });
      if (!job) { await releaseSlot(token); continue; }
      // A recovered validated receipt keeps its validation result.
      if (job.receipt) job.processingStatus = job.needsReview ? 'REVIEW_REQUIRED' : 'COMPLETED';
      const task = processClaimedJob(job).catch(e => console.error(JSON.stringify({ event: 'job.worker_error', errorCode: e?.name ?? 'Error' }))).finally(async () => {
        try { await releaseSlot(token); } catch (e) { console.error(JSON.stringify({ event: 'job.release_error' })); } finally { running.delete(task); }
      });
      running.add(task);
    } catch (e) { await releaseSlot(token); throw e; }
  }
}
export async function startJobWorker() {
  await JobModel.init(); // Unique clientScanId index must exist before accepting work.
  await initializeAdmission();
  stopping = false;
  const schedule = () => {
    if (stopping) return;
    polling = poll().catch(e => console.error(JSON.stringify({ event: 'job.poll_error', errorCode: e?.name ?? 'Error' }))).finally(() => {
      polling = undefined;
      if (!stopping) timer = setTimeout(schedule, config.jobPollMs);
    });
  };
  schedule();
}
export async function stopJobWorker() {
  stopping = true;
  clearTimeout(timer);
  if (polling) await polling;
  await Promise.allSettled([...running]);
}
