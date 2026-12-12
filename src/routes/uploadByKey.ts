import { Router } from "express";
import { startJobFromKey, findExistingJob, JobParams } from "../services/jobProcessor";
import { JwtUtil } from "../utils/jwtUtil";
import { requireVerifiedEmail } from "../middleware/requireVerifiedEmail";
import { checkImageQuota } from "../middleware/checkQuota";

import { awsConfig } from '../configs/aws';
import { jobStatus } from '../services/receiptStatus';
const router = Router();

/**
 * @swagger
 * /upload/by-key:
 *   post:
 *     summary: Start async OCR job from an object already in S3
 *     description: Requires a verified email. Use /file/init to get a presigned URL first, then call this to start processing.
 *     tags: [Upload]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [key]
 *             properties:
 *               key:
 *                 type: string
 *                 description: S3 object key (e.g., receipts/{userId}/2024/05/uuid.jpg)
 *               scanMode:
 *                 type: string
 *                 enum: [STANDARD, QUICK]
 *                 default: STANDARD
 *               clientScanId:
 *                 type: string
 *                 description: Stable per-photo ID; required for QUICK, unique per user
 *               autoExport:
 *                 type: boolean
 *                 description: Defaults to true for QUICK; disabled for STANDARD
 *               mime:
 *                 type: string
 *                 description: Optional content-type override
 *     responses:
 *       200:
 *         description: Job created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: success
 *                 jobId:
 *                   type: string
 *                 message:
 *                   type: string
 *       400:
 *         description: Missing key
 *       500:
 *         description: Server error starting job
 */
router.post("/by-key", requireVerifiedEmail, async (req, res, next) => {
  try {
    const { userId, fullname } = await JwtUtil.extractUser(req);
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });
    const { key, mime = 'image/jpeg', scanMode = 'STANDARD', clientScanId, autoExport } = req.body ?? {};
    if (typeof key !== 'string' || !key.startsWith(`${awsConfig.uploadPrefix}${userId}/`) || key.includes('..'))
      return res.status(400).json({ message: 'Invalid image key for this user' });
    if (!['STANDARD', 'QUICK'].includes(scanMode) || (typeof mime !== 'string' || (scanMode === 'QUICK' && !['image/jpeg', 'image/png'].includes(mime))) ||
        (autoExport !== undefined && typeof autoExport !== 'boolean') ||
        (clientScanId !== undefined && (typeof clientScanId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientScanId))) ||
        (scanMode === 'QUICK' && !clientScanId))
      return res.status(400).json({ message: 'Invalid scan options; QUICK requires clientScanId' });
    const params: JobParams = { userId, fullname, sourceKey: key, mime, scanMode, clientScanId, autoExport };
    const existing = await findExistingJob(params);
    if (existing) return res.json({ status: 'success', jobId: existing.jobId, duplicate: true, job: {
      ...jobStatus(existing), jobId: existing.jobId, status: existing.status,
    } });
    res.locals.jobParams = params;
    next();
  } catch (e: any) { res.status(e.status ?? 500).json({ status: 'error', message: e.message }); }
}, checkImageQuota, async (req, res) => {
  try {
    const result = await startJobFromKey(res.locals.jobParams);
    res.json({ status: 'success', jobId: result.jobId, duplicate: result.duplicate,
      job: { ...jobStatus(result.job), jobId: result.jobId, status: result.job.status }, message: 'processing queued' });
  } catch (e: any) { res.status(e.status ?? 500).json({ status: 'error', code: e.code, message: e.message || 'by-key failed' }); }
});

export default router;
