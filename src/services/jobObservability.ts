import { JobModel } from '../models/JobModel';
// Explicit allowlist. Never serialize errors, OCR, source keys or signed URLs.
export function logJob(event: string, job: any, extra: { stage?: string; errorCode?: string; durationMs?: number; exportStatus?: string } = {}) {
  console.log(JSON.stringify({ event, jobId: job.jobId, clientScanId: job.clientScanId,
    workerId: job.workerId, receiptId: job.receiptId, attemptCount: job.attemptCount,
    analysisAttemptCount: job.analysisAttemptCount, exportAttemptCount: job.exportAttemptCount,
    at: new Date().toISOString(), ...extra }));
}
export async function jobMetrics(userId: string) {
  const [metrics] = await JobModel.aggregate([{ $match: { userId } }, { $group: { _id: null,
    pending: { $sum: { $cond: [{ $eq: ['$queueState', 'READY'] }, 1, 0] } },
    running: { $sum: { $cond: [{ $eq: ['$queueState', 'RUNNING'] }, 1, 0] } },
    completed: { $sum: { $cond: [{ $eq: ['$queueState', 'DONE'] }, 1, 0] } },
    failed: { $sum: { $cond: [{ $eq: ['$queueState', 'DEAD'] }, 1, 0] } },
    retrying: { $sum: { $cond: [{ $eq: ['$queueState', 'RETRY'] }, 1, 0] } },
    averageDurationMs: { $avg: '$durationMs' },
    oldestPendingAt: { $min: { $cond: [{ $in: ['$queueState', ['READY', 'RETRY']] }, '$createdAt', null] } },
    exportSuccess: { $sum: { $cond: [{ $in: ['success', { $ifNull: ['$autoExportResult.results.status', []] }] }, 1, 0] } },
    exportFailed: { $sum: { $cond: [{ $in: ['failed', { $ifNull: ['$autoExportResult.results.status', []] }] }, 1, 0] } },
  } }]);
  const result = metrics ?? { pending: 0, running: 0, completed: 0, failed: 0, retrying: 0, averageDurationMs: null,
    oldestPendingAt: null, exportSuccess: 0, exportFailed: 0 };
  delete result._id;
  return { ...result, oldestPendingAgeMs: result.oldestPendingAt ? Math.max(0, Date.now() - new Date(result.oldestPendingAt).getTime()) : null };
}
