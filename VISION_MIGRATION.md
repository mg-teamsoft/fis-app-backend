# GPT-6 Luna Vision geçişi

Branch: `feature/gpt-6-luna-vision`. Yeni analiz: S3 → Vision → şemalı JSON → backend doğrulaması → mevcut kayıt/kota/export.

## Uygulanan davranış

- `src/services/receiptVisionService.ts`: Responses API, varsayılan `gpt-6-luna`, `OPENAI_VISION_MODEL` override. Eski `OPENAI_MODEL` bu yolu değiştirmez.
- `src/prompts/receiptExtractionPrompt.ts`: Türkçe Vision promptu; `RECEIPT_PROMPT_VERSION=vision-v2`. Prompt veya şema semantiği değiştiğinde sürüm artırılmalıdır.
- v2, kullanıcı taslağındaki ÖKC/e-Arşiv/e-Fatura ayrımını, satıcı/alıcı VKN ve fiş/fatura numarası kurallarını içerir. Şemadaki `firmaAd` ve ödeme enum'ları korunur; yemek kartı açıkça `Diğer` olur. Ondalıklı KDV oranları korunur. Hesaplama yasağıyla çelişen ürün grubu toplama kaldırılmıştır; oran bazlı basılı özet yoksa review gerekir. Yeni belge tipleri benchmark setine eklenmelidir.
- `src/services/receiptVisionSchema.ts`: katı JSON şeması, nullable alanlar, enum'lar, basılı KDV/brüt/matrah ayrımı ve backend hesabı. Mali fiş/POS ayrımı, okunamayan veriyi uydurmama ve çoklu bağımsız fişi reddetme promptta tanımlıdır.
- JPEG/PNG byte imzası kontrolü; boş görsel ve 10 MB üzeri reddedilir. Frontend crop/resize sorumluluğu devam eder. Backend görseli yeniden ölçeklemez. `detail=high` kullanılır; Luna hesabında bu ayar ve uzun/silik fiş kalitesi canlı testte doğrulanmalıdır.
- `reasoning.effort=low`, `max_output_tokens=4096`, timeout 90 saniye, SDK retry=0. İşçi mevcut sınırlı retry/backoff ve lease heartbeat ile devam eder. Ret, eksik/boş yanıt ve şema hataları ayrı kalıcı hata kodlarıdır; kör model retry yapılmaz.
- `store=false`, Standard servis katmanı. Görsel base64 olarak mevcut GET buffer'ından gönderilir; imzalı URL üretilmez. Telemetry görsel içeriğini, OCR metnini veya prompt içeriğini kaydetmez; boyut, prompt sürümü, token, süre ve tahmini maliyet kaydedilir.
- Luna standart fiyatları 2026-12-12 doğrulamasıyla input $0.10 / cached input $0.01 / output $0.50 (milyon token başına). API'nin döndürdüğü input token sayısı görseli zaten içerir; tekrar görsel katsayısı uygulanmaz. Bölgesel ücretler, başarısız çağrılardan dönmeyen kullanım veya farklı model snapshot'ları için tahmin eksik olabilir.

## Checkpoint ve uyumluluk

Ham yanıt `openAiOutput` ve `extractionVersion=vision-v2:<model>` aynı fencing koşullu DB yazımında saklanır. Parse sırasında process kapanırsa aynı yanıt tekrar okunur; S3/API tekrarlanmaz. Eski sürümden gelen checkpoint yeni sürümle parse edilmez; `CHECKPOINT_VERSION` terminal hatası verir. Sürüm yükseltmeden önce bekleyen işleri bitirin veya eski sürüm parser'ı için açık uyumluluk ekleyin.

Sürümsüz eski `openAiOutput`, `openaiToReceiptDataService.ts` ve eski prompt/parser sözleşmesi ile API çağrısı olmadan parse edilir. Eski `ocrLines` tek başına varsa görsel Vision'a gönderilir; `imageETag` ve `If-Match` koruması devam eder. Parse edilmiş `receipt` varsa yeni analiz yapılmaz. Eski OCR alanları, servisleri ve paketleri benchmark/rollout tamamlanana kadar silinmedi; aktif upload yolları Textract/Python çağırmaz.

ReceiptData/public Job formatı, STANDARD/QUICK farkı, idempotency, kota ledger'ı, workbook kilidi ve export durumları korunur. Yeni analiz aşaması `VISION`'dır. KDV/model uyarıları `REVIEW_REQUIRED` üzerinden otomatik aktarımı engeller; kullanıcı adına review onayı verilmez. Modelin döndürdüğü kanıt ikinci bir bağımsız OCR kanıtı değildir; tutarlı fakat yanlış okuma hâlâ mümkündür.

Eski senkron `/image/upload`, aynı servisi kullanır. Tek fotoğraf `response` formatını korur; çoklu fotoğrafta bütün sonuçlar `responses` dizisine eklenir. En fazla 10 dosya, dosya başına 10 MB; dosyalar sırayla işlenir ve hata/başarı sonrası temizlenir. Desteklenmeyen görsel 400, dosya boyutu sınırı 413, dosya sayısı sınırı 400; servis hatası 502 ile genel mesaj döner. Bu yol global/user Job rezervasyonuna katılmaz; kalıcı mobil yükleme için `/upload/by-key` kullanılır. Sonraki fotoğrafta hata olursa önceki başarılı sonuçlar HTTP cevabında dönmez; hiçbir Receipt/export oluşturulmaz.

## Karşılaştırma seti ve benchmark

Repository'de doğrulanmış görsel/etiket seti yoktur; mevcut OCR metni fixture'ı gerçek Vision başarımı ölçmez. Önerilen 100–200 örnekte tek/çok/sıfır/eski oran KDV, farklı satıcılar, POS eki, kesik/silik/döndürülmüş/uzun fiş ve fiş olmayan görseller bulunmalı. Etiketler modelden bağımsız elle doğrulanmalı; prompt geliştirme ve son değerlendirme için ayrı setler tutulmalı.

Manifest yerel JSON dizisidir; görsel yolları manifest konumuna göre çözülür. Aşağıdaki etiket yalnızca format örneğidir; gerçek fiş etiketi değildir:

```json
[
  {
    "id": "receipt-001",
    "image": "images/receipt-001.jpg",
    "expectedReview": false,
    "expected": {
      "businessName": "Örnek Market",
      "businessTaxNo": null,
      "receiptNumber": "001",
      "transactionDate": "02.12.2026",
      "totalAmount": 120,
      "kdvAmount": 20,
      "paymentType": "Nakit",
      "transactionType": { "type": "ALIŞVERİŞ", "kdvRate": 20 },
      "vatBreakdown": [{ "vatRate": 20, "vatAmount": 20 }]
    }
  }
]
```

```bash
# Manifest ve bütün dosyaları doğrular; API çağırmaz.
npx ts-node src/scripts/benchmarkReceiptVision.ts /path/to/manifest.json

# Ücretli çağrı yapar; görselleri OpenAI API'ye gönderir.
npx ts-node src/scripts/benchmarkReceiptVision.ts /path/to/manifest.json --run-live
```

Araç DB, Receipt veya Excel'e yazmaz. Çağrılar sıralıdır, otomatik retry yoktur. Kullanım günlükleri mevcut telemetry üzerinden yazılır. Son `receipt.vision_benchmark` olayı alan bazında doğruluk, tam eşleşen fiş sayısı, review ve potansiyel yanlış otomatik aktarım sayısı, p50/p95 ve tahmini maliyeti verir. Karşılaştırma tam alan eşitliğiyle muhafazakârdır; eşdeğer satıcı adlarını farklı sayabilir. Başarısız API çağrısı veya fiyatı bilinmeyen model varsa maliyet tam kabul edilmez. Bu araç gerçek export başlatmaz; `unsafeAutomatic` mevcut doğrulama kapısının yanlış etiketi geçirme potansiyelidir.

Aynı etiket setinde önceki Textract + OpenAI akışının ölçümlerini de saklayıp karşılaştırın. Kabul koşulları: kritik toplam/KDV/tarih/fiş no doğruluğunda gerileme olmaması, yanlış otomatik aktarımların artmaması; review ve retry oranlarıyla birlikte başarıyla işlenen fiş başına maliyet ve p95'in değerlendirilmesi. Model hesabı erişimi, `detail=high` kabulü, gerçek uzun fişler, provider rate limit'leri ve eş zamanlı yük staging'de ayrıca doğrulanmalı.

## Doğrulama durumu

Bu değişiklikte canlı OpenAI/Textract/S3 çağrısı, production deployment veya migration yapılmadı. Başlangıç regresyon turu: 28 Jest paketi / 262 test geçti; localhost geçici standalone MongoDB üzerinde ayrıca 14 entegrasyon testi geçti. Son eklenen upload limitleri ve Vision telemetry kontrollerinin hedefli turunda 9 test daha geçti (önceki testlerin tekrarını da içerir). Production TypeScript build ve whitespace kontrolü geçti. Benchmark dry-run sentetik PNG ve manifest ile doğrulandı; API çağrısı yapılmadı.

```bash
npm test -- --runInBand --testPathIgnorePatterns=src/test/crc32.test.ts
QUICK_SCAN_TEST_MONGO=mongodb://127.0.0.1:27219 npm test -- --runInBand src/services/quickScan.integration.test.ts
npm run build
```

Yeni unit/API testleri: görsel byte girdisi, strict şema, nullable/enum kontrolleri, ret/eksik yanıt, KDV hesap/çelişki/uyarı, sıfır ve çoklu oran, checkpoint replay/fencing/sürüm, eski checkpoint, değişmiş S3 kaynağı, tek/çoklu senkron upload ve dosya temizliği. Gerçek model OCR doğruluğunu mock testler kanıtlamaz. Canlı benchmark tamamlanınca kullanılmayan Textract/Python paketleri ve deployment izinleri ayrıca temizlenebilir.

Resmi kaynaklar: [Luna model ve fiyat](https://developers.openai.com/api/docs/models/gpt-6-luna), [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [Vision](https://developers.openai.com/api/docs/guides/images-vision).
