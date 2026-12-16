import { afterAll, beforeEach, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
jest.mock('../configs/config', () => ({ __esModule: true, default: {
  uploadDir: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'fis-vision-upload-')),
} }));
jest.mock('../middleware/auditInterceptor', () => ({ auditInterceptor: () => (_req: any, _res: any, next: any) => next() }));
jest.mock('../services/receiptVisionService', () => ({ extractReceiptFromImage: jest.fn() }));
import config from '../configs/config';
import router from './upload';
import { extractReceiptFromImage } from '../services/receiptVisionService';
import { receiptResponse } from '../utils/receiptResponse';
const app = express();
app.use(router);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const unlink = jest.spyOn(fs.promises, 'unlink');
beforeEach(() => { jest.clearAllMocks(); });
afterAll(async () => { unlink.mockRestore(); await fs.promises.rm(config.uploadDir, { recursive: true, force: true }); });

it('keeps the single-image response and passes actual file bytes to Vision', async () => {
  jest.mocked(extractReceiptFromImage).mockResolvedValue({ receiptNumber: '001' } as any);
  const result = await request(app).post('/upload').attach('receipts', png, 'receipt.png');
  expect(result.body).toEqual({ response: receiptResponse({ receiptNumber: '001' } as any), message: 'SUCCESS' });
  expect(extractReceiptFromImage).toHaveBeenCalledWith(png, expect.objectContaining({ fileId: expect.any(String) }));
  expect(unlink).toHaveBeenCalledTimes(1);
});
it('returns multiple results in one HTTP response and cleans all temporary files', async () => {
  jest.mocked(extractReceiptFromImage).mockResolvedValueOnce({ receiptNumber: '001' } as any).mockResolvedValueOnce({ receiptNumber: '002' } as any);
  const result = await request(app).post('/upload').attach('receipts', png, 'first.png').attach('receipts', png, 'second.png');
  expect(result.body.responses).toEqual([receiptResponse({ receiptNumber: '001' } as any), receiptResponse({ receiptNumber: '002' } as any)]);
  expect(unlink).toHaveBeenCalledTimes(2);
});
it('sanitizes provider errors and cleans all files even if processing stops early', async () => {
  jest.mocked(extractReceiptFromImage).mockRejectedValue(new Error('private provider response'));
  const result = await request(app).post('/upload').attach('receipts', png, 'first.png').attach('receipts', png, 'second.png');
  expect(result.status).toBe(502);
  expect(JSON.stringify(result.body)).not.toContain('private');
  expect(unlink).toHaveBeenCalledTimes(2);
});
it('returns a client error for unsupported image bytes', async () => {
  jest.mocked(extractReceiptFromImage).mockRejectedValue(Object.assign(new Error('bad bytes'), { code: 'INVALID_IMAGE' }));
  expect((await request(app).post('/upload').attach('receipts', png, 'fake.png')).status).toBe(400);
});
it('returns information-slip metadata so synchronous clients can discard without review', async () => {
  jest.mocked(extractReceiptFromImage).mockResolvedValue({ documentType: 'information_slip' } as any);
  const result = await request(app).post('/upload').attach('receipts', png, 'info.png');
  expect(result.status).toBe(200);
  expect(result.body.response).toMatchObject({ documentType: 'information_slip', discarded: true, discardReason: 'INFORMATION_SLIP' });
});
it('rejects more than ten files before any provider call', async () => {
  let upload = request(app).post('/upload');
  for (let i = 0; i < 11; i++) upload = upload.attach('receipts', png, `image-${i}.png`);
  const result = await upload;
  expect(result.status).toBe(400);
  expect(result.body.code).toBe('LIMIT_FILE_COUNT');
  expect(extractReceiptFromImage).not.toHaveBeenCalled();
});
