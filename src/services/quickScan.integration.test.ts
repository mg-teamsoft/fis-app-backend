import { beforeAll, afterAll, beforeEach, describe, it, expect, jest } from '@jest/globals';
import mongoose from 'mongoose';
import { randomUUID } from 'crypto';
import { JobModel } from '../models/JobModel';
import { JobAdmission } from '../models/JobAdmission';
import ReceiptModel from '../models/ReceiptModel';
import { UserPlan } from '../models/UserPlanModel';
import { initializeAdmission, reserveSlot, releaseSlot } from './jobQueue';
import { saveQuickReceipt, settleQuickQuota } from './quickReceiptService';
import config from '../configs/config';
jest.mock('./s3Service', () => ({
  headObject: jest.fn(async () => ({ ContentLength: 4, ContentType: 'image/jpeg', ETag: 'etag' })),
  getObjectBuffer: jest.fn(async () => Buffer.from('jpeg')),
}));
jest.mock('./awsTextractService', () => ({ extractTextFromBuffer: jest.fn(async () => ['TOTAL 120']) }));
jest.mock('./openaiToReceiptDataService', () => ({ extractReceiptWithOpenAI: jest.fn(async (_lines: unknown, context: any) => ({
  businessName: 'Market', receiptNumber: context.jobId, totalAmount: 120, kdvAmount: 20,
  transactionDate: '01.11.2026', transactionType: { type: 'purchase', kdvRate: 20 }, paymentType: 'card', products: [],
})) }));
jest.mock('./excelWriterWithExcelJs', () => ({ writeReceiptToS3WithMonthlySheets: jest.fn(async () => ({ status: 'success', message: 'ok' })) }));
jest.mock('../utils/rulesValidator', () => ({ validateByUserId: jest.fn(async () => ({ ok: true })) }));
import { startJobFromKey, startJobWorker, stopJobWorker } from './jobProcessor';
import { retryJob } from './jobManagement';
import { jobMetrics } from './jobObservability';
import { assertQuickScanIndexes } from './quickScanIndexes';
import { extractReceiptWithOpenAI } from './openaiToReceiptDataService';
import { writeReceiptToS3WithMonthlySheets } from './excelWriterWithExcelJs';
// Opt in only against a disposable local MongoDB; never use MONGODB_URI here.
const uri = process.env.QUICK_SCAN_TEST_MONGO;
const suite = uri ? describe : describe.skip;
suite('Quick Scan standalone MongoDB invariants', () => {
  beforeAll(async () => {
    if (!/^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(uri!)) throw new Error('Only a local disposable MongoDB is allowed');
    await mongoose.connect(uri!, { dbName: `quick_scan_test_${randomUUID().replace(/-/g, '')}` });
    await Promise.all([JobModel.init(), ReceiptModel.init(), UserPlan.init(), JobAdmission.init()]);
  });
  afterAll(async () => { await stopJobWorker(); if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  beforeEach(async () => {
    jest.clearAllMocks();
    await Promise.all([JobModel.deleteMany({}), ReceiptModel.deleteMany({}), UserPlan.deleteMany({}), JobAdmission.deleteMany({})]);
    await initializeAdmission();
  });
  it('admits exactly the cluster limit across simultaneous requests', async () => {
    const slots = await Promise.all(Array.from({ length: 20 }, (_, n) => reserveSlot(`user${n}`, `token${n}`)));
    expect(slots.filter(Boolean)).toHaveLength(config.jobConcurrency);
    expect((await JobAdmission.findById('ocr'))!.slots).toHaveLength(config.jobConcurrency);
  });
  it('enforces the per-user limit independently of available global capacity', async () => {
    await JobAdmission.updateOne({ _id: 'ocr' }, { $set: { globalLimit: 10, userLimit: 2 } });
    const slots = await Promise.all(Array.from({ length: 10 }, (_, n) => reserveSlot('one-user', `token${n}`)));
    expect(slots.filter(Boolean)).toHaveLength(2);
    expect(await reserveSlot('other-user', 'other')).toBeTruthy();
  });
  it('recovers expired slots without allowing a stale release to remove a replacement', async () => {
    await reserveSlot('user', 'old');
    await JobAdmission.updateOne({ _id: 'ocr' }, { $set: { 'slots.$[].expiresAt': new Date(0) } });
    expect(await reserveSlot('user', 'new')).toBeTruthy();
    await releaseSlot('old');
    expect((await JobAdmission.findById('ocr'))!.slots.map(s => s.token)).toEqual(['new']);
  });
  it('keeps legacy jobs compatible with the partial unique index', async () => {
    await JobModel.create([{ jobId: 'old1', userId: 'user', sourceKey: 'a' }, { jobId: 'old2', userId: 'user', sourceKey: 'b' }]);
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, n) => JobModel.create({
      jobId: `new${n}`, userId: 'user', sourceKey: 'a', clientScanId: 'same',
    })));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await JobModel.countDocuments({ clientScanId: 'same' })).toBe(1);
  });
  it('fences a previous owner after atomic crash recovery', async () => {
    await JobModel.create({ jobId: 'job', userId: 'user', sourceKey: 'a', queueState: 'RUNNING', leaseToken: 'old', lockExpiresAt: new Date(0) });
    const claims = await Promise.all(Array.from({ length: 8 }, (_, n) => JobModel.findOneAndUpdate({ jobId: 'job', lockExpiresAt: { $lte: new Date() } },
      { $set: { leaseToken: `new${n}`, lockExpiresAt: new Date(Date.now() + 60000) } }, { new: true })));
    expect(claims.filter(Boolean)).toHaveLength(1);
    const stale = await JobModel.updateOne({ jobId: 'job', leaseToken: 'old' }, { $set: { status: 'done' } });
    expect(stale.matchedCount).toBe(0);
  });
  const job = () => ({ jobId: 'quick', userId: 'user', sourceKey: 'a', receipt: {
    businessName: 'Market', receiptNumber: 'R1', totalAmount: 120, kdvAmount: 20,
    transactionDate: '01.11.2026', transactionType: { type: 'purchase', kdvRate: 20 }, paymentType: 'card', products: [],
  } }) as any;
  const plan = () => UserPlan.create({ userId: 'user', planKey: 'test', quota: 10, period: 'month', startDate: new Date(), isActive: true });
  it('creates and charges once under simultaneous delivery and restart replay', async () => {
    const p = await plan();
    const results = await Promise.all(Array.from({ length: 8 }, () => saveQuickReceipt(job())));
    expect(new Set(results.map(r => String(r!.receipt._id))).size).toBe(1);
    await saveQuickReceipt(job());
    expect(await ReceiptModel.countDocuments()).toBe(1);
    expect((await UserPlan.findById(p._id))!.quota).toBe(9);
    // Simulate a crash after the atomic debit but before clearing quotaPending.
    await ReceiptModel.updateOne({}, { $set: { quotaPending: true } });
    await settleQuickQuota(await ReceiptModel.findOne());
    expect((await UserPlan.findById(p._id))!.quota).toBe(9);
  });
  it('preserves an existing physical receipt and its export history', async () => {
    const p = await plan();
    const first = await saveQuickReceipt(job());
    await ReceiptModel.updateOne({ _id: first!.receipt._id }, { $set: { exportStatus: 'EXPORTED', exportAttemptCount: 1 } });
    const duplicate = await saveQuickReceipt({ ...job(), jobId: 'different-client-scan' });
    expect(duplicate!.duplicate).toBe(true);
    expect(duplicate!.receipt.exportStatus).toBe('EXPORTED');
    expect(duplicate!.receipt.exportAttemptCount).toBe(1);
    expect((await UserPlan.findById(p._id))!.quota).toBe(9);
  });
  it('resumes a stored QUICK job on worker startup and exports exactly once', async () => {
    await plan();
    const queued = await startJobFromKey({ userId: 'user', sourceKey: 'a', mime: 'image/jpeg', scanMode: 'QUICK', clientScanId: 'persisted' });
    expect(await ReceiptModel.countDocuments()).toBe(0);
    const previousPoll = config.jobPollMs;
    config.jobPollMs = 50;
    try {
      await startJobWorker();
      let finished: any;
      for (let n = 0; n < 100; n++) {
        finished = await JobModel.findOne({ jobId: queued.jobId });
        if (['DONE', 'DEAD'].includes(finished?.queueState)) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      expect(finished.queueState).toBe('DONE');
      expect(finished.receiptId).toBeTruthy();
      expect((await ReceiptModel.findById(finished.receiptId))!.exportStatus).toBe('EXPORTED');
      expect(writeReceiptToS3WithMonthlySheets).toHaveBeenCalledTimes(1);
      const replay = await startJobFromKey({ userId: 'user', sourceKey: 'a', mime: 'image/jpeg', scanMode: 'QUICK', clientScanId: 'persisted' });
      expect(replay.jobId).toBe(queued.jobId);
      expect(await JobModel.countDocuments()).toBe(1);
    } finally { await stopJobWorker(); config.jobPollMs = previousPoll; }
  });

  it('stores safely persistable invalid VAT as REVIEW_REQUIRED', async () => {
    await plan();
    const bad = job(); bad.receipt.totalAmount = 100;
    const saved = await saveQuickReceipt(bad);
    expect(saved!.receipt.processingStatus).toBe('REVIEW_REQUIRED');
    expect(saved!.receipt.exportStatus).toBe('NOT_EXPORTED');
    expect(writeReceiptToS3WithMonthlySheets).not.toHaveBeenCalled();
  });
  it('checks the deployed index definitions without changing them', async () => {
    await expect(assertQuickScanIndexes()).resolves.toBeUndefined();
  });
  it('allows one manual requeue under simultaneous retries', async () => {
    await JobModel.create({ jobId: 'failed', userId: 'user', sourceKey: 'a', queueState: 'DEAD', retryable: true, manualRetryCount: 0 });
    const results = await Promise.all(Array.from({ length: 8 }, () => retryJob('user', 'failed')));
    expect(results.filter(r => r.status === 200)).toHaveLength(1);
    expect((await JobModel.findOne({ jobId: 'failed' }))!.manualRetryCount).toBe(1);
  });
  it('reports queue and export metrics within the authenticated owner scope', async () => {
    await JobModel.create([
      { jobId: 'pending', userId: 'user', sourceKey: 'a', queueState: 'READY' },
      { jobId: 'done', userId: 'user', sourceKey: 'a', queueState: 'DONE', durationMs: 100, autoExportResult: { results: [{ status: 'success' }] } },
      { jobId: 'dead', userId: 'user', sourceKey: 'a', queueState: 'DEAD', durationMs: 300, autoExportResult: { results: [{ status: 'failed' }] } },
      { jobId: 'foreign', userId: 'other', sourceKey: 'a', queueState: 'READY' },
    ]);
    expect(await jobMetrics('user')).toMatchObject({ pending: 1, completed: 1, failed: 1, averageDurationMs: 200, exportSuccess: 1, exportFailed: 1 });
  });
  it('accepts ten consecutive independent scans and drains the durable backlog', async () => {
    await plan();
    await Promise.all(Array.from({ length: 10 }, (_, n) => startJobFromKey({ userId: 'user', sourceKey: `a${n}`, mime: 'image/jpeg', scanMode: 'QUICK', clientScanId: `scan${n}` })));
    expect(await JobModel.countDocuments({ queueState: 'READY' })).toBe(10);
    const previousPoll = config.jobPollMs; config.jobPollMs = 30;
    try {
      await startJobWorker();
      for (let n = 0; n < 100 && await JobModel.countDocuments({ queueState: 'DONE' }) < 10; n++)
        await new Promise(resolve => setTimeout(resolve, 30));
      await stopJobWorker();
      expect(await JobModel.countDocuments({ queueState: 'DONE' })).toBe(10);
      expect(await ReceiptModel.countDocuments({ exportStatus: 'EXPORTED' })).toBe(10);
      expect(writeReceiptToS3WithMonthlySheets).toHaveBeenCalledTimes(10);
    } finally { await stopJobWorker(); config.jobPollMs = previousPoll; }
  });
  it('renews a live lease and drains in-flight work during graceful shutdown', async () => {
    await plan();
    const queued = await startJobFromKey({ userId: 'user', sourceKey: 'a', mime: 'image/jpeg', scanMode: 'QUICK', clientScanId: 'shutdown' });
    let release!: (value: any) => void;
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    jest.mocked(extractReceiptWithOpenAI).mockImplementationOnce(async () => { started(); return new Promise(resolve => { release = resolve; }); });
    const previousPoll = config.jobPollMs, previousLease = config.jobLeaseMs;
    config.jobPollMs = 30; config.jobLeaseMs = 300;
    try {
      await startJobWorker(); await entered;
      await new Promise(resolve => setTimeout(resolve, 450));
      const live = await JobModel.findOne({ jobId: queued.jobId });
      expect(live!.lockExpiresAt!.getTime()).toBeGreaterThan(Date.now());
      let stopped = false;
      const shutdown = stopJobWorker().then(() => { stopped = true; });
      await new Promise(resolve => setImmediate(resolve));
      expect(stopped).toBe(false);
      release(job().receipt); await shutdown;
      expect((await JobModel.findOne({ jobId: queued.jobId }))!.queueState).toBe('DONE');
    } finally { if (release) release(job().receipt); await stopJobWorker(); config.jobPollMs = previousPoll; config.jobLeaseMs = previousLease; }
  });

});
