/** Offline/manual migration. Dry-run by default. Never called by app startup. */
import mongoose from 'mongoose';
import ReceiptModel from '../models/ReceiptModel';
import { processingFields } from '../services/receiptStatus';

async function main() {
  const uri = process.env.RECEIPT_STATUS_MIGRATION_URI;
  if (!uri) throw new Error('RECEIPT_STATUS_MIGRATION_URI is required; verify the target environment before using --apply');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  let inspected = 0, changed = 0;
  try {
    const cursor = ReceiptModel.collection.find({ $or: [
      { processingStatus: { $exists: false } }, { exportStatus: { $exists: false } },
    ] });
    for await (const receipt of cursor) {
      inspected++;
      const fields: any = {};
      if (!receipt.processingStatus) Object.assign(fields, processingFields(receipt), { processedAt: null });
      if (!receipt.exportStatus) fields.exportStatus = 'UNKNOWN';
      // No invented timestamps or export attempts for historical records.
      if (apply) {
        const result = await ReceiptModel.collection.updateOne({ _id: receipt._id,
          processingStatus: receipt.processingStatus ?? { $exists: false },
          exportStatus: receipt.exportStatus ?? { $exists: false },
          updatedAt: receipt.updatedAt ?? { $exists: false },
        }, { $set: fields });
        changed += result.modifiedCount;
      }
    }
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', inspected, changed }));
  } finally { await mongoose.disconnect(); }
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
