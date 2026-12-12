import { isRetryable, retryDelay } from './jobRetry';
import { getVatRates, vatHeaders, workbookVatRates } from "../configs/vatConfig";
import { vatExcelColumns, vatTotal } from "../utils/vatBreakdown";
// src/services/excelWriter.ts
import fs from "fs";
import path from "path";
import ExcelJS from "exceljs";
import { ReceiptData } from "../types/receiptTypes";
import { buildUserExcelKey } from "../utils/excelKey";
import { createPresignedGetUrl, getObjectBufferAsU8, uploadBufferToS3 } from "./s3Service";
import { ExcelFileModel } from "../models/ExcelFileModel";
import { monthNameTr } from "../utils/dateUtil";

const OUTPUT_DIR = path.join(process.cwd(), "output");
const FILE_EXT = "Fis_Listesi.xlsx";

function sheetNameFor(d = new Date()): string {
    const yy = String(d.getFullYear()).slice(-2);
    return `${monthNameTr(d)} ${yy}`; // e.g. "Ağustos 25"
}

// ---- File name ----
function fileNameFor(fullName: string): string {
    return `${fullName}-${FILE_EXT}`;
}
function filePathFor(fullName: string, userId: string): string {
    const userDir = ensureOutputDir(userId);
    return path.join(userDir, fileNameFor(fullName));
}

const HEADERS = [
    "Şirket Adı",
    "Vergi No",
    "İşlem Tarihi",
    "Fiş No",
    "KDV Tutarı",
    "Toplam Tutar",
    "KDV Oranı (%)",
    "İşlem Tipi",
    "Ödeme Tipi",

] as const;

function monthYear(): string {
    const now = new Date();
    return `${String(now.getMonth() + 1).padStart(2, "0")}${now.getFullYear()}`; // MMYYYY
}

function monthlyFilePath(): string {
    return path.join(OUTPUT_DIR, `receipts_${monthYear()}.xlsx`);
}

function ensureOutputDir(userId?: string): string {
    if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    if (!userId) return OUTPUT_DIR;
    const userDir = path.join(OUTPUT_DIR, userId);
    if (!fs.existsSync(userDir)) fs.mkdirSync(userDir, { recursive: true });
    return userDir;
}

// add this helper
function toNumber2(val: string | number | null | undefined): number | '' {
    if (val === null || val === undefined || val === '') return '';
    let n: number;
    if (typeof val === 'string') {
        // handle TR format "1.234,56" → 1234.56
        const cleaned = val.replace(/\./g, '').replace(',', '.');
        n = Number(cleaned);
    } else {
        n = val;
    }
    if (!Number.isFinite(n)) return '';
    return Number(n.toFixed(2)); // ensure exactly 2 decimals
}

function toNumericOrNull(val: string | number | null | undefined): number | null {
    const parsed = toNumber2(val);
    return parsed === '' ? null : parsed;
}

function toRowArray(r: ReceiptData, rates: number[]): (string | number)[] {
    return [
        r.businessName ?? "",
        r.businessTaxNo ?? "",
        r.transactionDate ?? "",
        r.receiptNumber ?? "",
        toNumber2(r.kdvAmount),
        toNumber2(r.totalAmount),
        r.transactionType?.kdvRate ?? "",
        r.transactionType?.type ?? "",
        r.paymentType ?? "",
        ...vatExcelColumns(r, rates),
    ];
}

function autoFitColumns(ws: ExcelJS.Worksheet, min = 10, max = 60) {
    ws.columns?.forEach((col) => {
        if (!col) return;
        let maxLength = 0;
        col.eachCell?.({ includeEmpty: true }, (cell) => {
            const v = cell.value;
            const s =
                v == null ? "" :
                    typeof v === "object" && "richText" in (v as any)
                        ? (v as any).richText.map((t: any) => t.text).join("")
                        : String(v);
            maxLength = Math.max(maxLength, s.length);
        });
        col.width = Math.min(max, Math.max(min, maxLength + 2));
    });
}

function formatLastRow(ws: ExcelJS.Worksheet) {
    const last = ws.lastRow;
    if (!last) return;
    // Right align and format numeric columns
    const e = ws.getCell(`E${last.number}`); // KDV
    const f = ws.getCell(`F${last.number}`); // Total
    const g = ws.getCell(`G${last.number}`); // KDV Rate
    e.numFmt = "#.##0,00";
    f.numFmt = "#.##0,00";
    g.numFmt = "0";
    [e, f, g].forEach((c) => (c.alignment = { horizontal: "right" }));
}

export function enrichReceiptData(receipt: ReceiptData): void {
    const total = toNumericOrNull(receipt.totalAmount as any);
    if (total === null) {
        throw new Error("Excel'e dışa aktarma için toplam tutar gereklidir ve geçerli bir sayı olmalıdır.");
    }
    if (receipt.vatBreakdown?.length) {
        receipt.totalAmount = total;
        receipt.kdvAmount = toNumericOrNull(receipt.kdvAmount) ?? vatTotal(receipt.vatBreakdown);
        return;
    }
    const kdv = toNumericOrNull(receipt.kdvAmount as any);
    const kdvRate = receipt.transactionType?.kdvRate ?? null;

    let isKdvMissing = kdv === null || kdv <= 0;
    let isKdvRateMissing = kdvRate === null || kdvRate === undefined || kdvRate <= 0;   
    if (isKdvMissing && isKdvRateMissing) {
        throw new Error("Excel'e dışa aktarma için KDV oranı ve KDV tutarınından en az birinin O'dan büyük olması gerekir .");
    }

    receipt.totalAmount = total;
    receipt.kdvAmount = kdv;
    
    // Rule 1: If kdvAmount is missing but kdvRate exists
    if (isKdvMissing && !isKdvRateMissing && kdvRate !== null) {
        if (total !== null && total !== undefined) {
            receipt.kdvAmount = Number(
                (total - (total / (1 + kdvRate / 100))).toFixed(2)
            );
        }
    }

    // Rule 2: If kdvRate is missing but kdvAmount exists
    if (isKdvRateMissing && !isKdvMissing && kdv !== null) {
        if (total !== null && total !== undefined && total !== 0) {
            const calcRate = (kdv * 100) / total;
            const nearest = getVatRates().reduce((prev, curr) =>
                Math.abs(curr - calcRate) < Math.abs(prev - calcRate) ? curr : prev
            );

            if (!receipt.transactionType) {
                receipt.transactionType = { kdvRate: nearest } as any;
            } else {
                receipt.transactionType.kdvRate = nearest;
            }
        }
    }

    // Update totalAmount as number with 2 decimals if string
    if (total !== null) {
        receipt.totalAmount = Number(total.toFixed(2));
    }
    if (kdv !== null) {
        receipt.kdvAmount = Number(kdv.toFixed(2));
    }
}

function setHeadersIfNew(ws: ExcelJS.Worksheet, receiptRates: number[] = []): number[] {
    const headerRowIndex = 3;
    const existingSecondHeader = ws.getCell(headerRowIndex, 2).value;
    if (ws.rowCount >= headerRowIndex && existingSecondHeader !== HEADERS[1]) {
        ws.spliceColumns(2, 0, []);
    }

    const rates = [...new Set([...workbookVatRates((ws.getRow(headerRowIndex).values as unknown[]).slice(10)), ...receiptRates])];
    ws.getRow(headerRowIndex).values = [...HEADERS, ...vatHeaders(rates)];
    ws.getRow(headerRowIndex).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: headerRowIndex }]; // freeze above data
    ensureColumnStyles(ws);
    return rates;
}

function setTitleAndPeriodIfNew(ws: ExcelJS.Worksheet, fullname: string, d = new Date()) {
    if (ws.getCell("A1").value || ws.getCell("A2").value) return;
    const { title, period } = headerTexts(fullname, d);
    ws.getCell("A1").value = title;
    ws.getCell("A2").value = period;
}

// ---- Header/title helpers ----
function headerTexts(fullname: string, d = new Date()) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const lastD = String(new Date(yyyy, d.getMonth() + 1, 0).getDate()).padStart(2, "0");
    const title = `${fullname} - ${yyyy}/${mm} DÖNEM FİŞ LİSTESİ`;
    const period = `01/${mm}/${yyyy}--${lastD}/${mm}/${yyyy}`;
    return { title, period };
}

function ensureColumnStyles(ws: ExcelJS.Worksheet) {
    // set widths & numeric formats (US-style codes; Excel shows locale)
    ws.getColumn(1).width = 30;
    ws.getColumn(2).width = 16;
    ws.getColumn(3).width = 20;
    ws.getColumn(4).width = 18;
    ws.getColumn(5).width = 15; ws.getColumn(5).numFmt = "#,##0.00"; // KDV
    ws.getColumn(6).width = 15; ws.getColumn(6).numFmt = "#,##0.00"; // Total
    ws.getColumn(7).width = 12; ws.getColumn(7).numFmt = "0";       // KDV rate
    ws.getColumn(8).width = 18;
    ws.getColumn(9).width = 14;
    Array.from({ length: Math.max(0, ws.columnCount - 9) }, (_, i) => i + 10).forEach(index => {
        ws.getColumn(index).width = 15;
        ws.getColumn(index).numFmt = "#,##0.00";
    });
}

export async function writeReceiptToS3WithMonthlySheets(
    userId: string,
    fullname: string,
    receipt: ReceiptData,
    presignTtlSec?: number,    // 900 by default
    useSSE?: boolean,
): Promise<{
    status: "success" | "error";
    message: string;
    filePath?: string;
    sheet?: string;
    row?: number;
    uncertain?: boolean;
    retryable?: boolean;
    retryAfterMs?: number;
}> {
    let uploadStarted = false;
    try {
        const at = new Date();
        const filePath = filePathFor(fullname, userId);
        const key = buildUserExcelKey(userId, fullname);

        const wb = new ExcelJS.Workbook();

        // Try to load existing workbook from S3
        let loadedExisting = false;
        try {
            const body: Uint8Array = await getObjectBufferAsU8(key);

            await wb.xlsx.load(toArrayBufferStrict(body));  // <- normalized ArrayBuffer
            loadedExisting = true;
        } catch (err: any) {
            if (err?.name !== 'NoSuchKey' && err?.Code !== 'NoSuchKey') throw err;
        }

        const sheetName = sheetNameFor(at);
        let ws = wb.getWorksheet(sheetName);
        if (!ws) {
            ws = wb.addWorksheet(sheetName);
            //setTitleAndPeriodIfNew(ws, fullname, at); // A1/A2
            setHeadersIfNew(ws);                      // row 3
        } else {
            // Make sure styles are present even on reopen
            setHeadersIfNew(ws);
            ensureColumnStyles(ws);
        }

        // Always append as ARRAY in the same column order
        enrichReceiptData(receipt);
        const rates = setHeadersIfNew(ws, (receipt.vatBreakdown ?? []).map(detail => detail.vatRate));
        const newRow = ws.addRow(toRowArray(receipt, rates));

        // Style/fit
        //formatLastRow(ws);
        //autoFitColumns(ws);

        await wb.xlsx.writeFile(filePath);
        // Save to buffer and upload back to S3
        const buffer = await wb.xlsx.writeBuffer();
        uploadStarted = true;
        await uploadBufferToS3({
            key,
            buffer: Buffer.from(buffer),
            contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            metadata: { userId: userId, fullName: fullname },
            sse: useSSE ? "AES256" : undefined,
        });

        // Upsert single record per user
        await ExcelFileModel.updateOne(
            { userId: userId },
            {
                $setOnInsert: {
                    userId: userId,
                    fullName: fullname,
                    s3Key: key,
                    fileName: `${fullname}-${FILE_EXT}`,
                    createdAt: new Date(),
                },
                $set: {
                    updatedAt: new Date(),
                },
                $addToSet: { sheets: sheetName },
            },
            { upsert: true }
        );

        const url = await createPresignedGetUrl(key, presignTtlSec ?? 900);

        return {
            status: "success", 
            message: "Satır eklendi.", 
            filePath: url, 
            sheet: sheetName,      // <-- include
            row: newRow.number,
        };
    } catch (err: any) {
        // If the file is open in Excel (Windows), writeFile will fail
        const hint = err?.code === "EBUSY" || err?.code === "EPERM"
            ? " (Close the Excel file if it's open and try again.)"
            : "";
        return { status: "error", uncertain: uploadStarted, retryable: !uploadStarted && isRetryable(err), retryAfterMs: retryDelay(1, err), message: (err?.message || "Failed to write Excel") + hint };
    }
}

function toArrayBufferStrict(u8: Uint8Array): ArrayBuffer {
    const { buffer, byteOffset, byteLength } = u8;

    // Fast path: real ArrayBuffer → slice the exact range
    if (buffer instanceof ArrayBuffer) {
        return buffer.slice(byteOffset, byteOffset + byteLength);
    }

    // Fallback: SharedArrayBuffer (or anything ArrayBufferLike)
    // Copy into a fresh ArrayBuffer
    const ab = new ArrayBuffer(byteLength);
    new Uint8Array(ab).set(new Uint8Array(buffer as ArrayBufferLike, byteOffset, byteLength));
    return ab;
}
