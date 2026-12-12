/** Offline preparation only. Dry-run by default; no startup migration. */
import mongoose from 'mongoose';
import { JobModel } from '../models/JobModel';
import ReceiptModel from '../models/ReceiptModel';
import config from '../configs/config';

async function main() {
  const uri = process.env.QUICK_SCAN_MIGRATION_URI;
  if (!uri) throw new Error('QUICK_SCAN_MIGRATION_URI is required');
  if (process.env.NODE_ENV === 'production') throw new Error('This preparation script must not run in production');
  const apply = process.argv.includes('--apply');
  const resume = process.argv.includes('--resume-legacy');
  if (resume && (!apply || !process.argv.includes('--workers-stopped')))
    throw new Error('--resume-legacy requires --apply --workers-stopped; never requeue work owned by old workers');
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  try {
    const [duplicateScans, duplicateSources] = await Promise.all([
      JobModel.collection.aggregate([{ $match: { clientScanId: { $type: 'string' } } },
        { $group: { _id: { userId: '$userId', clientScanId: '$clientScanId' }, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $count: 'n' }]).toArray(),
      ReceiptModel.collection.aggregate([{ $match: { sourceJobId: { $type: 'string' } } },
        { $group: { _id: '$sourceJobId', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $count: 'n' }]).toArray(),
    ]);
    const legacy = { queueState: { $exists: false }, status: { $in: ['queued', 'processing'] } };
    const legacyCount = await JobModel.collection.countDocuments(legacy);
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', duplicateScanGroups: duplicateScans[0]?.n ?? 0,
      duplicateSourceGroups: duplicateSources[0]?.n ?? 0, legacyPending: legacyCount,
      indexes: { jobs: JobModel.schema.indexes(), receipts: ReceiptModel.schema.indexes() } }));
    if (!apply) return;
    if (duplicateScans.length || duplicateSources.length) throw new Error('Duplicate identities require manual reconciliation; nothing is deleted');
    // createIndexes is additive; never syncIndexes/drop indexes or rewrite receipts.
    await JobModel.createIndexes();
    await ReceiptModel.createIndexes();
    if (resume) {
      const result = await JobModel.collection.updateMany(legacy, { $set: { scanMode: 'STANDARD', autoExport: false,
        queueState: 'READY', processingStatus: 'PENDING', nextRetryAt: new Date(), attemptCount: 0,
        analysisAttemptCount: 0, maxAttempts: config.jobMaxAttempts, updatedAt: new Date() } });
      console.log(JSON.stringify({ legacyResumed: result.modifiedCount }));
    }
  } finally { await mongoose.disconnect(); }
}
if (require.main === module) main().catch(() => { console.error('Quick Scan preparation failed; inspect target configuration and duplicate/index counts'); process.exitCode = 1; });
