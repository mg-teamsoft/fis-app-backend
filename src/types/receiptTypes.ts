export interface Product {
    name: string;
    quantity?: number;
    unitPrice?: number;
    lineTotal: number;
}

export interface KDVInfo {
    [rate: string]: number;
}

export interface VatDetail {
    vatRate: number;
    vatAmount: number;
}

export interface ReceiptData {
    extractionWarnings?: string[];
    vatBreakdown?: VatDetail[];
    businessName: string | null;
    businessTaxNo: string | null;
    transactionDate: string | null;
    receiptNumber: string | null;
    products: Product[];
    kdvAmount: number | null;
    totalAmount: number | null;
    transactionType: { type: string; kdvRate: number | null } | null;
    paymentType: string | null;
}

export interface ReceiptDataListItem {
    id: string | null;
    businessName: string | null;
    businessTaxNo: string | null;
    transactionDate: string | null;
    receiptNumber: string | null;
    totalAmount: number | null;
    vatRate: number | null;
    vatAmount: number | null;
    vatBreakdown: { vatRate: number | null; vatAmount: number | null }[];
}
