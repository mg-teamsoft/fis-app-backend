import { beforeEach, it, expect, jest } from '@jest/globals';
import config from '../configs/config';
import { validateQueueConfig, reserveSlot, initializeAdmission, renewSlot } from './jobQueue';
import { JobAdmission } from '../models/JobAdmission';
jest.mock('../models/JobAdmission', () => ({ JobAdmission: { updateOne: jest.fn(), findOneAndUpdate: jest.fn(), findById: jest.fn() } }));
beforeEach(() => { jest.resetAllMocks(); });
it('rejects unsafe concurrency configuration', () => {
  const value = config.jobConcurrency;
  try { config.jobConcurrency = 0; expect(validateQueueConfig).toThrow(); }
  finally { config.jobConcurrency = value; }
});
it('checks global and user limits in the same admission mutation', async () => {
  await reserveSlot('user', 'token');
  const [filter, update] = (jest.mocked(JobAdmission.findOneAndUpdate).mock.calls[0] as any[]);
  expect(filter.$expr.$and).toHaveLength(2);
  expect(filter.$expr.$and[0].$lt[1]).toBe('$globalLimit');
  expect(filter.$expr.$and[1].$lt[1]).toBe('$userLimit');
  expect(update[0].$set.slots.$concatArrays[1].$literal[0]).toMatchObject({ userId: 'user', token: 'token' });
});
it('refuses a differently configured instance', async () => {
  jest.mocked(JobAdmission.findById).mockResolvedValue({ globalLimit: config.jobConcurrency + 1, userLimit: config.jobUserConcurrency });
  await expect(initializeAdmission()).rejects.toThrow('cluster');
});
it('cannot resurrect an expired admission lease', async () => {
  await renewSlot('token');
  expect(JobAdmission.updateOne).toHaveBeenCalledWith(expect.objectContaining({ slots: { $elemMatch: { token: 'token', expiresAt: { $gt: expect.any(Date) } } } }), expect.anything());
});
