import { Request, Response } from 'express';
import { beforeEach, expect, it, jest } from '@jest/globals';
jest.mock('../models/ReceiptModel', () => ({ __esModule: true, default: { find: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn() } }));
jest.mock('../utils/jwtUtil', () => ({ JwtUtil: { extractUser: jest.fn() } }));
jest.mock('../services/s3Service', () => ({ createPresignedGetUrl: jest.fn() }));
jest.mock('../utils/consumeQuota', () => ({ consumeQuota: jest.fn() }));
jest.mock('../models/JobModel', () => ({ JobModel: {} }));
import ReceiptModel from '../models/ReceiptModel';
import { JwtUtil } from '../utils/jwtUtil';
import { listReceiptListItems, updateReceiptVat, createReceiptInternal } from './receiptController';

const select = jest.fn<() => Promise<any[]>>();
beforeEach(() => {
    jest.resetAllMocks();
    (JwtUtil.extractUser as jest.Mock<() => Promise<any>>).mockResolvedValue({ userId: 'owner' });
    (ReceiptModel.find as jest.Mock).mockReturnValue({ sort: jest.fn().mockReturnValue({ select }) });
    select.mockResolvedValue([]);
    const data = { businessName: 'Market', receiptNumber: 'R1', transactionDate: new Date('2026-11-01'), totalAmount: 221,
      vatAmount: 21, vatRate: 0, transactionType: 'purchase', paymentType: 'card', exportStatus: 'NOT_EXPORTED',
      vatBreakdown: [{ vatRate: 1, vatAmount: 1 }, { vatRate: 20, vatAmount: 20 }] };
    (ReceiptModel.findOne as jest.Mock).mockResolvedValue({ ...data, toObject: () => data, get: () => new Date('2026-11-02') } as never);
});

async function list(query: Record<string, any> = {}, accessScope?: any) {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await listReceiptListItems({ query, accessScope } as Request, res as unknown as Response);
    return res;
}

it.each([
    [{ year: '2026', month: '12' }, '2026-12-01', '2027-01-01'],
    [{ year: '2024', month: '02' }, '2024-02-01', '2024-03-01'],
    [{ year: '2026' }, '2026-01-01', '2027-01-01'],
])('filters the UTC date range for %j', async (query, start, end) => {
    await list(query);
    expect(ReceiptModel.find).toHaveBeenCalledWith({ userId: 'owner', transactionDate: {
        $gte: new Date(start), $lt: new Date(end),
    } });
});

it.each([{ month: '2' }, { year: 'bad' }, { year: ['2026'] }, { year: '2026', month: '0' },
    { year: '2026', month: '13' }, { year: '2026', month: '1.5' }, { year: '2026', month: ['1'] }])(
    'rejects invalid filters %j', async query => {
        expect((await list(query)).status).toHaveBeenCalledWith(400);
        expect(ReceiptModel.find).not.toHaveBeenCalled();
    });

it('preserves customer scope and existing filters without a new date filter', async () => {
    await list({ businessName: 'shop', transactionDate: '15.11.2026' }, { customerUserId: 'customer' });
    expect(ReceiptModel.find).toHaveBeenCalledWith({ userId: 'customer',
        businessName: { $regex: 'shop', $options: 'i' }, transactionDate: new Date('2026-11-15') });
});

it('returns VAT pairs, including zero values and missing VAT', async () => {
    select.mockResolvedValue([{ id: '1', vatRate: 0, vatAmount: 0 }, { id: '2' }]);
    const res = await list();
    expect(res.json).toHaveBeenCalledWith([
        expect.objectContaining({ vatRate: 0, vatAmount: 0, vatBreakdown: [{ vatRate: 0, vatAmount: 0 }] }),
        expect.objectContaining({ vatRate: null, vatAmount: null, vatBreakdown: [] }),
    ]);
    expect(select).toHaveBeenCalledWith(expect.stringContaining('vatRate vatAmount'));
});

it('requires authentication', async () => {
    (JwtUtil.extractUser as jest.Mock<() => Promise<any>>).mockResolvedValue({});
    expect((await list()).status).toHaveBeenCalledWith(401);
    expect(ReceiptModel.find).not.toHaveBeenCalled();
});

it('updates only the owner receipt and totals the dynamic details', async () => {
    const details = [{ vatRate: 10, vatAmount: 10 }, { vatRate: 20, vatAmount: 18.5 }];
    (ReceiptModel.findOneAndUpdate as jest.Mock).mockResolvedValue({ vatBreakdown: details, toObject: () => ({ vatBreakdown: details }) } as never);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await updateReceiptVat({ params: { id: '507f1f77bcf86cd799439011' }, body: { vatBreakdown: details } } as unknown as Request, res as unknown as Response);
    expect(ReceiptModel.findOneAndUpdate).toHaveBeenCalledWith(expect.objectContaining({ _id: '507f1f77bcf86cd799439011', userId: 'owner', exportStatus: { $ne: 'EXPORTING' } }),
        { $set: expect.objectContaining({ vatBreakdown: details, vatAmount: 28.5, processingStatus: 'COMPLETED' }) }, { new: true, runValidators: true });
});
it('rejects invalid details before updating', async () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await updateReceiptVat({ params: { id: '507f1f77bcf86cd799439011' }, body: { vatBreakdown: [{ vatRate: 10, vatAmount: -1 }] } } as unknown as Request, res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(ReceiptModel.findOneAndUpdate).not.toHaveBeenCalled();
});
it('allows clearing an invalid optional VKN without putting a valid receipt into review', async () => {
  (ReceiptModel.findOneAndUpdate as jest.Mock).mockResolvedValue({ toObject: () => ({}) } as never);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await updateReceiptVat({ params: { id: '507f1f77bcf86cd799439011' }, body: { businessTaxNo: '123' } } as unknown as Request, res as unknown as Response);
  expect(ReceiptModel.findOneAndUpdate).toHaveBeenCalledWith(expect.anything(), {
    $set: expect.objectContaining({ processingStatus: 'COMPLETED', processingError: null }),
  }, { new: true, runValidators: true });
});

it('preserves the already-mapped excel/write payload with a Date and VAT breakdown', async () => {
    const body = {
        businessName: 'Market', receiptNumber: '0083', totalAmount: 568.45,
        transactionDate: new Date('2026-11-25T00:00:00.000Z'),
        transactionType: 'ALIŞVERİŞ', paymentType: 'Kredi Kartı',
        vatAmount: 24.43, vatRate: 0,
        vatBreakdown: [{ vatRate: 1, vatAmount: 4.44 }, { vatRate: 20, vatAmount: 19.99 }],
    };
    (ReceiptModel.findOneAndUpdate as jest.Mock).mockResolvedValue({
        value: { ...body, _id: 'receipt' }, lastErrorObject: { updatedExisting: true },
    } as never);
    const result = await createReceiptInternal({ body: {} } as Request, { bodyOverride: body });
    expect(result.ok).toBe(true);
    expect(ReceiptModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ transactionDate: body.transactionDate }),
        { $setOnInsert: expect.objectContaining({ ...body, userId: 'owner', exportStatus: 'NOT_EXPORTED', processingStatus: 'COMPLETED' }) }, expect.anything()
    );
});

it('does not accept client-supplied lifecycle or ownership fields on creation', async () => {
    (ReceiptModel.findOneAndUpdate as jest.Mock).mockResolvedValue({ value: { _id: 'existing' }, lastErrorObject: { updatedExisting: true } } as never);
    await createReceiptInternal({ body: { userId: 'victim', businessName: 'Shop', receiptNumber: '1', transactionDate: '2026-11-01',
        totalAmount: 120, vatAmount: 20, vatRate: 20, transactionType: 'purchase', paymentType: 'card',
        exportStatus: 'EXPORTED', processingStatus: 'FAILED', exportAttemptCount: 100, exportError: { errorCode: 'injected' } } } as Request);
    const write = (ReceiptModel.findOneAndUpdate as jest.Mock).mock.calls[0][1] as any;
    expect(write.$setOnInsert).toMatchObject({ userId: 'owner', exportStatus: 'NOT_EXPORTED', processingStatus: 'COMPLETED', exportAttemptCount: 0 });
    expect(write.$setOnInsert.exportError).toBeUndefined();
    expect(write.$set).toBeUndefined();
});
it('returns not found on correction of another user receipt', async () => {
    (ReceiptModel.findOne as jest.Mock).mockResolvedValue(null as never);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await updateReceiptVat({ params: { id: '507f1f77bcf86cd799439011' }, body: { totalAmount: 120 } } as unknown as Request, res as unknown as Response);
    expect(ReceiptModel.findOne).toHaveBeenCalledWith({ _id: '507f1f77bcf86cd799439011', userId: 'owner' });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(ReceiptModel.findOneAndUpdate).not.toHaveBeenCalled();
});
it('does not allow edits during export', async () => {
    (ReceiptModel.findOne as jest.Mock).mockResolvedValue({ exportStatus: 'EXPORTING' } as never);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await updateReceiptVat({ params: { id: '507f1f77bcf86cd799439011' }, body: { totalAmount: 120 } } as unknown as Request, res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(ReceiptModel.findOneAndUpdate).not.toHaveBeenCalled();
});
it('keeps duplicate PATCH behavior and exposes only structured conflict details to scoped diagnostics', async () => {
  (ReceiptModel.findOneAndUpdate as jest.Mock).mockRejectedValue({ code: 11000,
    keyPattern: { businessName: 1, receiptNumber: 1 }, keyValue: { businessName: 'Market', receiptNumber: 'R1' },
    message: 'raw driver error is not logged',
  } as never);
  const res = { locals: {}, status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await updateReceiptVat({ params: { id: '507f1f77bcf86cd799439011' }, body: { receiptNumber: 'R1' } } as unknown as Request, res as unknown as Response);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.json).toHaveBeenCalledWith({ message: 'Receipt already exists', code: 'RECEIPT_UNIQUE_CONFLICT', conflictingReceiptId: null });
  expect(res.locals).toMatchObject({ receiptPatchConflict: { code: 11000,
    keyPattern: { businessName: 1, receiptNumber: 1 }, keyValue: { businessName: 'Market', receiptNumber: 'R1' }, conflictingReceiptId: null } });
});
it('accepts unchanged submitted fields and does not rewrite identity or use upsert', async () => {
  const data = { businessName: 'Market', receiptNumber: 'R1', transactionDate: new Date('2026-11-01'), totalAmount: 221,
    vatAmount: 21, vatRate: 0, transactionType: 'purchase', paymentType: 'card', exportStatus: 'EXPORTED',
    vatBreakdown: [{ vatRate: 1, vatAmount: 1 }, { vatRate: 20, vatAmount: 20 }] };
  (ReceiptModel.findOneAndUpdate as jest.Mock).mockResolvedValue({ ...data, toObject: () => data } as never);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await updateReceiptVat({ params: { id: '507f1f77bcf86cd799439011' }, body: { ...data,
    transactionDate: '2026-11-01T00:00:00.000' } } as unknown as Request, res as unknown as Response);
  const [filter, update, options] = (ReceiptModel.findOneAndUpdate as jest.Mock).mock.calls[0] as any[];
  expect(filter).toMatchObject({ _id: '507f1f77bcf86cd799439011', userId: 'owner' });
  expect(update.$set.businessName).toBeUndefined();
  expect(update.$set.receiptNumber).toBeUndefined();
  expect(update.$set.transactionDate).toBeUndefined();
  expect(update.$set.exportStatus).toBeUndefined();
  expect(options.upsert).toBeUndefined();
  expect(res.status).not.toHaveBeenCalled();
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ businessName: 'Market', exportStatus: 'EXPORTED' }));
});
it('rejects invalid receipt dates before issuing a database update', async () => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await updateReceiptVat({ params: { id: '507f1f77bcf86cd799439011' }, body: { transactionDate: '2026-02-30' } } as unknown as Request, res as unknown as Response);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(ReceiptModel.findOneAndUpdate).not.toHaveBeenCalled();
});

it('filters uncertain last attempts separately from unknown historical exports', async () => {
    await list({ exportStatus: 'OUTCOME_UNKNOWN' });
    expect(ReceiptModel.find).toHaveBeenLastCalledWith({ userId: 'owner', exportStatus: 'OUTCOME_UNKNOWN' });
    await list({ exportStatus: 'UNKNOWN' });
    expect(ReceiptModel.find).toHaveBeenLastCalledWith({ userId: 'owner', $or: [
        { exportStatus: 'UNKNOWN' }, { exportStatus: { $exists: false } },
    ] });
});
