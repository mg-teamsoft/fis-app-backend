import { expect, it } from '@jest/globals';
import { isRetryable, retryDelay, manualRetryAllowed } from './jobRetry';
it('uses exponential backoff with bounded jitter', () => {
  expect(retryDelay(1, {}, 0, 0)).toBe(2000);
  expect(retryDelay(2, {}, 0, 0)).toBe(4000);
  expect(retryDelay(100, {}, 0, 0.5)).toBe(300500);
});
it('honors Retry-After seconds, HTTP dates and milliseconds', () => {
  expect(retryDelay(1, { headers: new Headers({ 'retry-after': '30' }) }, 0, 0)).toBe(30000);
  expect(retryDelay(1, { headers: { 'retry-after': new Date(60000).toUTCString() } }, 0, 0)).toBe(60000);
  expect(retryDelay(1, { headers: { 'retry-after-ms': '9000' } }, 0, 0)).toBe(9000);
});
it.each(['AccessDenied', 'BadDocumentException', 'QUOTA_EXHAUSTED', 'RULE_VIOLATION'])('never automatically retries %s', code => {
  expect(isRetryable({ code })).toBe(false);
});
it('treats invalid JSON and validation failures as permanent', () => {
  expect(isRetryable(new SyntaxError('bad model JSON'))).toBe(false);
  expect(isRetryable({ $metadata: { httpStatusCode: 403 } })).toBe(false);
  expect(isRetryable({ $metadata: { httpStatusCode: 503 } })).toBe(true);
});
it('bounds user initiated retries independently', () => {
  expect(manualRetryAllowed({ queueState: 'DEAD', retryable: true, manualRetryCount: 0 })).toBe(true);
  expect(manualRetryAllowed({ queueState: 'DEAD', retryable: true, manualRetryCount: 999 })).toBe(false);
  expect(manualRetryAllowed({ queueState: 'RUNNING', retryable: true })).toBe(false);
});
