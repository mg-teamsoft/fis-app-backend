import { Schema, model } from 'mongoose';
// One cluster-wide document: admission and both limits are a single atomic write.
export const JobAdmission = model('JobAdmission', new Schema({
  _id: String,
  lastUser: String,
  globalLimit: Number,
  userLimit: Number,
  slots: [{ _id: false, token: String, userId: String, expiresAt: Date }],
}));
