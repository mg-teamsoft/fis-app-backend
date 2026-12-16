import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { openAiRequestContext } from '../utils/openAiTelemetry';

const privateKeys = new Set([
  'authorization', 'cookie', 'setcookie', 'password', 'passwd', 'secret', 'clientsecret',
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'apikey', 'privatekey',
  'accesskeyid', 'secretaccesskey', 'sessiontoken', 'imageurl', 'signedurl', 'presignedurl',
]);

function debugLog(record: Record<string, unknown>) {
  try {
    console.log(JSON.stringify(record, (key, value) => {
      if (privateKeys.has(key.replace(/[^a-z0-9]/gi, '').toLowerCase())) return '[REDACTED]';
      if (typeof value === 'string' && /^https?:\/\//i.test(value) &&
          /[?&](?:x-amz-[^=]*|signature|token|access_token|api_key)=/i.test(value)) return '[REDACTED]';
      return value;
    }));
  } catch {
    // Temporary diagnostics must never change the outcome of a receipt update.
  }
}

/** Temporary, enabled by default and mounted only on PATCH /receipts/:id. */
export const receiptPatchDebugLog: RequestHandler = (req, res, next) => {
  if (['0', 'false'].includes((process.env.RECEIPT_PATCH_DEBUG_LOGS ?? '').toLowerCase())) return next();
  const requestId = openAiRequestContext.getStore()?.requestId ?? randomUUID();
  if (!res.getHeader('X-Request-ID')) res.setHeader('X-Request-ID', requestId);
  const context = { requestId, receiptId: req.params.id, method: req.method, path: req.originalUrl.split('?')[0] };
  const started = Date.now();
  debugLog({ event: 'receipt.patch.request', ...context, body: req.body });
  const originalJson = res.json;
  res.json = function (body) {
    debugLog({ event: 'receipt.patch.response', ...context, statusCode: res.statusCode,
      durationMs: Date.now() - started, body, conflict: res.locals.receiptPatchConflict, update: res.locals.receiptPatchUpdate });
    return originalJson.call(this, body);
  };
  next();
};
