import { beforeEach, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
jest.mock('../configs/aws', () => ({ awsConfig: { uploadPrefix: 'receipts/', bucket: 'test' } }));
jest.mock('../middleware/requireVerifiedEmail', () => ({ requireVerifiedEmail: (_req: any, _res: any, next: any) => next() }));
jest.mock('../middleware/checkQuota', () => ({ checkImageQuota: jest.fn((_req: any, _res: any, next: any) => next()) }));
jest.mock('../utils/jwtUtil', () => ({ JwtUtil: { extractUser: jest.fn(async () => ({ userId: 'user', fullname: 'Name' })) } }));
jest.mock('../services/jobProcessor', () => ({ startJobFromKey: jest.fn(), findExistingJob: jest.fn() }));
import router from './uploadByKey';
import { startJobFromKey, findExistingJob } from '../services/jobProcessor';
import { checkImageQuota } from '../middleware/checkQuota';
import { awsConfig } from '../configs/aws';
const app = express();
app.use(express.json(), router);
const payload = { key: `${awsConfig.uploadPrefix}user/2026/12/image.jpg`, scanMode: 'QUICK', clientScanId: 'scan-1' };
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(findExistingJob).mockResolvedValue(null);
  jest.mocked(startJobFromKey).mockResolvedValue({ jobId: 'new', duplicate: false, job: { jobId: 'new', queueState: 'READY', status: 'queued' } as any });
});
it('requires a stable scan identity for QUICK', async () => {
  const { clientScanId, ...body } = payload;
  expect((await request(app).post('/by-key').send(body)).status).toBe(400);
  expect(startJobFromKey).not.toHaveBeenCalled();
});
it('rejects image keys outside the authenticated user prefix', async () => {
  expect((await request(app).post('/by-key').send({ ...payload, key: `${awsConfig.uploadPrefix}other/image.jpg` })).status).toBe(400);
});
it('returns the existing job even when no quota remains', async () => {
  jest.mocked(findExistingJob).mockResolvedValue({ jobId: 'existing', processingStatus: 'COMPLETED', leaseToken: 'private' } as any);
  const response = await request(app).post('/by-key').send(payload);
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ jobId: 'existing', duplicate: true });
  expect(response.body.job.leaseToken).toBeUndefined();
  expect(checkImageQuota).not.toHaveBeenCalled();
  expect(startJobFromKey).not.toHaveBeenCalled();
});
it('keeps conflicting delivery a 409', async () => {
  jest.mocked(findExistingJob).mockRejectedValue(Object.assign(new Error('different image'), { status: 409 }));
  expect((await request(app).post('/by-key').send(payload)).status).toBe(409);
});
it('checks quota for new work and queues it without waiting for analysis', async () => {
  const response = await request(app).post('/by-key').send(payload);
  expect(response.status).toBe(200);
  expect(checkImageQuota).toHaveBeenCalledTimes(1);
  expect(startJobFromKey).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user', scanMode: 'QUICK', clientScanId: 'scan-1' }));
});
