import express from 'express';
import mongoose from 'mongoose';
import { stopJobWorker } from './services/jobProcessor';
import { prepareBackend, startupFailureDetails } from './services/backendStartup';
import { resumePendingAccountDeletionJobs } from './services/accountDeletionService';
import * as dotenv from 'dotenv';
import config from './configs/config';
import appRoutes from './app';
import { apiRateLimiter, authApiRateLimiter } from './middleware/rateLimitMiddleware';

dotenv.config();

let startupStage = 'BOOTSTRAP';
async function bootstrap() {
  await prepareBackend(stage => { startupStage = stage; });

  const app = express();
  const PORT = config.port;

  app.use(express.json());
  app.use('/api/auth', authApiRateLimiter);
  app.use('/api', apiRateLimiter, appRoutes);

  startupStage = 'HTTP_LISTEN';
  const server = app.listen(PORT);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', () => { server.removeListener('error', reject); resolve(); });
  });
  console.log(`🔧 Async OCR API running at http://localhost:${PORT}`);
  console.log(`📚 Swagger UI available at http://localhost:${PORT}/api-docs`);
  startupStage = 'READY';
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // On a forced container stop leases recover OCR work; workbook locks stay safe.
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    await stopJobWorker();
    await closed;
    await mongoose.disconnect();
  };
  process.on('SIGTERM', () => void shutdown().catch(console.error));
  process.on('SIGINT', () => void shutdown().catch(console.error));
  // Resume only after configuration, DB indexes, worker and HTTP startup succeed.
  void resumePendingAccountDeletionJobs().catch(error => {
    console.error(JSON.stringify(startupFailureDetails('ACCOUNT_DELETION_RESUME', error)));
  });
}

bootstrap().catch(async error => {
  process.exitCode = 1;
  console.error(JSON.stringify(startupFailureDetails(startupStage, error)));
  try { await stopJobWorker(); }
  catch (cleanupError) { console.error(JSON.stringify(startupFailureDetails('WORKER_CLEANUP', cleanupError))); }
  try { await mongoose.disconnect(); }
  catch (cleanupError) { console.error(JSON.stringify(startupFailureDetails('MONGO_CLEANUP', cleanupError))); }
});
