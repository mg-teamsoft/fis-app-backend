import { Schema, model } from 'mongoose';
// No TTL: an expired lease could allow a paused writer to overwrite a newer file.
// After a process crash operators must reconcile the workbook before removing this lock.
export const ExcelExportLock = model('ExcelExportLock', new Schema({
  _id: { type: String, required: true }, createdAt: { type: Date, default: Date.now },
}));
