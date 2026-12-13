import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { extractReceiptFromImage, receiptImageMime, RECEIPT_VISION_MODEL } from '../services/receiptVisionService';
import { RECEIPT_PROMPT_VERSION } from '../prompts/receiptExtractionPrompt';
import { usageMetrics } from '../utils/openAiUsageLogger';
import { processingFields } from '../services/receiptStatus';
import { mapReceiptDataToReceiptModel } from '../utils/receiptMapper';

// Local manifest and images only. No receipts, database records or Excel files are written.
const expectedSchema = z.object({
  businessName: z.string().nullable(), businessTaxNo: z.string().nullable(), receiptNumber: z.string().nullable(),
  transactionDate: z.string().nullable(), totalAmount: z.number().nullable(), kdvAmount: z.number().nullable(),
  paymentType: z.string().nullable(), transactionType: z.object({ type: z.string(), kdvRate: z.number().nullable() }).nullable(),
  vatBreakdown: z.array(z.object({ vatRate: z.number(), vatAmount: z.number() })),
});
const manifestSchema = z.array(z.object({ id: z.string(), image: z.string(), expected: expectedSchema,
  // Manually supplied labels determine whether automatic export would be safe.
  expectedReview: z.boolean(),
})).min(1);

async function main() {
  const args = process.argv.slice(2);
  const manifestPath = args.find(arg => !arg.startsWith('--'));
  if (!manifestPath || args.some(arg => arg.startsWith('--') && !['--run-live'].includes(arg)))
    throw new Error('Usage: npx ts-node src/scripts/benchmarkReceiptVision.ts manifest.json [--run-live]');
  const manifest = manifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
  if (new Set(manifest.map(item => item.id)).size !== manifest.length) throw new Error('Duplicate fixture IDs');
  // Validate all local files before allowing any billable requests.
  const paths = manifest.map(item => resolve(dirname(resolve(manifestPath)), item.image));
  for (const path of paths) receiptImageMime(await readFile(path));
  if (!args.includes('--run-live')) {
    console.log(JSON.stringify({ mode: 'dry-run', images: manifest.length, model: RECEIPT_VISION_MODEL,
      promptVersion: RECEIPT_PROMPT_VERSION, message: 'Validated; no API calls. Add --run-live for paid image processing.' }));
    return;
  }
  let failures = 0, reviewed = 0, unsafeAutomatic = 0, correct = 0, comparisons = 0, exactReceipts = 0;
  let estimatedCostUsd = 0, unpricedCalls = 0;
  const durations: number[] = [];
  const fields: Record<string, { correct: number; total: number }> = {};
  for (let i = 0; i < manifest.length; i++) {
    const item = manifest[i];
    const started = Date.now();
    try {
      const result = await extractReceiptFromImage(await readFile(paths[i]), { fileId: item.id,
        onUsage: (model, usage) => {
          const metrics = usageMetrics(model, usage);
          if (metrics.estimatedCostUsd === null) unpricedCalls++;
          else estimatedCostUsd += metrics.estimatedCostUsd;
        },
      });
      const needsReview = processingFields(mapReceiptDataToReceiptModel(result, 'benchmark', '', '')).processingStatus !== 'COMPLETED';
      if (needsReview) reviewed++;
      let exact = true;
      for (const key of Object.keys(item.expected) as (keyof typeof item.expected)[]) {
        const canonical = (value: unknown) => JSON.stringify(Array.isArray(value)
          ? [...value].sort((a, b) => a.vatRate - b.vatRate) : value);
        const equal = canonical(result[key]) === canonical(item.expected[key]);
        fields[key] ??= { correct: 0, total: 0 };
        fields[key].total++; comparisons++;
        if (equal) { fields[key].correct++; correct++; } else exact = false;
      }
      if (exact) exactReceipts++;
      if (!needsReview && (item.expectedReview || !exact)) unsafeAutomatic++;
    } catch { failures++; }
    durations.push(Date.now() - started);
  }
  durations.sort((a, b) => a - b);
  const percentile = (p: number) => durations[Math.max(0, Math.ceil(durations.length * p) - 1)];
  console.log(JSON.stringify({ event: 'receipt.vision_benchmark', model: RECEIPT_VISION_MODEL,
    promptVersion: RECEIPT_PROMPT_VERSION, images: manifest.length, failures, reviewed, unsafeAutomatic,
    exactReceipts, comparedFields: comparisons, correctFields: correct, fields,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), estimatedCostUsd, unpricedCalls,
    // API calls that fail before returning usage may still incur provider charges.
    costComplete: failures === 0 && unpricedCalls === 0,
  }));
  if (failures || unsafeAutomatic) process.exitCode = 1;
}

main().catch(() => {
  console.error('Benchmark failed: check arguments, manifest, image files and API configuration.');
  process.exitCode = 1;
});
