import config from '../configs/config';

export function isRetryable(error: any) {
  if (error?.permanent || ['ValidationError', 'CastError', 'SyntaxError'].includes(error?.name)) return false;
  const code = error?.code ?? error?.name;
  const status = error?.status ?? error?.$metadata?.httpStatusCode;
  return !['PreconditionFailed', 'AccessDenied', 'AccessDeniedException', 'NoSuchKey', 'InvalidParameterException',
    'UnsupportedDocumentException', 'BadDocumentException', 'DocumentTooLargeException', 'UnrecognizedClientException',
    'QUOTA_EXHAUSTED', 'RULE_VIOLATION'].includes(code) && (!status || status === 408 || status === 429 || status >= 500);
}
export function retryDelay(attempt: number, error: any, now = Date.now(), random = Math.random()) {
  const headers = error?.headers ?? error?.$response?.headers;
  const value = headers?.get?.('retry-after') ?? headers?.['retry-after'];
  const milliseconds = headers?.get?.('retry-after-ms') ?? headers?.['retry-after-ms'];
  const serverDelay = milliseconds && Number.isFinite(Number(milliseconds)) ? Number(milliseconds)
    : value && Number.isFinite(Number(value)) ? Number(value) * 1000 : value ? Date.parse(value) - now : 0;
  const backoff = Math.min(300000, 2000 * 2 ** Math.min(20, Math.max(0, attempt - 1))) + random * 1000;
  return Math.max(backoff, Number.isFinite(serverDelay) ? Math.max(0, serverDelay) : 0);
}
export function manualRetryAllowed(job: any) {
  return job.queueState === 'DEAD' && job.retryable === true &&
    (job.manualRetryCount ?? 0) < config.jobMaxManualRetries;
}
