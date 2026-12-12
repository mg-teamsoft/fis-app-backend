import { beforeEach, expect, it, jest } from '@jest/globals';
jest.mock('../models/ReceiptModel', () => ({ __esModule: true, default: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn() } }));
jest.mock('../models/ExcelExportLock', () => ({ ExcelExportLock: { create: jest.fn(), deleteOne: jest.fn() } }));
jest.mock('../utils/rulesValidator', () => ({ validateByUserId: jest.fn() }));
jest.mock('./excelWriterWithExcelJs', () => ({ writeReceiptToS3WithMonthlySheets: jest.fn() }));
import ReceiptModel from '../models/ReceiptModel';
import { ExcelExportLock } from '../models/ExcelExportLock';
import { validateByUserId } from '../utils/rulesValidator';
import { writeReceiptToS3WithMonthlySheets } from './excelWriterWithExcelJs';
import { exportReceiptBatch } from './receiptExportService';
const receipt = { businessName: 'Shop', receiptNumber: '1', totalAmount: 120, vatAmount: 20, vatRate: 20,
  vatBreakdown: [{ vatRate: 20, vatAmount: 20 }], transactionDate: new Date('2026-11-01'),
  transactionType: 'purchase', paymentType: 'card', processingStatus: 'COMPLETED', exportStatus: 'NOT_EXPORTED',
  get: () => new Date('2026-11-02') };
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(ReceiptModel.findOne).mockResolvedValue(receipt as any);
  jest.mocked(ReceiptModel.findOneAndUpdate).mockResolvedValue(receipt as any);
  jest.mocked(validateByUserId).mockResolvedValue({ ok: true });
  jest.mocked(writeReceiptToS3WithMonthlySheets).mockResolvedValue({ status: 'success', message: 'Satır eklendi.', row: 4 });
});
it('deduplicates IDs and scopes reads and atomic claims to the owner', async () => {
  const batch = await exportReceiptBatch('owner', 'Name', ['one', 'one']);
  expect(batch.results).toHaveLength(1);
  expect(ReceiptModel.findOne).toHaveBeenCalledWith({ _id: 'one', userId: 'owner' });
  expect(ReceiptModel.findOneAndUpdate).toHaveBeenCalledWith(expect.objectContaining({ userId: 'owner', exportStatus: { $in: ['NOT_EXPORTED', 'FAILED', 'UNKNOWN'], $eq: 'NOT_EXPORTED' }, updatedAt: expect.any(Date) }), expect.objectContaining({ $inc: { exportAttemptCount: 1 } }), { new: true });
  expect(ReceiptModel.updateOne).toHaveBeenCalledWith(expect.objectContaining({ userId: 'owner' }), { $set: expect.objectContaining({ exportStatus: 'EXPORTED' }) });
});
it('isolates unsuitable and foreign receipts from valid receipts', async () => {
  jest.mocked(ReceiptModel.findOne).mockResolvedValueOnce(null).mockResolvedValueOnce({ ...receipt, exportStatus: 'EXPORTED' } as any).mockResolvedValueOnce(receipt as any);
  const batch = await exportReceiptBatch('owner', 'Name', ['foreign', 'old', 'good']);
  expect(batch.results.map(r => r.status)).toEqual(['skipped', 'skipped', 'success']);
  expect(writeReceiptToS3WithMonthlySheets).toHaveBeenCalledTimes(1);
});
it('stops safely after a shared file failure while preserving earlier success', async () => {
  jest.mocked(writeReceiptToS3WithMonthlySheets).mockResolvedValueOnce({ status: 'success', message: 'ok' }).mockResolvedValueOnce({ status: 'error', message: 'read failed', uncertain: false });
  const batch = await exportReceiptBatch('owner', 'Name', ['one', 'two', 'three']);
  expect(batch.results.map(r => r.status)).toEqual(['success', 'failed', 'skipped']);
  expect(ReceiptModel.updateOne).toHaveBeenLastCalledWith(expect.anything(), { $set: expect.objectContaining({ exportStatus: 'FAILED' }) });
  expect(ExcelExportLock.deleteOne).toHaveBeenCalled();
});
it('keeps ambiguous writes OUTCOME_UNKNOWN and retains the workbook lock for reconciliation', async () => {
  jest.mocked(writeReceiptToS3WithMonthlySheets).mockResolvedValue({ status: 'error', message: 'timeout', uncertain: true });
  await exportReceiptBatch('owner', 'Name', ['one']);
  expect(ReceiptModel.updateOne).toHaveBeenCalledWith(expect.anything(), { $set: expect.objectContaining({ exportStatus: 'OUTCOME_UNKNOWN' }) });
  expect(ExcelExportLock.deleteOne).not.toHaveBeenCalled();
});
it('blocks simultaneous requests across workers through the unique Mongo lock', async () => {
  let locked = false;
  jest.mocked(ExcelExportLock.create).mockImplementation((async () => {
    if (locked) throw { code: 11000 };
    locked = true;
    return {};
  }) as any);
  const [a, b] = await Promise.all([exportReceiptBatch('owner', 'Name', ['one']), exportReceiptBatch('owner', 'Name', ['one'])]);
  expect([a.status, b.status].sort()).toEqual(['busy', 'completed']);
  expect(writeReceiptToS3WithMonthlySheets).toHaveBeenCalledTimes(1);
});
it('never writes when reservation loses to an edit or concurrent claim', async () => {
  jest.mocked(ReceiptModel.findOneAndUpdate).mockResolvedValue(null);
  const batch = await exportReceiptBatch('owner', 'Name', ['one']);
  expect(batch.results[0]).toMatchObject({ status: 'skipped', code: 'STATE_CHANGED' });
  expect(writeReceiptToS3WithMonthlySheets).not.toHaveBeenCalled();
});
it('retries valid export failures without calling OCR and enforces current user rules', async () => {
  jest.mocked(ReceiptModel.findOne).mockResolvedValue({ ...receipt, exportStatus: 'FAILED' } as any);
  await exportReceiptBatch('owner', 'Name', ['one']);
  expect(writeReceiptToS3WithMonthlySheets).toHaveBeenCalledTimes(1);
  jest.mocked(validateByUserId).mockResolvedValue({ ok: false, reason: 'limit' });
  const batch = await exportReceiptBatch('owner', 'Name', ['two']);
  expect(batch.results[0]).toMatchObject({ code: 'RULE_VIOLATION', status: 'skipped' });
});
it('provides the reserved snapshot for legacy download after successful persistence only', async () => {
  const snapshot = jest.fn();
  const claimed = { ...receipt, receiptNumber: 'reserved-snapshot' };
  jest.mocked(ReceiptModel.findOneAndUpdate).mockResolvedValue(claimed as any);
  await exportReceiptBatch('owner', 'Name', ['one'], snapshot);
  expect(snapshot).toHaveBeenCalledWith(claimed);
  expect(snapshot.mock.invocationCallOrder[0]).toBeGreaterThan(jest.mocked(ReceiptModel.updateOne).mock.invocationCallOrder[0]);
});

it.each([false, true])('exports user-selected unknown history with missing legacy statuses=%s', async missing => {
  jest.mocked(ReceiptModel.findOne).mockResolvedValue({ ...receipt,
    exportStatus: missing ? undefined : 'UNKNOWN', processingStatus: missing ? undefined : 'COMPLETED',
  } as any);
  const batch = await exportReceiptBatch('owner', 'Name', ['legacy']);
  expect(batch.results[0].status).toBe('success');
  expect(ReceiptModel.findOneAndUpdate).toHaveBeenCalledWith(expect.objectContaining({
    userId: 'owner', exportStatus: missing ? { $exists: false } : { $in: ['NOT_EXPORTED', 'FAILED', 'UNKNOWN'], $eq: 'UNKNOWN' },
    processingStatus: missing ? { $exists: false } : 'COMPLETED',
  }), expect.anything(), { new: true });
  expect(writeReceiptToS3WithMonthlySheets).toHaveBeenCalledTimes(1);
});
it('does not reserve or write an uncertain last attempt', async () => {
  jest.mocked(ReceiptModel.findOne).mockResolvedValue({ ...receipt, exportStatus: 'OUTCOME_UNKNOWN' } as any);
  const batch = await exportReceiptBatch('owner', 'Name', ['uncertain']);
  expect(batch.results[0]).toMatchObject({ status: 'skipped', code: 'EXPORT_OUTCOME_UNKNOWN' });
  expect(ReceiptModel.findOneAndUpdate).not.toHaveBeenCalled();
  expect(writeReceiptToS3WithMonthlySheets).not.toHaveBeenCalled();
});

it('retains the workbook lock when upload succeeds but status persistence fails', async () => {
  jest.mocked(ReceiptModel.updateOne).mockRejectedValue(new Error('database unavailable'));
  await expect(exportReceiptBatch('owner', 'Name', ['one'])).rejects.toThrow('database unavailable');
  expect(ExcelExportLock.deleteOne).not.toHaveBeenCalled();
});
it('a stale worker cannot start another workbook write', async () => {
  const guard = jest.fn<() => Promise<void>>().mockRejectedValue(new Error('lease lost'));
  await expect(exportReceiptBatch('owner', 'Name', ['one'], undefined, guard)).rejects.toThrow('lease lost');
  expect(writeReceiptToS3WithMonthlySheets).not.toHaveBeenCalled();
});
it('never automatically exports UNKNOWN historical receipts', async () => {
  jest.mocked(ReceiptModel.findOne).mockResolvedValue({ ...receipt, exportStatus: 'UNKNOWN' } as any);
  const batch = await exportReceiptBatch('owner', 'Name', ['one'], undefined, undefined, undefined, true);
  expect(batch.results[0].code).toBe('EXPORT_UNKNOWN');
  expect(writeReceiptToS3WithMonthlySheets).not.toHaveBeenCalled();
});
it('counts an actual automatic write reservation separately from workbook busy', async () => {
  const reserved = jest.fn<() => Promise<void>>().mockResolvedValue();
  await exportReceiptBatch('owner', 'Name', ['one'], undefined, undefined, reserved, true);
  expect(reserved).toHaveBeenCalledTimes(1);
  jest.mocked(ExcelExportLock.create).mockRejectedValue({ code: 11000 });
  await exportReceiptBatch('owner', 'Name', ['two'], undefined, undefined, reserved, true);
  expect(reserved).toHaveBeenCalledTimes(1);
});
