import express from 'express';
import { assertQuickScanIndexes } from './services/quickScanIndexes';
import mongoose from 'mongoose';
import { startJobWorker, stopJobWorker } from './services/jobProcessor';
import ReceiptModel from './models/ReceiptModel';
import { getVatRates } from './configs/vatConfig';
import * as dotenv from 'dotenv';
import config from './configs/config';
import appRoutes from './app';
import { connectMongo } from './db/mongo';
import { apiRateLimiter, authApiRateLimiter } from './middleware/rateLimitMiddleware';
import { scheduleUserPlanMaintenance } from './schedules/userPlanScheduler';

dotenv.config();

async function bootstrap() {
  getVatRates(); // Validate configuration before connecting or accepting requests.
  await connectMongo();
  await ReceiptModel.init();
  if (process.env.NODE_ENV === 'production') await assertQuickScanIndexes();
  await startJobWorker();
  //scheduleUserPlanMaintenance();

  const app = express();
  const PORT = config.port;

  app.use(express.json());
  app.use('/api/auth', authApiRateLimiter);
  app.use('/api', apiRateLimiter, appRoutes);

  const server = app.listen(PORT, () => {
    console.log(`🔧 Async OCR API running at http://localhost:${PORT}`);
    console.log(`📚 Swagger UI available at http://localhost:${PORT}/api-docs`);
  });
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
}

bootstrap().catch(async () => { console.error('Backend startup failed; check configuration and required indexes'); await stopJobWorker(); await mongoose.disconnect(); process.exitCode = 1; });
