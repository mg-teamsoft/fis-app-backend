import { beforeEach, afterEach, expect, it, jest } from '@jest/globals';
jest.mock('../db/mongo', () => ({ connectMongo: jest.fn() }));
jest.mock('../models/ReceiptModel', () => ({ __esModule: true, default: { init: jest.fn() } }));
jest.mock('../configs/vatConfig', () => ({ getVatRates: jest.fn() }));
jest.mock('./quickScanIndexes', () => ({ assertQuickScanIndexes: jest.fn() }));
jest.mock('./jobProcessor', () => ({ startJobWorker: jest.fn() }));
import { prepareBackend, startupFailureDetails } from './backendStartup';
import { connectMongo } from '../db/mongo';
import ReceiptModel from '../models/ReceiptModel';
import { assertQuickScanIndexes } from './quickScanIndexes';
import { startJobWorker } from './jobProcessor';
const previousEnv = process.env.NODE_ENV;
beforeEach(() => { jest.resetAllMocks(); process.env.NODE_ENV = 'production'; });
afterEach(() => {
  if (previousEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousEnv;
});

it('connects once and validates production indexes before starting the worker', async () => {
  const stages: string[] = [];
  await prepareBackend(stage => { stages.push(stage); });
  expect(connectMongo).toHaveBeenCalledTimes(1);
  expect(stages).toEqual(['CONFIG', 'MONGO_CONNECT', 'RECEIPT_MODEL_INIT', 'REQUIRED_INDEXES', 'JOB_WORKER']);
  expect(assertQuickScanIndexes).toHaveBeenCalledTimes(1);
  expect(startJobWorker).toHaveBeenCalledTimes(1);
});
it('stops startup at failed indexes without starting background workers', async () => {
  const error = Object.assign(new Error('missing index'), { code: 'REQUIRED_INDEX_MISSING' });
  jest.mocked(assertQuickScanIndexes).mockRejectedValue(error);
  const stages: string[] = [];
  await expect(prepareBackend(stage => { stages.push(stage); })).rejects.toBe(error);
  expect(stages[stages.length - 1]).toBe('REQUIRED_INDEXES');
  expect(startJobWorker).not.toHaveBeenCalled();
});
it('does not initialize models or workers if Mongo connection fails', async () => {
  jest.mocked(connectMongo).mockRejectedValue(new Error('unavailable'));
  await expect(prepareBackend(() => {})).rejects.toThrow();
  expect(ReceiptModel.init).not.toHaveBeenCalled();
  expect(startJobWorker).not.toHaveBeenCalled();
});
it('does not require offline indexes in development', async () => {
  process.env.NODE_ENV = 'development';
  await prepareBackend(() => {});
  expect(assertQuickScanIndexes).not.toHaveBeenCalled();
  expect(startJobWorker).toHaveBeenCalled();
});
it('logs safe Mongo diagnostics without the URI or raw error', () => {
  const error = Object.assign(new Error('mongodb://user:secret@host/private'), { code: 18 });
  const details = startupFailureDetails('MONGO_CONNECT', error);
  expect(details).toMatchObject({ stage: 'MONGO_CONNECT', code: 18, errorType: 'Error' });
  expect(JSON.stringify(details)).not.toMatch(/secret|mongodb|private/);
});
it('includes the missing index definition in diagnostics', () => {
  expect(startupFailureDetails('REQUIRED_INDEXES', { code: 'REQUIRED_INDEX_MISSING', collection: 'jobs',
    indexKey: { userId: 1, clientScanId: 1 }, unique: true,
  })).toMatchObject({ code: 'REQUIRED_INDEX_MISSING', collection: 'jobs', indexKey: { userId: 1, clientScanId: 1 }, unique: true });
});
it('identifies invalid queue configuration without logging arbitrary error fields', () => {
  expect(startupFailureDetails('JOB_WORKER', { code: 'INVALID_QUEUE_CONFIG', configKey: 'JOB_LEASE_MS', message: 'private' }))
    .toMatchObject({ code: 'INVALID_QUEUE_CONFIG', configKey: 'JOB_LEASE_MS' });
  expect(startupFailureDetails('JOB_WORKER', { code: 'QUEUE_ADMISSION_CONFIG_MISMATCH' }))
    .toHaveProperty('action');
});
