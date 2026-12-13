import config from '../configs/config';
import { JobAdmission } from '../models/JobAdmission';

export function validateQueueConfig() {
  const invalid = (key: string, message: string) => Object.assign(new Error(message), { code: 'INVALID_QUEUE_CONFIG', configKey: key });
  for (const key of ['jobConcurrency', 'jobUserConcurrency', 'jobPollMs', 'jobLeaseMs', 'jobMaxAttempts', 'jobExportMaxAttempts', 'jobMaxBusyWaits', 'jobMaxManualRetries', 'jobMaxPendingPerUser'] as const)
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw invalid(key, `Invalid ${key}`);
  if (config.excelUserConcurrency !== 1) throw invalid('EXCEL_USER_CONCURRENCY', 'EXCEL_USER_CONCURRENCY must be 1 for the shared workbook');
  if (config.jobLeaseMs < 3 * config.jobPollMs) throw invalid('JOB_LEASE_MS', 'JOB_LEASE_MS must be at least 3 * JOB_POLL_MS');
}
export async function initializeAdmission() {
  validateQueueConfig();
  try { await JobAdmission.updateOne({ _id: 'ocr' }, { $setOnInsert: { slots: [], globalLimit: config.jobConcurrency, userLimit: config.jobUserConcurrency } }, { upsert: true }); } catch (e: any) { if (e.code !== 11000) throw e; }
  const state = await JobAdmission.findById('ocr');
  if (state?.globalLimit !== config.jobConcurrency || state?.userLimit !== config.jobUserConcurrency)
    throw Object.assign(new Error('Queue concurrency settings differ from the cluster admission configuration'), { code: 'QUEUE_ADMISSION_CONFIG_MISMATCH' });
}
export async function reserveSlot(userId: string, token: string) {
  const now = new Date();
  const live = { $filter: { input: { $ifNull: ['$slots', []] }, as: 'slot', cond: { $gt: ['$$slot.expiresAt', now] } } };
  return JobAdmission.findOneAndUpdate({ _id: 'ocr', $expr: { $and: [
    { $lt: [{ $size: live }, '$globalLimit'] },
    { $lt: [{ $size: { $filter: { input: live, as: 'slot', cond: { $eq: ['$$slot.userId', userId] } } } }, '$userLimit'] },
  ] } }, [{ $set: { lastUser: { $literal: userId }, slots: { $concatArrays: [live,
    { $literal: [{ token, userId, expiresAt: new Date(Date.now() + config.jobLeaseMs) }] }] } } }], { new: true });
}
export async function renewSlot(token: string) {
  return JobAdmission.updateOne({ _id: 'ocr', slots: { $elemMatch: { token, expiresAt: { $gt: new Date() } } } },
    { $set: { 'slots.$.expiresAt': new Date(Date.now() + config.jobLeaseMs) } });
}
export async function releaseSlot(token: string) {
  await JobAdmission.updateOne({ _id: 'ocr' }, { $pull: { slots: { token } } });
}
