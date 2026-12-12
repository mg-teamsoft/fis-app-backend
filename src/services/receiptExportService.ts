import ReceiptModel from '../models/ReceiptModel';
import { ExcelExportLock } from '../models/ExcelExportLock';
import { exportableStatuses, receiptStatus, receiptToExcelData } from './receiptStatus';
import { validateByUserId } from '../utils/rulesValidator';
import { writeReceiptToS3WithMonthlySheets } from './excelWriterWithExcelJs';

export type ExportItem = { id: string; status: 'success' | 'failed' | 'skipped'; code?: string; message?: string; filePath?: string; sheet?: string; row?: number; retryable?: boolean; retryAfterMs?: number };

export async function exportReceiptBatch(userId: string, fullname: string, ids: string[], onExport?: (receipt: any) => void, guard?: () => Promise<void>, onReserved?: () => Promise<void>, automatic = false): Promise<{ status: 'busy' | 'completed'; results: ExportItem[] }> {
  try { await ExcelExportLock.create({ _id: userId }); }
  catch (e: any) {
    if (e.code === 11000) return { status: 'busy', results: ids.map(id => ({ id, status: 'skipped', code: 'WORKBOOK_BUSY' })) };
    throw e;
  }
  const results: ExportItem[] = [];
  let stopped = false;
  let retainLock = false;
  try {
    for (const id of [...new Set(ids)]) {
      if (stopped) { results.push({ id, status: 'skipped', code: 'BATCH_STOPPED' }); continue; }
      await guard?.();
      const receipt = await ReceiptModel.findOne({ _id: id, userId });
      if (!receipt) { results.push({ id, status: 'skipped', code: 'NOT_FOUND' }); continue; }
      const eligibility = receiptStatus(receipt);
      if (automatic && eligibility.exportStatus === 'UNKNOWN') { results.push({ id, status: 'skipped', code: 'EXPORT_UNKNOWN' }); continue; }
      if (!eligibility.canExport) { results.push({ id, status: 'skipped', code: eligibility.cannotExportReason! }); continue; }
      const payload = receiptToExcelData(receipt);
      const rules = await validateByUserId(userId, payload);
      if (!rules.ok) { results.push({ id, status: 'skipped', code: 'RULE_VIOLATION', message: rules.reason }); continue; }
      // updatedAt protects against edits between validation and reservation.
      const claimed = await ReceiptModel.findOneAndUpdate({ _id: id, userId,
        // UNKNOWN is intentionally accepted for user-selected legacy receipts.
        exportStatus: receipt.exportStatus == null ? { $exists: false } : { $in: [...exportableStatuses], $eq: receipt.exportStatus },
        processingStatus: receipt.processingStatus ?? { $exists: false },
        updatedAt: receipt.get('updatedAt'),
      }, { $set: { exportStatus: 'EXPORTING', exportError: null, processingStatus: 'COMPLETED', processingError: null, processedAt: new Date() }, $inc: { exportAttemptCount: 1 } }, { new: true });
      if (!claimed) { results.push({ id, status: 'skipped', code: 'STATE_CHANGED' }); continue; }
      let result;
      try { await guard?.(); await onReserved?.(); }
      catch (error) {
        // Reservation exists but no S3 write has started.
        await ReceiptModel.updateOne({ _id: id, userId, exportStatus: 'EXPORTING' }, { $set: { exportStatus: 'FAILED' } });
        throw error;
      }
      retainLock = true;
      try { result = await writeReceiptToS3WithMonthlySheets(userId, fullname, payload); }
      catch (e: any) { result = { status: 'error', message: e.message, uncertain: true }; }
      if (result.status === 'success') {
        await ReceiptModel.updateOne({ _id: id, userId, exportStatus: 'EXPORTING' }, { $set: {
          exportStatus: 'EXPORTED', exportedAt: new Date(), exportError: null,
        } });
        retainLock = false;
        onExport?.(claimed);
        results.push({ id, status: 'success', message: result.message, filePath: result.filePath, sheet: result.sheet, row: result.row });
      } else {
        retainLock = Boolean(result.uncertain);
        const code = result.uncertain ? 'EXPORT_OUTCOME_UNKNOWN' : 'EXPORT_FAILED';
        await ReceiptModel.updateOne({ _id: id, userId, exportStatus: 'EXPORTING' }, { $set: {
          exportStatus: result.uncertain ? 'OUTCOME_UNKNOWN' : 'FAILED',
          exportError: { errorStage: 'EXPORT', errorCode: code, errorMessage: result.message },
        } });
        results.push({ id, status: 'failed', code, message: result.message, retryable: !result.uncertain && result.retryable === true, retryAfterMs: result.retryAfterMs });
        stopped = true;
      }
    }
    return { status: 'completed', results };
  } finally { if (!retainLock) await ExcelExportLock.deleteOne({ _id: userId }); }
}
