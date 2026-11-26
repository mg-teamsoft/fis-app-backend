import { getVatRates, vatHeaders } from "../configs/vatConfig";
import { getVatBreakdown, validateVatBreakdown, vatExcelColumns, vatTotal } from "../utils/vatBreakdown";
// controllers/receiptController.ts
import { Request, Response } from 'express';
import ReceiptModel from '../models/ReceiptModel';
import { JwtUtil } from '../utils/jwtUtil';
import * as XLSX from 'xlsx';
import { monthNameTr } from '../utils/dateUtil';
import { ReceiptDataListItem } from '../types/receiptTypes';
import { createPresignedGetUrl } from '../services/s3Service';
import { consumeQuota } from '../utils/consumeQuota';
import { mapKdvAmountToVatAmount, mapReceiptDataToReceiptModel } from '../utils/receiptMapper';
import { JobModel } from '../models/JobModel';

type CreateReceiptOptions = {
    bodyOverride?: Record<string, any>;
};

type CreateReceiptResult = {
    ok: boolean;
    status: number;
    body?: any;
    receipt?: any;
};

export async function createReceiptInternal(req: Request, options?: CreateReceiptOptions): Promise<CreateReceiptResult> {
    try {
        const { userId: userId, fullname: fullname } = await JwtUtil.extractUser(req);
        if (!userId) {
            return { ok: false, status: 401, body: { message: 'Unauthorized' } };
        }

        const incomingBody = options?.bodyOverride ?? req.body;
        const mappedVatAmount = mapKdvAmountToVatAmount(incomingBody);
        // /excel/write already maps OCR data to the persistence shape.
        // A VAT breakdown alone must not cause that model to be mapped again.
        const mappedReceipt = incomingBody?.vatAmount !== undefined || mappedVatAmount === undefined
            ? incomingBody
            : mapReceiptDataToReceiptModel(
                incomingBody,
                userId,
                incomingBody?.imageUrl ?? '',
                incomingBody?.sourceKey
            );
        const receiptBody = {
            ...mappedReceipt,
            userId,
        };

        // The client may send a receipt-model payload with vatAmount=0 even though
        // the OCR job has a valid kdvAmount. Use the job tied to the image as the
        // authoritative fallback instead of losing VAT during client conversion.
        if (receiptBody.sourceKey && (!Number.isFinite(Number(receiptBody.vatAmount)) || Number(receiptBody.vatAmount) <= 0)) {
            const sourceJob = await JobModel.findOne(
                { userId, sourceKey: receiptBody.sourceKey, status: 'done' },
                { receipt: 1 }
            ).lean();
            const jobVatAmount = sourceJob?.receipt
                ? mapKdvAmountToVatAmount(sourceJob.receipt)
                : undefined;

            if (jobVatAmount !== undefined && jobVatAmount > 0) {
                receiptBody.vatAmount = jobVatAmount;
                if (receiptBody.vatBreakdown === undefined && sourceJob?.receipt) {
                    receiptBody.vatBreakdown = getVatBreakdown(sourceJob.receipt);
                }
            }
        }

        if (receiptBody.vatBreakdown !== undefined) {
            try {
                receiptBody.vatBreakdown = validateVatBreakdown(receiptBody.vatBreakdown);
            } catch (error: any) {
                return { ok: false, status: 400, body: { message: error.message } };
            }
            if (receiptBody.vatBreakdown.length) {
                receiptBody.vatAmount ??= vatTotal(receiptBody.vatBreakdown);
                receiptBody.vatRate = receiptBody.vatBreakdown.length === 1 ? receiptBody.vatBreakdown[0].vatRate : 0;
            }
        }

        if (receiptBody.transactionDate) {
            const incomingDate = receiptBody.transactionDate;
            const asString = typeof incomingDate === 'string' ? incomingDate.trim() : null;

            if (asString && /^\d{2}\.\d{2}\.\d{4}$/.test(asString)) {
                const [day, month, year] = asString.split('.');
                receiptBody.transactionDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
            } else {
                const normalizedDate = new Date(incomingDate);
                if (!isNaN(normalizedDate.getTime())) {
                    normalizedDate.setUTCHours(0, 0, 0, 0);
                    receiptBody.transactionDate = normalizedDate;
                }
            }
        }

        const receiptIdentity = {
            businessName: receiptBody.businessName,
            receiptNumber: receiptBody.receiptNumber,
            transactionDate: receiptBody.transactionDate,
            userId,
        };

        const upsertResult = await ReceiptModel.findOneAndUpdate(
            receiptIdentity,
            { $set: receiptBody },
            {
                upsert: true,
                new: true,
                runValidators: true,
                setDefaultsOnInsert: true,
                includeResultMetadata: true,
            }
        );

        const receipt = upsertResult.value;
        const wasExistingReceipt = Boolean(upsertResult.lastErrorObject?.updatedExisting);

        if (!receipt) {
            return { ok: false, status: 500, body: { message: 'Failed to create or update receipt.' } };
        }

        if (!wasExistingReceipt) {
            try {
                await consumeQuota(userId);
            } catch (quotaError: any) {
                // Keep business rule consistent: receipt creation must cost quota.
                await ReceiptModel.deleteOne({ _id: receipt._id, userId }).catch(() => { });
                const quotaResponse = {
                    message: 'Paket hakkınız kalmadı. Yeni bir plan satın alın.',
                    error: quotaError?.message,
                };
                return { ok: false, status: 403, body: quotaResponse };
            }
        }

        return { ok: true, status: wasExistingReceipt ? 200 : 201, receipt };
    } catch (error: any) {
        if (error.code === 11000) {
            const duplicateResponse = {
                message: 'Receipt already exists with this businessName, receiptNumber and transactionDate.',
            };
            return { ok: false, status: 409, body: duplicateResponse };
        }
        const errorResponse = { message: 'Internal server error. ', error: error.message };
        return { ok: false, status: 500, body: errorResponse };
    }
}

export async function createReceipt(req: Request, res: Response) {
    const result = await createReceiptInternal(req);
    if (!result.ok) {
        return res.status(result.status).json(result.body);
    }
    return res.status(result.status).json(result.receipt);
}

export async function listReceipts(req: Request, res: Response) {
    try {
        const { userId: userId, fullname: fullname } = await JwtUtil.extractUser(req);
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const { businessName, receiptNumber, transactionDate } = req.query;

        const query: any = {};
        if (userId) query.userId = userId;
        if (businessName) query.businessName = { $regex: businessName as string, $options: 'i' };
        if (receiptNumber) query.receiptNumber = { $regex: receiptNumber as string, $options: 'i' };

        if (transactionDate) {
            // transactionDate can be string | ParsedQs | string[]; normalize to a single string
            const td = Array.isArray(transactionDate) ? transactionDate[0] : transactionDate;
            if (typeof td === 'string') {
                const dateParts = td.split('.');
                if (dateParts.length === 2) {
                    // Format: mm.yyyy → filter by month
                    const [month, year] = dateParts;
                    const startDate = new Date(`${year}-${month}-01`);
                    const endDate = new Date(startDate);
                    endDate.setMonth(endDate.getMonth() + 1);

                    query.transactionDate = {
                        $gte: startDate,
                        $lt: endDate,
                    };
                } else if (dateParts.length === 3) {
                    // Format: dd.mm.yyyy → filter by exact date
                    const [day, month, year] = dateParts;
                    const exactDate = new Date(`${year}-${month}-${day}`);
                    query.transactionDate = exactDate;
                }
            }
        }

        const receipts = await ReceiptModel
            .find(query)
            .sort({ transactionDate: -1 })
            .select('receiptNumber totalAmount imageUrl transactionDate');

        return res.json(receipts);
    } catch (error: any) {
        return res.status(500).json({ message: 'Internal server error.', error: error.message });
    }
}

export async function listReceiptListItems(req: Request, res: Response) {
    try {
        const { userId: userId, fullname: fullname } = await JwtUtil.extractUser(req);
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        
        const queryUserId = req.accessScope?.customerUserId ?? userId;
        const { businessName, receiptNumber, transactionDate } = req.query;
        const { month, year } = req.query;

        if (year !== undefined && (typeof year !== 'string' || !/^\d{4}$/.test(year) || Number(year) < 1000)) {
            return res.status(400).json({ message: 'year must be a four-digit year between 1000 and 9999.' });
        }
        if (month !== undefined && (typeof month !== 'string' || !/^\d{1,2}$/.test(month) || Number(month) < 1 || Number(month) > 12)) {
            return res.status(400).json({ message: 'month must be an integer between 1 and 12.' });
        }
        if (month !== undefined && year === undefined) {
            return res.status(400).json({ message: 'year is required when month is provided.' });
        }

        const query: any = {};
        if (queryUserId) query.userId = queryUserId;
        if (businessName) query.businessName = { $regex: businessName as string, $options: 'i' };
        if (receiptNumber) query.receiptNumber = { $regex: receiptNumber as string, $options: 'i' };

        if (transactionDate) {
            const td = Array.isArray(transactionDate) ? transactionDate[0] : transactionDate;
            if (typeof td === 'string') {
                const dateParts = td.split('.');
                if (dateParts.length === 2) {
                    const [month, year] = dateParts;
                    const startDate = new Date(`${year}-${month}-01`);
                    const endDate = new Date(startDate);
                    endDate.setMonth(endDate.getMonth() + 1);

                    query.transactionDate = {
                        $gte: startDate,
                        $lt: endDate,
                    };
                } else if (dateParts.length === 3) {
                    const [day, month, year] = dateParts;
                    const exactDate = new Date(`${year}-${month}-${day}`);
                    query.transactionDate = exactDate;
                }
            }
        }

        if (year !== undefined) {
            const startMonth = month === undefined ? 0 : Number(month) - 1;
            query.transactionDate = {
                $gte: new Date(Date.UTC(Number(year), startMonth, 1)),
                $lt: new Date(Date.UTC(Number(year), month === undefined ? 12 : startMonth + 1, 1)),
            };
        }

        const receipts = await ReceiptModel
            .find(query)
            .sort({ transactionDate: -1 })
            .select('businessName businessTaxNo receiptNumber totalAmount transactionDate vatRate vatAmount vatBreakdown');

        const response: ReceiptDataListItem[] = receipts.map((receipt) => ({
            id: receipt.id.toString(),
            businessName: receipt.businessName,
            businessTaxNo: receipt.businessTaxNo ?? null,
            transactionDate: receipt.transactionDate ? receipt.transactionDate.toISOString() : null,
            receiptNumber: receipt.receiptNumber,
            totalAmount: typeof receipt.totalAmount === 'number' ? receipt.totalAmount : null,
            vatRate: typeof receipt.vatRate === 'number' ? receipt.vatRate : null,
            vatAmount: typeof receipt.vatAmount === 'number' ? receipt.vatAmount : null,
            vatBreakdown: receipt.vatBreakdown?.length ? getVatBreakdown(receipt) :
                (typeof receipt.vatRate === 'number' || typeof receipt.vatAmount === 'number'
                    ? [{ vatRate: receipt.vatRate ?? null, vatAmount: receipt.vatAmount ?? null }] : []),
        }));

        return res.json(response);
    } catch (error: any) {
        return res.status(500).json({ message: 'Internal server error.', error: error.message });
    }
}

export async function getReceiptDetail(req: Request, res: Response) {
    try {
        const { userId: userId, fullname: fullname } = await JwtUtil.extractUser(req);
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const queryUserId = req.accessScope?.customerUserId ?? userId;
        const receiptId = req.params.id ?? req.params.receiptId;
        if (!receiptId) return res.status(400).json({ message: 'Receipt id is required' });

        const receipt = await ReceiptModel.findOne({ _id: receiptId, userId: queryUserId });
        if (!receipt) return res.status(404).json({ message: 'Not found', id: receiptId });

        // Generate signed URL for the image
        let signedImageUrl = '';
        if (receipt.sourceKey) {
            await createPresignedGetUrl(receipt.sourceKey).then((url) => {
                signedImageUrl = url;
            
            }).catch((error) => {
                console.error('Error generating presigned URL:', error);
            });
        }
        receipt.imageUrl = signedImageUrl;
        receipt.vatBreakdown = getVatBreakdown(receipt);

        return res.json(receipt);
    } catch (error: any) {
        return res.status(500).json({ message: 'Internal server error.', error: error.message });
    }
}

export async function exportReceiptsToExcel(req: Request, res: Response) {
    const { userId: userId, fullname: fullname } = await JwtUtil.extractUser(req);
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });
    const { year, month } = req.query;

    if (!year || !month) {
        return res.status(400).json({ message: 'Missing "year" or "month" in query params' });
    }

    // Build date range for the query
    const startDate = new Date(Number(year), Number(month) - 1, 1); // First day of month
    const endDate = new Date(Number(year), Number(month), 1);       // First day of next month

    try {
        const receipts = await ReceiptModel.find({
            userId,
            transactionDate: {
                $gte: startDate,
                $lt: endDate,
            },
        }).sort({ transactionDate: -1 });

        const rates = getVatRates();
        const headers = vatHeaders(rates);
        const sheetData = receipts.map((r) => ({
            'Şirket Adı': r.businessName,
            'Vergi No': r.businessTaxNo ?? '',
            'İşlem Tarihi': r.transactionDate.toISOString().split('T')[0],
            'Fiş No': r.receiptNumber,
            'KDV Tutarı': r.vatAmount,
            'Toplam Tutar': r.totalAmount,
            'KDV Oranı (%)': r.vatRate,
            'İşlem Tipi': r.transactionType,
            'Ödeme Tipi': r.paymentType,
            ...Object.fromEntries(vatExcelColumns(r, rates).map((amount, i) => [headers[i], amount])),
        }));

        const workbook = XLSX.utils.book_new();
        const worksheet = XLSX.utils.json_to_sheet(sheetData);
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Fişler');

        const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' });
        const monthName = monthNameTr(startDate);
        const originalFileName = `${fullname}-Fişler-${monthName} ${year}.xlsx`;
        const fallbackFileName = originalFileName
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '') // strip accents for ASCII header
            .replace(/[^\w.-]/g, '_');

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="${fallbackFileName}"; filename*=UTF-8''${encodeURIComponent(originalFileName)}`
        );
        res.send(buffer);
    } catch (error: any) {
        console.error('Error exporting receipts:', error);
        res.status(500).json({ message: 'Export failed', error: error.message });
    }
}

/** Edit VAT details without charging receipt creation quota. */
export async function updateReceiptVat(req: Request, res: Response) {
    try {
        const { userId } = await JwtUtil.extractUser(req);
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        let details;
        try {
            details = validateVatBreakdown(req.body.vatBreakdown);
            if (req.body.vatAmount !== undefined &&
                (typeof req.body.vatAmount !== 'number' || !Number.isFinite(req.body.vatAmount) || req.body.vatAmount < 0)) {
                throw new Error('vatAmount must be a non-negative number');
            }
        } catch (error: any) {
            return res.status(400).json({ message: error.message });
        }
        const changes: Record<string, any> = { vatBreakdown: details };
        if (req.body.vatAmount !== undefined) changes.vatAmount = req.body.vatAmount;
        else if (details.length) changes.vatAmount = vatTotal(details);
        if (details.length) changes.vatRate = details.length === 1 ? details[0].vatRate : 0;
        const receipt = await ReceiptModel.findOneAndUpdate(
            { _id: req.params.id, userId }, { $set: changes }, { new: true, runValidators: true }
        );
        if (!receipt) return res.status(404).json({ message: 'Not found' });
        return res.json(receipt);
    } catch (error: any) {
        return res.status(500).json({ message: 'Internal server error.', error: error.message });
    }
}

export async function getReceiptVatRates(req: Request, res: Response) {
    const { userId } = await JwtUtil.extractUser(req);
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });
    return res.json({ vatRates: getVatRates() });
}
