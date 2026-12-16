import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { receiptPatchDebugLog } from './receiptPatchDebugLog';
import { openAiRequestTracing } from '../utils/openAiTelemetry';

const previousDebug = process.env.RECEIPT_PATCH_DEBUG_LOGS;
let log: ReturnType<typeof jest.spyOn>;
beforeEach(() => {
  delete process.env.RECEIPT_PATCH_DEBUG_LOGS;
  log = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  if (previousDebug === undefined) delete process.env.RECEIPT_PATCH_DEBUG_LOGS;
  else process.env.RECEIPT_PATCH_DEBUG_LOGS = previousDebug;
});
const app = express();
app.use(express.json(), openAiRequestTracing);
app.patch('/receipts/:id', receiptPatchDebugLog, (req, res) => {
  if (req.body.duplicate) {
    res.locals.receiptPatchConflict = { code: 11000, keyPattern: { receiptNumber: 1 }, keyValue: { receiptNumber: req.body.receiptNumber } };
    return res.status(409).json({ message: 'Receipt already exists' });
  }
  return res.json({ ...req.body, updated: true });
});
app.get('/receipts/:id', (_req, res) => res.json({ ok: true }));
const logs = (): Record<string, any>[] => (log.mock.calls as unknown[][])
  .map(([line]) => JSON.parse(String(line)) as Record<string, any>)
  .filter(entry => entry.event.startsWith('receipt.patch.'));

it('logs request and response bodies with the same HTTP request ID while preserving the response', async () => {
  const body = { businessName: 'Market', receiptNumber: '0053', vatAmount: 24.87, acknowledgeReview: true };
  const response = await request(app).patch('/receipts/receipt-1').send(body);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ ...body, updated: true });
  expect(logs()).toEqual([
    expect.objectContaining({ event: 'receipt.patch.request', requestId: response.headers['x-request-id'], receiptId: 'receipt-1', body }),
    expect.objectContaining({ event: 'receipt.patch.response', requestId: response.headers['x-request-id'], statusCode: 200, body: response.body }),
  ]);
});
it('logs the duplicate response and structured index conflict without a raw Mongo error', async () => {
  const response = await request(app).patch('/receipts/receipt-1').send({ duplicate: true, receiptNumber: '0053' });
  expect(response.status).toBe(409);
  expect(response.body).toEqual({ message: 'Receipt already exists' });
  expect(logs()[1]).toMatchObject({ statusCode: 409, body: response.body,
    conflict: { code: 11000, keyPattern: { receiptNumber: 1 }, keyValue: { receiptNumber: '0053' } } });
});
it('omits headers and redacts nested secrets and signed URLs without mutating the returned body', async () => {
  const body = { vatAmount: 24.87, authorization: 'body-auth-secret', nested: { refresh_token: 'refresh-secret',
    password: 'password-secret', api_key: 'key-secret' }, imageUrl: 'https://example.test/private.jpg',
    attachment: 'https://example.test/image.jpg?X-Amz-Signature=signed-secret' };
  const response = await request(app).patch('/receipts/receipt-1').set('Authorization', 'Bearer header-secret').send(body);
  expect(response.body).toEqual({ ...body, updated: true });
  const output = JSON.stringify(logs());
  for (const secret of ['body-auth-secret', 'refresh-secret', 'password-secret', 'key-secret', 'header-secret', 'signed-secret', 'private.jpg'])
    expect(output).not.toContain(secret);
  expect(logs()[0].body.vatAmount).toBe(24.87);
  expect(logs()[0].body.nested.refresh_token).toBe('[REDACTED]');
});
it('does not log this diagnostic on other routes', async () => {
  expect((await request(app).get('/receipts/receipt-1')).status).toBe(200);
  expect(logs()).toEqual([]);
});
it.each(['false', '0'])('can disable temporary logging with RECEIPT_PATCH_DEBUG_LOGS=%s', async setting => {
  process.env.RECEIPT_PATCH_DEBUG_LOGS = setting;
  expect((await request(app).patch('/receipts/receipt-1').send({ vatAmount: 24.87 })).status).toBe(200);
  expect(logs()).toEqual([]);
});
