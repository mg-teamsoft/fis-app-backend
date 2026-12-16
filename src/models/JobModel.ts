import { Schema, model, Document } from "mongoose";

export interface JobDoc extends Document {
  clientScanId?: string;
  scanMode?: 'STANDARD' | 'QUICK';
  autoExport?: boolean;
  fullname?: string;
  mime?: string;
  queueState?: 'READY' | 'RUNNING' | 'RETRY' | 'DONE' | 'DEAD';
  currentStage?: string;
  attemptCount?: number;
  maxAttempts?: number;
  analysisAttemptCount?: number;
  exportAttemptCount?: number;
  workbookBusyCount?: number;
  manualRetryCount?: number;
  retryable?: boolean;
  queueErrorCode?: string;
  durationMs?: number;
  nextRetryAt?: Date;
  lockedAt?: Date;
  lockExpiresAt?: Date;
  workerId?: string;
  leaseToken?: string;
  receiptId?: string;
  duplicateReceipt?: boolean;
  extractionVersion?: string;
  openAiOutput?: string;
  ocrLines?: string[];
  imageETag?: string;
  stageHistory?: { stage: string; at: Date; attempt: number }[];
  autoExportResult?: any;
  processingStatus?: string;
  processingError?: { errorStage: string; errorCode: string; errorMessage: string } | null;
  jobId: string;          // UUID assigned at startJobFromBuffer
  userId: string;         // who started the job
  sourceKey: string;      // S3 key of the uploaded file
  status: "queued" | "processing" | "done" | "error";
  receipt?: any;          // parsed receipt JSON (optional)
  needsReview?: boolean; // absent until validation completes (or on legacy jobs)
  error?: string;         // error message if status=error
  createdAt: Date;
  updatedAt: Date;
  finishedAt?: Date;
}

const jobSchema = new Schema<JobDoc>(
  {
    clientScanId: String,
    scanMode: { type: String, enum: ['STANDARD', 'QUICK'] },
    autoExport: Boolean,
    fullname: String,
    mime: String,
    queueState: { type: String, enum: ['READY', 'RUNNING', 'RETRY', 'DONE', 'DEAD'] },
    currentStage: String,
    attemptCount: Number,
    maxAttempts: Number,
    analysisAttemptCount: Number,
    exportAttemptCount: Number,
    workbookBusyCount: Number,
    manualRetryCount: Number,
    retryable: Boolean,
    queueErrorCode: String,
    durationMs: Number,
    nextRetryAt: Date,
    lockedAt: Date,
    lockExpiresAt: Date,
    workerId: String,
    leaseToken: String,
    receiptId: String,
    duplicateReceipt: Boolean,
    extractionVersion: String,
    openAiOutput: String,
    ocrLines: [String],
    imageETag: String,
    stageHistory: [{ _id: false, stage: String, at: Date, attempt: Number }],
    autoExportResult: Schema.Types.Mixed,
    processingStatus: { type: String, enum: ['PENDING', 'PROCESSING', 'COMPLETED', 'REVIEW_REQUIRED', 'FAILED', 'REJECTED'] },
    processingError: { type: Schema.Types.Mixed },
    jobId: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    sourceKey: { type: String, required: true },
    status: {
      type: String,
      enum: ["queued", "processing", "done", "error"],
      default: "queued",
    },
    receipt: { type: Schema.Types.Mixed },   // can hold JSON object
    needsReview: { type: Boolean },
    error: { type: String },
    finishedAt: { type: Date },
  },
  {
    timestamps: true, // adds createdAt + updatedAt
  }
);

jobSchema.index({ userId: 1, clientScanId: 1 }, { unique: true, partialFilterExpression: { clientScanId: { $type: 'string' } } });
jobSchema.index({ queueState: 1, nextRetryAt: 1, createdAt: 1 });
jobSchema.index({ queueState: 1, lockExpiresAt: 1 });
jobSchema.index({ userId: 1, createdAt: -1 });
export const JobModel = model<JobDoc>("Job", jobSchema);
