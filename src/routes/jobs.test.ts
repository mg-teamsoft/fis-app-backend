import { beforeEach, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
jest.mock('../utils/jwtUtil', () => ({ JwtUtil: { extractUser: jest.fn() } }));
jest.mock('../services/jobManagement', () => ({ retryJob: jest.fn(), linkedReceipts: jest.fn(), publicJobStatus: jest.fn() }));
jest.mock('../services/jobObservability', () => ({ jobMetrics: jest.fn() }));
import router from './jobs';
import { JwtUtil } from '../utils/jwtUtil';
import { retryJob } from '../services/jobManagement';
import { jobMetrics } from '../services/jobObservability';
const app = express(); app.use(express.json(), router);
beforeEach(() => { jest.resetAllMocks(); jest.mocked(JwtUtil.extractUser).mockResolvedValue({ userId: 'owner', fullname: 'Name' } as any); });
it('requires an authenticated user for retry', async () => {
  jest.mocked(JwtUtil.extractUser).mockResolvedValue({} as any);
  expect((await request(app).post('/some-job/retry').send({ userId: 'foreign' })).status).toBe(401);
  expect(retryJob).not.toHaveBeenCalled();
});
it('ignores client-managed system fields on retry', async () => {
  jest.mocked(retryJob).mockResolvedValue({ status: 200, body: { status: 'success', jobId: 'job', job: {} as any } });
  expect((await request(app).post('/job/retry').send({ userId: 'foreign', processingStatus: 'COMPLETED', exportStatus: 'EXPORTED' })).status).toBe(200);
  expect(retryJob).toHaveBeenCalledWith('owner', 'job');
});
it('routes metrics before the job ID route and scopes them to the owner', async () => {
  jest.mocked(jobMetrics).mockResolvedValue({ pending: 2 } as any);
  const response = await request(app).get('/metrics');
  expect(response.status).toBe(200);
  expect(response.body.metrics.pending).toBe(2);
  expect(jobMetrics).toHaveBeenCalledWith('owner');
});
