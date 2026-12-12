import { JobModel } from '../models/JobModel';
import ReceiptModel from '../models/ReceiptModel';
export async function assertQuickScanIndexes() {
  for (const model of [JobModel, ReceiptModel]) {
    const installed = await model.collection.indexes();
    for (const [key, options] of model.schema.indexes()) {
      const found = installed.some(index => JSON.stringify(index.key) === JSON.stringify(key) &&
        Boolean(index.unique) === Boolean(options.unique) &&
        JSON.stringify(index.partialFilterExpression) === JSON.stringify(options.partialFilterExpression));
      if (!found) throw new Error(`Missing required index on ${model.collection.name}; run the reviewed offline index setup before startup`);
    }
  }
}
