import { Router, Request, Response } from "express";
import { ReceiptData } from "../types/receiptTypes";
import { exportReceiptBatch } from '../services/receiptExportService';
import { createReceiptInternal } from '../controllers/receiptController';
import { mapReceiptDataToReceiptModel } from '../utils/receiptMapper';
import { validateByUserId } from "../utils/rulesValidator";
import { auditInterceptor } from "../middleware/auditInterceptor";
import { JwtUtil } from "../utils/jwtUtil";

const router = Router();

/**
 * POST /template/write
 * Body: ReceiptData (owner is taken from authentication)
 */
router.post("/write", auditInterceptor("TEMPLATE_WRITE"), async (req: Request, res: Response) => {
  try {
    const { userId, fullname } = await JwtUtil.extractUser(req);
    const receipt = req.body as ReceiptData | undefined;

    if (!userId) {
      res.locals.auditMessage = "Missing userId";
      return res.status(401).json({ status: "error", message: "Unauthorized" });
    }
    if (!receipt) {
      res.locals.auditMessage = "Missing receipt";
      return res.status(400).json({ status: "error", message: "Missing receipt" });
    }

    // 1) Validate against user rules
    const check = await validateByUserId(userId, receipt);
    if (!check.ok) {
      res.locals.auditMessage = check.reason;
      res.locals.auditPayload = { userId, ruleViolation: check.reason, preview: {
        businessName: receipt.businessName,
        transactionDate: receipt.transactionDate,
        totalAmount: receipt.totalAmount,
        transactionType: receipt.transactionType?.type ?? null,
      }};
      return res.status(200).json({
        status: "error",
        message: check.reason
      });
    }

    const saved = await createReceiptInternal(req, { bodyOverride: mapReceiptDataToReceiptModel(receipt, userId, '') });
    if (!saved.ok) return res.status(saved.status).json(saved.body);
    const batch = await exportReceiptBatch(userId, fullname, [String(saved.receipt._id)]);
    const item = batch.results[0];
    if (item?.status === 'success') return res.json(item);
    return res.status(batch.status === 'busy' || item?.status === 'skipped' ? 409 : 500).json(batch);
  } catch (err: any) {
    res.locals.auditMessage = err?.message || "Write failed";
    return res.status(500).json({ status: "error", message: res.locals.auditMessage });
  }
});

export default router;