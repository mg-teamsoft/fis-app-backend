import { vatTotal } from "./vatBreakdown";
import { ReceiptData } from '../types/receiptTypes';

/**
 * Checks if the receipt has suspicious or inconsistent financial data:
 * - totalAmount is missing or zero
 * - kdvAmount is missing, zero, or greater than totalAmount
 */
export function checkAnomaly(receipt: ReceiptData): boolean {
  const { kdvAmount, totalAmount } = receipt;
  console.log('receipt data : ', kdvAmount, totalAmount)
  
  const isTotalMissing = totalAmount === null || totalAmount === 0;
  const isKDVInvalid = kdvAmount === null || kdvAmount === 0;
  const isKDVGreaterThanTotal =
    kdvAmount !== null && totalAmount !== null && kdvAmount > totalAmount;
  

  const details = receipt.vatBreakdown ?? [];
  const isBreakdownInconsistent = details.length > 0 && kdvAmount !== null &&
    Math.abs(Math.round(vatTotal(details) * 100) - Math.round(kdvAmount * 100)) > 1;
  return Boolean(receipt.extractionWarnings?.length) || isTotalMissing || isKDVInvalid || isKDVGreaterThanTotal || isBreakdownInconsistent;
}