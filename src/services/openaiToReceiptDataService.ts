import { reconcileReceiptOcr } from "../utils/receiptOcrEvidence";
import { buildReceiptExtractionPrompt } from "../prompts/legacyReceiptTextPrompt";
import { validateVatBreakdown, vatTotal } from "../utils/vatBreakdown";
import OpenAI from "openai";
import { traceOpenAiCall, tracedOpenAiFetch } from "../utils/openAiTelemetry";
import { ReceiptData } from "../types/receiptTypes";
import { parseCurrency, parsePercent } from "../utils/parserHelpers";
import { withCalculatedVatRate } from '../utils/calculatedVatRate';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, fetch: tracedOpenAiFetch });
const openAiModel = process.env.OPENAI_MODEL || "gpt-4o-mini";

function toNullableString(value: unknown): string | null {
  if (value === null || typeof value === "undefined") return null;
  const normalized = String(value).trim();
  return normalized ? normalized : null;
}

export async function extractReceiptWithOpenAI(lines: string[], context: { jobId?: string; fileId?: string; signal?: AbortSignal; rawOutput?: string; onRawOutput?: (output: string) => Promise<void>; onStage?: (stage: string) => Promise<void> } = {}): Promise<ReceiptData> {

  const prompt = buildReceiptExtractionPrompt(lines);


  let output = context.rawOutput;
  if (output === undefined) {
    const completion = await traceOpenAiCall({
      api: "responses", model: openAiModel, lines, prompt, ...context,
    }, () => openai.responses.create({
      model: openAiModel,
      input: prompt
    }, { signal: context.signal }));

    output = completion.output_text;
    await context.onRawOutput?.(output);
  }
  await context.onStage?.('PARSING_MAPPING');
  let raw = output.trim();

  // JSON olmayan kısımları temizle
  raw = raw.replace(/```json|```/g, "").trim();

  let ai: any;
  try {
    ai = JSON.parse(raw);
  } catch (e) {
    console.error(JSON.stringify({ event: "openai.invalid_json", jobId: context.jobId }));
    throw Object.assign(e as Error, { permanent: true, code: 'JSON_PARSE_ERROR' });
  }

  if (!ai || typeof ai !== 'object' || Array.isArray(ai)) throw Object.assign(new Error('Invalid receipt JSON object'), { permanent: true, code: 'INVALID_AI_DATA' });
  let vatBreakdown;
  try { vatBreakdown = validateVatBreakdown(ai.vatBreakdown ?? []); }
  catch { throw Object.assign(new Error('Invalid VAT details in model output'), { permanent: true, code: 'VAT_INCONSISTENT' }); }
  const result: ReceiptData = {
    vatBreakdown,
    businessName: toNullableString(ai.firmaAd),
    businessTaxNo: toNullableString(ai.firmaVN),
    transactionDate: toNullableString(ai.islemTarihi),
    receiptNumber: toNullableString(ai.fisNo),
    products: [],
    kdvAmount: ai.kdv != null ? parseCurrency(ai.kdv) : (vatBreakdown.length ? vatTotal(vatBreakdown) : null),
    totalAmount: ai.tutar ? parseCurrency(ai.tutar) : null,
    transactionType: ai.islemTuru
      ? { type: toNullableString(ai.islemTuru) ?? "DİĞER", kdvRate: parsePercent(ai.kdvOran) }
      : null,
    paymentType: toNullableString(ai.odemeTuru),
  };
  const reconciled = reconcileReceiptOcr(result, lines);
  return withCalculatedVatRate(reconciled);
}
