import { Request, Response } from 'express';
import { beforeEach, expect, it, jest } from '@jest/globals';
jest.mock('../models/ReceiptModel', () => ({ __esModule: true, default: { find: jest.fn(), findOneAndUpdate: jest.fn() } }));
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
    const details = [{ vatRate: 1, vatAmount: 1 }, { vatRate: 20, vatAmount: 20 }];
    (ReceiptModel.findOneAndUpdate as jest.Mock).mockResolvedValue({ vatBreakdown: details } as never);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await updateReceiptVat({ params: { id: 'receipt' }, body: { vatBreakdown: details } } as unknown as Request, res as unknown as Response);
    expect(ReceiptModel.findOneAndUpdate).toHaveBeenCalledWith({ _id: 'receipt', userId: 'owner' },
        { $set: { vatBreakdown: details, vatAmount: 21, vatRate: 0 } }, { new: true, runValidators: true });
});
it('rejects invalid details before updating', async () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await updateReceiptVat({ params: { id: 'receipt' }, body: { vatBreakdown: [{ vatRate: 10, vatAmount: -1 }] } } as unknown as Request, res as unknown as Response);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(ReceiptModel.findOneAndUpdate).not.toHaveBeenCalled();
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
        { $set: { ...body, userId: 'owner' } }, expect.anything()
    );
});
