# FIS_APP

Backend for the receipt OCR pipeline. It presigns uploads to S3, runs OCR + parsing, tracks async jobs, and writes per-user Excel workbooks.

## What It Does
- Presigned S3 upload flow with duplicate detection via `sha256`
- Durable receipt job runner (S3 → GPT-6 Luna Vision → structured JSON → validation) with status tracking in MongoDB
- Manual Excel append endpoint (per-user workbook stored in S3)
- Auth + email verification; most routes are JWT-protected
- Swagger UI available at `http://localhost:3000/api-docs`

## Folder Structure

```
FIS_APP/
├── dist/             # Compiled JS output
├── output/           # Generated Excel files
├── src/
│   ├── configs/      # Configuration files
│   ├── model/        # Request/response models
│   ├── routes/       # API endpoints
│   ├── scripts/      # Python OCR script
│   ├── services/     # Business logic
│   ├── types/        # Type definitions
│   ├── utils/        # Utility functions
│   ├── app.ts        # Express app entry
│   └── index.ts      # Server bootstrap
├── uploads/          # Uploaded image files
├── package.json      # Project metadata
└── tsconfig.json     # TypeScript config
```

## Requirements
- Node.js 18+
- MongoDB (set `MONGODB_URI` and optionally `MONGODB_DB`)
- AWS S3 credentials (`S3_BUCKET`, `AWS_REGION`, `S3_UPLOAD_PREFIX`)
- JWT secret/keys (`JWT_SECRET` or `JWT_PUBLIC_KEY`/`JWT_JWKS_URL`)
- OpenAI API access to `gpt-6-luna` (override with `OPENAI_VISION_MODEL`); Python/Textract are not used by the active upload paths

## Local Run
1. Copy `.env.example` if present (or create `.env`) and set at least:  
   `PORT=3000`, `MONGODB_URI=mongodb://localhost:27017/fis`, `S3_BUCKET=...`, `JWT_SECRET=...`, `FRONTEND_URL=...`
2. Install deps: `npm install`
3. Start dev server: `npm run dev` (or `npm run start` after `npm run build`)
4. Swagger UI: `http://localhost:3000/api-docs` (API base path is `/api`)

Docker Compose is available for Mongo + API: `docker-compose up -d --build`. Use the Makefile shortcuts (`make up`, `make down`, `make logs`, etc.) if you prefer.

## API Quickstart (JWT required unless noted)
Base URL: `http://localhost:3000/api`

1. Authenticate: `POST /auth/login` to get a Bearer token (register via `POST /auth/register` during development).
2. Presign upload: `POST /file/init` with `{ sha256, contentType, filename }` → returns `key`, `presignedUrl`, and required headers. Upload the file directly to S3 using that URL.
3. (Optional) Confirm object: `POST /file/confirm` with `{ key }` to verify metadata.
4. Start OCR job: `POST /upload/by-key` with `{ key, mime }` → returns `jobId` (requires verified email).
5. Poll status: `GET /job/{jobId}` or `GET /job/{jobId}/receipt` until `status` becomes `done`.
6. Save to Excel: `POST /excel/write` with `receiptJson` to append to the user's workbook; fetch presigned download via `GET /excel/files/{id}/presign`.
7. Synchronous fallback: `POST /image/upload` (multipart `receipts[]`) runs OCR immediately and returns parsed data in the response body.

Troubleshooting tips:
- Ensure your JWT uses the same issuer/audience configured in env.
- `/upload/by-key` returns 403 until the user verifies email via the link sent on registration.
- Missing `S3_BUCKET` or `MONGODB_URI` will make the server exit during startup.

## OpenAI Usage Logger

Both OpenAI extraction services write one `openai.usage` JSON record per completed
or failed SDK call to stdout and `logs/openai/usage-YYYY-MM-DD.jsonl`.
Set `OPENAI_USAGE_LOG_DIR` to change the directory and
`OPENAI_USAGE_LOG_TIMEZONE` to change the daily rotation timezone (default:
`Europe/Istanbul`). `timestamp` is ISO 8601 UTC. In containers, mount this log
directory on a persistent volume if files must survive container replacement.

Records include `endpoint`, `method`, `requestId` (the user HTTP request, also
returned as `X-Request-ID`), `callId`, `callNumber`, `jobId`/`fileId`, `model`,
`inputTokens`, `outputTokens`, `cachedInputTokens`, `totalTokens`,
`estimatedCostUsd`, `openaiRequestId`, `attempts`, `durationMs`, and `status`.
Request bodies and OCR text are not copied into these usage records. Background
work inherits the initiating request's context even after the HTTP response.
Calls made outside an HTTP context have a generated request ID and null endpoint.

Luna Vision uses standard token rates of $0.10 input, $0.01 cached input and $0.50 output per million tokens, verified 2026-12-12. Image tokens are included in returned input usage. Legacy cost estimates use standard text API rates for `gpt-4o-mini` and its `2024-07-18` snapshot:
$0.15 input, $0.075 cached input, $0.60 output per million tokens, verified
2026-09-10 at https://developers.openai.com/api/docs/models/gpt-4o-mini.
The applied rates are included in each record. Update the rate table in
`src/utils/openAiUsageLogger.ts` when pricing changes or models are added.
Unknown models or missing usage produce null cost, never a fabricated zero.
Cost estimates cover returned usage only, not unreported retry usage or an
account-specific invoice. SDK retries increase `attempts`, not `callNumber`.
File write errors emit `openai.usage_write_failed` without failing extraction;
stdout remains available. On the first write each local day (and the first write
following a process restart), the logger deletes its own dated JSONL files older
than 30 days. The cutoff day is retained in full. Cleanup only targets regular
`usage-YYYY-MM-DD.jsonl` files in the configured directory; other files and
symlinks are left untouched. If there are no new writes, cleanup waits until the
next write. Cleanup failures are logged and retried the next day or restart.
This retention does not manage Docker/stdout log storage.

### Receipt job processing

`POST /upload/by-key` queues the S3 key. Each job downloads the frontend-prepared
JPEG/PNG, sends its bytes directly to GPT-6 Luna Vision, validates structured JSON, and checks
the resulting receipt for anomalies. The job path does not use local OCR or temporary
files. The direct `/image/upload` endpoint uses the same Vision service with temporary upload files.

Set `JOB_CONCURRENCY` to a positive integer (default: `2`) for the MongoDB-coordinated global job limit, including S3 downloads. `JOB_USER_CONCURRENCY` bounds each user. Durable leases, heartbeat, retry and expired-lease recovery coordinate multiple replicas; see `QUICK_SCAN_API_CONTRACT.md`.

Completed jobs retain `status: "done"` and expose `needsReview`: `true` requires
manual review, `false` passed the anomaly check, and `null` means not yet checked
or a legacy job. Frontend consumers should check this field on job detail, list,
and receipt responses. Anomalies do not automatically trigger another AI call.

Structured `job.completed` / `job.failed` logs include `jobId`, `queueMs`, `s3Ms`,
`textractMs`, `openaiMs`, and `totalMs` for stages reached. Total time starts before
job creation and includes queue wait and S3 download; failure logs identify the
failed stage. Compare p50/p95 and receipt accuracy on the same sample set to assess
the speed improvement; a 50% reduction is not guaranteed.

### Receipt list filters and VAT

`GET /api/receipts/listReceiptListItems?year=2026&month=11` filters by the
receipt transaction date using UTC month boundaries. Both parameters are optional;
`year` alone selects the entire year. `month` (1–12) requires `year` (1000–9999).
Invalid parameters return HTTP 400. When `year` is supplied, the new date range
takes precedence over the legacy `transactionDate` filter. Existing business name,
receipt number, and customer access scope filters still apply.

Each list item includes `vatRate`, `vatAmount`, and
`vatBreakdown: [{ "vatRate": 20, "vatAmount": 100 }]`.
The breakdown contains stored VAT details, falling back to the legacy VAT pair
for older records. Missing VAT returns null scalar fields and an empty list.

### Çoklu KDV

Fiş modeli ve OCR `ReceiptData` sonucu opsiyonel `vatBreakdown` alanını destekler:

```json
{"vatAmount":31.25,"vatBreakdown":[{"vatRate":1,"vatAmount":1.25},{"vatRate":10,"vatAmount":10},{"vatRate":20,"vatAmount":20}]}
```

`vatAmount` (OCR'da `kdvAmount`) toplam KDV olarak korunur. Detaylar oran/tutar çiftlerinden oluşur; oranlar benzersiz, 0–100 arasında, tutarlar sıfır veya pozitif olmalıdır. Destek dinamik olduğundan liste üç oranla sınırlı değildir. Çok oranlı fişlerde eski `vatRate` alanı 0 olur; istemciler detay listesini kullanmalıdır. Detay yoksa eski kayıtlar bilinen oran ve tutardan okunur, veri göçü gerekmez.

Detay ve liste API yanıtları `vatBreakdown` içerir. Düzenleme ekranı, mevcut receipts router adresinde `PATCH /:id` isteğine `vatBreakdown` ve isteğe bağlı `vatAmount` gönderir. Toplam gönderilmezse dolu listenin toplamı kullanılır. Açıkça gönderilen toplam korunur. Bu uç nokta yalnızca oturum sahibinin fişini düzenler ve kota tüketmez. Bu depoda mobil/web ekran kaynakları bulunmadığından ekranların bu alana bağlanması istemci deposunda yapılmalıdır.

Excel çıktılarında mevcut kolonlar korunur, sona yapılandırılmış oranların KDV kolonları eklenir (varsayılan: `KDV %1`, `KDV %10`, `KDV %20`). İlgili oran bulunmuyorsa hücre 0 olur. Diğer oranlar toplam KDV içinde kalır. Önceden oluşturulmuş çalışma kitaplarındaki eski satırlar yeniden hesaplanmaz.


KDV oranları merkezi olarak `VAT_RATES` ortam değişkeniyle yönetilir:

```env
VAT_RATES=1,10,20
```

Örneğin `VAT_RATES=1,8,18,25` yapılıp servis yeniden başlatıldığında yeni Excel çıktıları, OCR yönergesi ve tek oran tamamlama işlemi bu oranları kullanır. Ayar yoksa varsayılan `1,10,20` kullanılır. Oranlar virgülle ayrılır; ondalık oran için nokta kullanılır (`2.5`). Hatalı/boş ayar servis başlangıcında reddedilir; tekrarlar temizlenir, oranlar sıralanır.

Ekranlar oran seçeneklerini oturum doğrulamalı `GET /api/receipts/vat-rates` üzerinden `{ "vatRates": [1,10,20] }` biçiminde alabilir. Eski fişlerdeki farklı oranlar kayıt ve düzenleme sırasında kabul edilmeye devam eder. Mevcut Excel dosyasına ekleme yapılırken eski oran kolonları yerinde kalır ve yeni oran kolonları sona eklenir; eski hücrelerin başlıkları değiştirilmez.

## Vision Only migration

New scans use `OPENAI_VISION_MODEL` (default `gpt-6-luna`), independently of legacy `OPENAI_MODEL`. The prompt is in `src/prompts/receiptExtractionPrompt.ts`. See [Vision migration and benchmark](VISION_MIGRATION.md) for checkpoint compatibility, validation, evaluation and rollout requirements.

### Temporary receipt PATCH diagnostics

Only `PATCH /api/receipts/:id` emits `receipt.patch.request` and `receipt.patch.response` debug events. They include request/response bodies, receipt ID, the existing HTTP request ID, status and duration. Duplicate-key responses also include structured Mongo `code`, `keyPattern` and `keyValue` when available. Headers are not collected; known secret fields and signed/image URLs are redacted. The business response is unchanged. These temporary logs are enabled by default for the current test; set `RECEIPT_PATCH_DEBUG_LOGS=false` (or `0`) to disable them.
