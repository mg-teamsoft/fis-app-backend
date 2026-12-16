import express from 'express';
import {
  createReceipt,
  bulkExportReceipts,
  updateReceiptVat,
  getReceiptVatRates,
  listReceipts,
  getReceiptDetail,
  exportReceiptsToExcel,
  listReceiptListItems,
} from '../controllers/receiptController';
import { auditInterceptor } from '../middleware/auditInterceptor';
import { checkImageQuota } from '../middleware/checkQuota';
import { receiptPatchDebugLog } from '../middleware/receiptPatchDebugLog';

const router = express.Router();

router.post('/', auditInterceptor('RECEIPT_CREATE'), checkImageQuota, createReceipt);
router.get('/', auditInterceptor('RECEIPT_LIST'), listReceipts);
router.get('/listReceiptListItems', auditInterceptor('RECEIPT_LIST_ITEM'), listReceiptListItems);
router.post('/export', auditInterceptor('RECEIPT_EXPORT'), bulkExportReceipts);
router.get('/export', auditInterceptor('RECEIPT_EXPORT'), exportReceiptsToExcel);
router.patch('/:id', auditInterceptor('RECEIPT_UPDATE'), receiptPatchDebugLog, updateReceiptVat);
router.get('/vat-rates', getReceiptVatRates);
router.get('/:id', auditInterceptor('RECEIPT_DETAIL'), getReceiptDetail);

export default router;
