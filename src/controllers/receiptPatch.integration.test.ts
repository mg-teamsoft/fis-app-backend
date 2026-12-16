import { beforeAll, beforeEach, afterAll, describe, expect, it, jest } from '@jest/globals';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
jest.mock('../utils/jwtUtil', () => ({ JwtUtil: { extractUser: jest.fn(async () => ({ userId: 'patch-owner' })) } }));
jest.mock('../services/s3Service', () => ({ createPresignedGetUrl: jest.fn() }));
jest.mock('../utils/consumeQuota', () => ({ consumeQuota: jest.fn() }));
import ReceiptModel from '../models/ReceiptModel';
import { listReceiptListItems, updateReceiptVat } from './receiptController';
import { consumeQuota } from '../utils/consumeQuota';

const uri = process.env.RECEIPT_PATCH_TEST_MONGO;
const suite = uri ? describe : describe.skip;
const body = () => ({ businessName: 'Test Market', businessTaxNo: '01234567890', receiptNumber: '0009',
  transactionDate: '2026-12-01T00:00:00.000', totalAmount: 495, vatAmount: 4.9, vatRate: 1,
  transactionType: 'ALIŞVERİŞ', paymentType: 'Kredi Kartı', vatBreakdown: [{ vatRate: 1, vatAmount: 4.9 }] });
const create = (extra: Record<string, unknown> = {}) => ReceiptModel.create({ ...body(), userId: 'patch-owner',
  transactionDate: new Date('2026-12-01T00:00:00Z'), exportStatus: 'NOT_EXPORTED', ...extra });
async function patch(id: string, data: Record<string, unknown>) {
  const res: any = { locals: {}, statusCode: 200, body: null,
    status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; return this; } };
  await updateReceiptVat({ params: { id }, body: data } as unknown as Request, res as Response);
  return res;
}

suite('receipt PATCH against real standalone MongoDB unique indexes', () => {
  beforeAll(async () => {
    if (!/^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(uri!)) throw new Error('Only a disposable local MongoDB URI is allowed');
    await mongoose.connect(uri!, { dbName: `receipt_patch_test_${randomUUID().replace(/-/g, '')}`, autoIndex: true });
    await ReceiptModel.init();
  });
  beforeEach(async () => { jest.clearAllMocks(); await ReceiptModel.deleteMany({}); });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('accepts the same full payload twice by ID without inserting or resetting export/quota history', async () => {
    const receipt = await create({ exportStatus: 'EXPORTED', exportAttemptCount: 3, sourceJobId: 'source-job', quotaPending: false });
    for (let i = 0; i < 2; i++) {
      const result = await patch(String(receipt._id), body());
      expect(result.statusCode).toBe(200);
      expect(String(result.body._id)).toBe(String(receipt._id));
      expect(result.body.exportStatus).toBe('EXPORTED');
      expect(result.body.exportAttemptCount).toBe(3);
      expect(result.locals.receiptPatchUpdate.changedFields).toEqual([]);
    }
    expect(await ReceiptModel.countDocuments({})).toBe(1);
    expect(consumeQuota).not.toHaveBeenCalled();
  });
  it('preserves a legacy receipt timestamp on a same-calendar-day edit instead of colliding with another record', async () => {
    const legacy = await create({ transactionDate: new Date('2026-12-01T12:21:00Z') });
    const midnight = await create();
    const result = await patch(String(legacy._id), body());
    expect(result.statusCode).toBe(200);
    expect((await ReceiptModel.findById(legacy._id))!.transactionDate.toISOString()).toBe('2026-12-01T12:21:00.000Z');
    expect((await ReceiptModel.findById(midnight._id))!.transactionDate.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(await ReceiptModel.countDocuments({})).toBe(2);
  });
  it('identifies a genuinely different conflicting receipt without overwriting either record', async () => {
    const target = await create({ receiptNumber: '0008' });
    const existing = await create();
    const result = await patch(String(target._id), body());
    expect(result.statusCode).toBe(409);
    expect(result.body).toEqual({ message: 'Receipt already exists', code: 'RECEIPT_IDENTITY_CONFLICT', conflictingReceiptId: String(existing._id) });
    expect((await ReceiptModel.findById(target._id))!.receiptNumber).toBe('0008');
    expect((await ReceiptModel.findById(existing._id))!.receiptNumber).toBe('0009');
    expect(result.locals.receiptPatchConflict.keyPattern).toEqual({ businessName: 1, receiptNumber: 1, transactionDate: 1, userId: 1 });
  });
  it('normalizes a genuinely edited calendar date independently of the submitted timezone offset', async () => {
    const receipt = await create();
    const result = await patch(String(receipt._id), { transactionDate: '2026-12-02T00:00:00.000+03:00' });
    expect(result.statusCode).toBe(200);
    expect((await ReceiptModel.findById(receipt._id))!.transactionDate.toISOString()).toBe('2026-12-02T00:00:00.000Z');
  });
  it('does not update another owner receipt or a receipt being exported', async () => {
    const foreign = await create({ userId: 'another-owner' });
    expect((await patch(String(foreign._id), body())).statusCode).toBe(404);
    const exporting = await create({ exportStatus: 'EXPORTING' });
    expect((await patch(String(exporting._id), body())).statusCode).toBe(409);
    expect((await ReceiptModel.findById(exporting._id))!.exportStatus).toBe('EXPORTING');
  });
  it('rejects invalid calendar dates without writing the record', async () => {
    const receipt = await create();
    const result = await patch(String(receipt._id), { transactionDate: '2026-02-30' });
    expect(result.statusCode).toBe(400);
    expect((await ReceiptModel.findById(receipt._id))!.transactionDate.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
  it('treats saving the unchanged edit form as review and returns selectable status in PATCH and the list', async () => {
    const receipt = await create({ quotaPending: false, processingStatus: 'REVIEW_REQUIRED',
      extractionWarnings: ['vat_evidence_incomplete', 'vat_rate_calculated'],
      processingError: { errorStage: 'VALIDATION', errorCode: 'EXTRACTION_WARNING', errorMessage: 'vat_evidence_incomplete; vat_rate_calculated' },
    });
    const result = await patch(String(receipt._id), body());
    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({ processingStatus: 'COMPLETED', needsReview: false, canExport: true,
      cannotExportReason: null, processingError: null, extractionWarnings: [], exportStatus: 'NOT_EXPORTED' });
    const saved = (await ReceiptModel.findById(receipt._id))!;
    expect(saved.processingStatus).toBe('COMPLETED');
    expect(saved.extractionWarnings).toEqual([]);
    expect(saved.toObject()).not.toHaveProperty('canExport'); // Derived eligibility, not client-managed storage.
    const res: any = { statusCode: 200, body: null, status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.body = value; return this; } };
    await listReceiptListItems({ query: {} } as Request, res as Response);
    expect(res.body).toEqual([expect.objectContaining({ id: String(receipt._id), processingStatus: 'COMPLETED', needsReview: false, canExport: true })]);
    expect(consumeQuota).not.toHaveBeenCalled();
  });
  it('preserves warnings when a draft edit explicitly declines review acknowledgement', async () => {
    const receipt = await create({ quotaPending: false, processingStatus: 'REVIEW_REQUIRED',
      extractionWarnings: ['vat_evidence_incomplete', 'vat_rate_calculated'] });
    const result = await patch(String(receipt._id), { ...body(), acknowledgeReview: false, processingStatus: 'COMPLETED', canExport: true });
    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({ processingStatus: 'REVIEW_REQUIRED', canExport: false,
      cannotExportReason: 'PROCESSING_NOT_COMPLETED' });
  });
  it('does not approve invalid amounts even when the user acknowledges the OCR warnings', async () => {
    const receipt = await create({ extractionWarnings: ['vat_evidence_incomplete'] });
    const result = await patch(String(receipt._id), { vatAmount: 20, acknowledgeReview: true });
    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({ processingStatus: 'REVIEW_REQUIRED', canExport: false,
      processingError: { errorCode: 'VAT_INCONSISTENT' } });
  });
  it.each([
    [{ quotaPending: true }, 'QUOTA_PENDING'],
    [{ exportStatus: 'EXPORTED' }, 'EXPORT_EXPORTED'],
  ])('keeps valid reviewed data ineligible when another export condition blocks it: %j', async (state, reason) => {
    const receipt = await create({ extractionWarnings: ['vat_evidence_incomplete'], ...state });
    const result = await patch(String(receipt._id), { acknowledgeReview: true });
    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({ processingStatus: 'COMPLETED', canExport: false, cannotExportReason: reason });
  });
});
