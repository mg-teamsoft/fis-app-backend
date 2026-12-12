import ReceiptModel from '../models/ReceiptModel';

// Shared by manual receipt creation and QUICK: insert-only physical identity.
export const receiptIdentity = (body: any) => ({ businessName: body.businessName,
  receiptNumber: body.receiptNumber, transactionDate: body.transactionDate, userId: body.userId });
export function insertReceipt(body: any) {
  return ReceiptModel.findOneAndUpdate(receiptIdentity(body), { $setOnInsert: body }, {
    upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true, includeResultMetadata: true,
  });
}
