import ReceiptModel from '../models/ReceiptModel';
import { connectMongo } from '../db/mongo';
import { getVatRates } from '../configs/vatConfig';
import { assertQuickScanIndexes } from './quickScanIndexes';
import { startJobWorker } from './jobProcessor';

export async function prepareBackend(onStage: (stage: string) => void) {
  onStage('CONFIG');
  getVatRates();
  onStage('MONGO_CONNECT');
  await connectMongo();
  onStage('RECEIPT_MODEL_INIT');
  await ReceiptModel.init();
  if (process.env.NODE_ENV === 'production') {
    onStage('REQUIRED_INDEXES');
    await assertQuickScanIndexes();
  }
  onStage('JOB_WORKER');
  await startJobWorker();
}

// Raw Mongo errors may contain credentials in a connection URI or stack.
export function startupFailureDetails(stage: string, error: unknown) {
  const e = error as { code?: unknown; name?: unknown; collection?: unknown; indexKey?: unknown;
    unique?: unknown; partialFilterExpression?: unknown; configKey?: unknown } | null;
  const token = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(value) ? value : undefined;
  const code = typeof e?.code === 'number' ? e.code : token(e?.code);
  return {
    event: 'backend.startup_failed', stage, code, errorType: token(e?.name),
    ...(code === 'INVALID_QUEUE_CONFIG' ? { configKey: token(e?.configKey) } : {}),
    ...(code === 'QUEUE_ADMISSION_CONFIG_MISMATCH' ? {
      action: 'Match JOB_CONCURRENCY and JOB_USER_CONCURRENCY to the cluster admission configuration',
    } : {}),
    ...(code === 'REQUIRED_INDEX_MISSING' ? {
      collection: e?.collection, indexKey: e?.indexKey, unique: e?.unique,
      partialFilterExpression: e?.partialFilterExpression,
      action: 'Prepare the listed index with the reviewed offline index setup before restarting',
    } : {}),
  };
}
