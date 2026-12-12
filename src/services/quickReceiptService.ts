import ReceiptModel from '../models/ReceiptModel';
import { UserPlan } from '../models/UserPlanModel';
import { JobDoc } from '../models/JobModel';
import { insertReceipt, receiptIdentity } from './receiptPersistence';
import { getVatBreakdown } from '../utils/vatBreakdown';
import { mapReceiptDataToReceiptModel, parseTransactionDate } from '../utils/receiptMapper';
import { processingFields } from './receiptStatus';

// Pin the charge to one plan before decrementing it. The plan-local ledger and
// decrement share one atomic write, including after an ambiguous DB response.
export async function settleQuickQuota(receipt: any) {
  if (!receipt.quotaPending) return;
  if (!receipt.quotaPlanId) {
    const plan = await UserPlan.findOne({ userId: receipt.userId, isActive: true, quota: { $gt: 0 },
      $or: [{ endDate: null }, { endDate: { $gte: new Date() } }] }).sort({ endDate: 1 });
    if (!plan) throw Object.assign(new Error('No active receipt quota'), { permanent: true, code: 'QUOTA_EXHAUSTED' });
    receipt = await ReceiptModel.findOneAndUpdate({ _id: receipt._id, quotaPlanId: { $exists: false } },
      { $set: { quotaPlanId: String(plan._id) } }, { new: true }) ?? await ReceiptModel.findById(receipt._id);
  }
  const id = String(receipt._id);
  const charged = await UserPlan.findOneAndUpdate({ _id: receipt.quotaPlanId, userId: receipt.userId,
    quota: { $gt: 0 }, isActive: true, receiptCharges: { $ne: id },
    $or: [{ endDate: null }, { endDate: { $gte: new Date() } }] },
  { $inc: { quota: -1 }, $addToSet: { receiptCharges: id } }, { new: true });
  if (!charged && !await UserPlan.exists({ _id: receipt.quotaPlanId, userId: receipt.userId, receiptCharges: id }))
    throw Object.assign(new Error('Reserved plan has no active quota'), { permanent: true, code: 'QUOTA_EXHAUSTED' });
  await ReceiptModel.updateOne({ _id: receipt._id }, { $set: { quotaPending: false } });
}

// No mapper placeholders, guessed dates or zero amounts may become QUICK records.
export function quickReceiptBody(job: Pick<JobDoc, 'receipt' | 'userId' | 'sourceKey'>) {
  const r = job.receipt;
  const text = (value: any) => typeof value === 'string' && value.trim() && !['Bilinmiyor', 'Bilinmeyen Şirket'].includes(value.trim());
  if (!r || !text(r.businessName) || !text(r.receiptNumber) || !text(r.transactionType?.type) || !text(r.paymentType) ||
      !parseTransactionDate(r.transactionDate) || typeof r.totalAmount !== 'number' || !Number.isFinite(r.totalAmount)) return null;
  const details = getVatBreakdown(r);
  if (!details.length || details.some(d => !Number.isFinite(d.vatRate) || d.vatRate < 0 || d.vatRate > 100 || !Number.isFinite(d.vatAmount) || d.vatAmount < 0)) return null;
  if (r.kdvAmount == null && !r.vatBreakdown?.length) return null;
  if (r.kdvAmount != null && (typeof r.kdvAmount !== 'number' || !Number.isFinite(r.kdvAmount))) return null;
  const body = mapReceiptDataToReceiptModel(r, job.userId, '', job.sourceKey);
  body.businessName = body.businessName.trim();
  body.receiptNumber = body.receiptNumber.trim();
  return body;
}
export async function saveQuickReceipt(job: JobDoc) {
  const body = quickReceiptBody(job);
  if (!body) return null;
  const identity = receiptIdentity(body);
  let receipt: any;
  try {
    const inserted = await insertReceipt({ ...body, ...processingFields(body), sourceJobId: job.jobId,
      quotaPending: true, exportStatus: 'NOT_EXPORTED', exportAttemptCount: 0 });
    receipt = inserted.value;
  } catch (e: any) {
    if (e.code !== 11000) throw e;
    receipt = await ReceiptModel.findOne({ $or: [identity, { userId: job.userId, sourceJobId: job.jobId }] });
    if (!receipt) throw e;
  }
  const duplicate = receipt.sourceJobId !== job.jobId;
  if (!duplicate) {
    try { await settleQuickQuota(receipt); }
    catch (error: any) { error.receiptId = String(receipt._id); throw error; }
  }
  return { receipt, duplicate };
}
