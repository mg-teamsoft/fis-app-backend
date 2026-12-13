import { JobModel } from '../models/JobModel';
import ReceiptModel from '../models/ReceiptModel';
export async function assertQuickScanIndexes() {
  for (const model of [JobModel, ReceiptModel]) {
    let installed: Awaited<ReturnType<typeof model.collection.indexes>>;
    try { installed = await model.collection.indexes(); }
    catch (error: any) {
      if (error.code !== 26) throw error;
      installed = []; // A missing collection has none of the required indexes.
    }
    for (const [key, options] of model.schema.indexes()) {
      const found = installed.some(index => JSON.stringify(index.key) === JSON.stringify(key) &&
        Boolean(index.unique) === Boolean(options.unique) &&
        JSON.stringify(index.partialFilterExpression) === JSON.stringify(options.partialFilterExpression));
      if (!found) throw Object.assign(new Error(`Missing required index on ${model.collection.name}; run the reviewed offline index setup before startup`), {
        code: 'REQUIRED_INDEX_MISSING', collection: model.collection.name,
        indexKey: key, unique: Boolean(options.unique), partialFilterExpression: options.partialFilterExpression,
      });
    }
  }
}
