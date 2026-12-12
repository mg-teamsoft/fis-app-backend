import * as dotenv from 'dotenv';
dotenv.config();

const config = {
  releaseNotificationToken: process.env.RELEASE_NOTIFICATION_TOKEN || "",
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3000',
  baseUrl: process.env.BASE_URL || 'http://localhost',
  port: parseInt(process.env.PORT || '3000', 10),
  jobConcurrency: Number(process.env.JOB_CONCURRENCY ?? 2),
  jobUserConcurrency: Number(process.env.JOB_USER_CONCURRENCY ?? 2),
  jobPollMs: Number(process.env.JOB_POLL_MS ?? 2000),
  jobLeaseMs: Number(process.env.JOB_LEASE_MS ?? 120000),
  jobMaxAttempts: Number(process.env.JOB_MAX_ATTEMPTS ?? 3),
  excelUserConcurrency: Number(process.env.EXCEL_USER_CONCURRENCY ?? 1),
  jobExportMaxAttempts: Number(process.env.JOB_EXPORT_MAX_ATTEMPTS ?? 3),
  jobMaxBusyWaits: Number(process.env.JOB_MAX_BUSY_WAITS ?? 20),
  jobMaxManualRetries: Number(process.env.JOB_MAX_MANUAL_RETRIES ?? 3),
  jobMaxPendingPerUser: Number(process.env.JOB_MAX_PENDING_PER_USER ?? 100),
  uploadDir: process.env.UPLOAD_DIR || 'uploads',
  outputDir: process.env.OUTPUT_DIR || 'output',
  defaultLang: process.env.OCR_LANG || 'tur+eng',
  fuzzyThreshold: parseFloat(process.env.THRESHOLD || '0.2'),
  monthlyLimitFallback: parseFloat(process.env.MONTHLY_LIMIT_FALLBACK || '20000'),
};

export default config;
