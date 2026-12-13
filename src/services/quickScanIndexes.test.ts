import { beforeEach, expect, it, jest } from '@jest/globals';
jest.mock('../models/JobModel', () => ({ JobModel: { collection: { name: 'jobs', indexes: jest.fn() }, schema: { indexes: jest.fn() } } }));
jest.mock('../models/ReceiptModel', () => ({ __esModule: true, default: { collection: { name: 'receipts', indexes: jest.fn() }, schema: { indexes: jest.fn() } } }));
import { JobModel } from '../models/JobModel';
import ReceiptModel from '../models/ReceiptModel';
import { assertQuickScanIndexes } from './quickScanIndexes';
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(JobModel.schema.indexes).mockReturnValue([[{ jobId: 1 }, { unique: true }]]);
  jest.mocked(ReceiptModel.schema.indexes).mockReturnValue([]);
  jest.mocked(JobModel.collection.indexes).mockResolvedValue([{ key: { jobId: 1 }, unique: true }] as any);
  jest.mocked(ReceiptModel.collection.indexes).mockResolvedValue([]);
});
it('accepts matching installed indexes', async () => {
  await expect(assertQuickScanIndexes()).resolves.toBeUndefined();
});
it('reports the exact missing index', async () => {
  jest.mocked(JobModel.collection.indexes).mockResolvedValue([]);
  await expect(assertQuickScanIndexes()).rejects.toMatchObject({ code: 'REQUIRED_INDEX_MISSING', collection: 'jobs', indexKey: { jobId: 1 }, unique: true });
});
it('treats an absent collection as missing required indexes', async () => {
  jest.mocked(JobModel.collection.indexes).mockRejectedValue({ code: 26 });
  await expect(assertQuickScanIndexes()).rejects.toMatchObject({ code: 'REQUIRED_INDEX_MISSING', collection: 'jobs' });
});
it('preserves Mongo authorization errors', async () => {
  const error = { code: 13 };
  jest.mocked(JobModel.collection.indexes).mockRejectedValue(error);
  await expect(assertQuickScanIndexes()).rejects.toBe(error);
});
