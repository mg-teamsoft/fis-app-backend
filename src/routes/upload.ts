import { Router, ErrorRequestHandler } from 'express';
import multer from 'multer';
import fs from 'fs';
import config from '../configs/config';
import { extractReceiptFromImage } from '../services/receiptVisionService';
import { receiptResponse } from '../utils/receiptResponse';
import { auditInterceptor } from '../middleware/auditInterceptor';

const upload = multer({ dest: config.uploadDir, limits: { fileSize: 10 * 1024 * 1024, files: 10 } });
const router = Router();

/**
 * @swagger
 * /image/upload:
 *   post:
 *     summary: Upload multiple receipt images and get parsed data immediately
 *     description: Direct upload endpoint that runs OCR + parsing synchronously (use /upload/by-key for async jobs).
 *     tags: [Upload]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               receipts:
 *                 type: array
 *                 items:
 *                   type: string
 *                   format: binary
 *                 description: One or more receipt image files
 *     responses:
 *       200:
 *         description: Parsed receipt response for the uploaded images
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 response:
 *                   $ref: '#/components/schemas/ReceiptData'
 *                 message:
 *                   type: string
 *       400:
 *         description: No files uploaded
 */
router.post('/upload',
  auditInterceptor("IMAGE_UPLOAD"),
  upload.array('receipts'),
  async (req, res) => {
    const files = req.files as Express.Multer.File[];

    if (!files || files.length === 0) {
      res.status(400).json({ error: 'No files uploaded' });
      return;
    }

    try {
      const results = [];
      // Sequential processing bounds memory and provider concurrency on this legacy path.
      for (const file of files) {
        const extractedData = await extractReceiptFromImage(await fs.promises.readFile(file.path), { fileId: file.filename });
        results.push(receiptResponse(extractedData));
      }
      // Preserve the single-image response; multi-image callers receive all results once.
      res.json({ response: results[0], ...(results.length > 1 ? { responses: results } : {}), message: 'SUCCESS' });
    } catch (err) {
      console.error('Vision extraction failed:', err instanceof Error ? err.name : 'Error');
      const invalidImage = (err as { code?: string })?.code === 'INVALID_IMAGE';
      res.status(invalidImage ? 400 : 502).json({ response: null,
        message: invalidImage ? 'Expected a JPEG/PNG image up to 10 MB' : 'Receipt extraction failed' });
    } finally {
      await Promise.all(files.map(file => fs.promises.unlink(file.path).catch(() => undefined)));
    }
  });

const uploadErrorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof multer.MulterError)) return next(error);
  res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ response: null, message: 'Invalid upload limits', code: error.code });
};
router.use(uploadErrorHandler);

export default router;
