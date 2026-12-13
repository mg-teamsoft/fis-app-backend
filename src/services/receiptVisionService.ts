import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { buildReceiptVisionPrompt, RECEIPT_PROMPT_VERSION } from '../prompts/receiptExtractionPrompt';
import { traceOpenAiCall, tracedOpenAiFetch } from '../utils/openAiTelemetry';
import { mapVisionReceipt, receiptVisionSchema } from './receiptVisionSchema';

let openai: OpenAI | undefined;
function client() {
  return openai ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY, fetch: tracedOpenAiFetch,
    maxRetries: 0, timeout: 90_000 });
}
export const RECEIPT_VISION_MODEL = process.env.OPENAI_VISION_MODEL || 'gpt-6-luna';
export const RECEIPT_VISION_VERSION = `${RECEIPT_PROMPT_VERSION}:${RECEIPT_VISION_MODEL}`;

function failure(code: string, message: string, permanent = true) {
  return Object.assign(new Error(message), { code, permanent });
}

export function receiptImageMime(bytes: Uint8Array): 'image/jpeg' | 'image/png' {
  const b = Buffer.from(bytes);
  if (!b.length || b.length > 10 * 1024 * 1024) throw failure('INVALID_IMAGE', 'Expected an image up to 10 MB');
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  throw failure('INVALID_IMAGE', 'Expected JPEG or PNG image bytes');
}

export async function extractReceiptFromImage(bytes: Uint8Array | undefined, context: {
  jobId?: string; fileId?: string; signal?: AbortSignal; rawOutput?: string;
  onRawOutput?: (output: string) => Promise<void>; onStage?: (stage: string) => Promise<void>;
  onUsage?: (model: string, usage: unknown) => void;
} = {}) {
  const prompt = buildReceiptVisionPrompt();
  let output = context.rawOutput;
  if (output === undefined) {
    if (!bytes) throw failure('INVALID_IMAGE', 'Image bytes are required');
    const mime = receiptImageMime(bytes);
    const completion = await traceOpenAiCall({ api: 'responses', model: RECEIPT_VISION_MODEL, prompt,
      jobId: context.jobId, fileId: context.fileId, imageBytes: bytes.byteLength,
      promptVersion: RECEIPT_PROMPT_VERSION, imageDetail: 'high',
    }, () => client().responses.create({
      model: RECEIPT_VISION_MODEL, store: false, service_tier: 'default',
      reasoning: { effort: 'low' }, max_output_tokens: 4096,
      instructions: prompt,
      input: [{ role: 'user', content: [{ type: 'input_image', detail: 'high',
        image_url: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}` }] }],
      text: { format: zodTextFormat(receiptVisionSchema, 'receipt_extraction') },
    }, { signal: context.signal }));
    context.onUsage?.(completion.model, completion.usage);
    if (completion.output?.some(item => item.type === 'message' && item.content.some(c => c.type === 'refusal')))
      throw failure('VISION_REFUSAL', 'Model refused receipt extraction');
    if (completion.status !== 'completed')
      throw failure('VISION_INCOMPLETE', 'Receipt extraction did not complete');
    output = completion.output_text;
    if (!output?.trim()) throw failure('VISION_EMPTY_OUTPUT', 'Model returned no receipt data');
    await context.onRawOutput?.(output);
  }
  await context.onStage?.('PARSING_MAPPING');
  let data: unknown;
  try { data = JSON.parse(output); }
  catch { throw failure('JSON_PARSE_ERROR', 'Invalid receipt JSON'); }
  const parsed = receiptVisionSchema.safeParse(data);
  if (!parsed.success) throw failure('INVALID_AI_DATA', 'Receipt output does not match the schema');
  return mapVisionReceipt(parsed.data);
}
