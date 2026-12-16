# GPT-6 Luna Vision geçişi

Branch: `feature/gpt-6-luna-vision`. Yeni analiz: S3 → Vision → şemalı JSON → backend doğrulaması → mevcut kayıt/kota/export.

v8 (IMG_7006): Satıcı VKN/TCKN isteğe bağlıdır. Eksik veya biçimi geçersiz değer null olur; tax kimliği tek başına kullanıcı kontrolü gerektirmez. Tarihsel `invalid_business_tax_number` yeni finansal doğrulama/anomali kontrollerinde engelleyici değildir. Diğer/bilinmeyen uyarılar korunur. Bu örneğin %1, 495.00 toplam, 4.90 KDV kombinasyonu VKN null iken doğrulanır; sadece toplamdan hesaplanmış ama basılı oranı doğrulanmamış etkin oran uyarıları topluca kaldırılmaz. Promptta VKN eksikliği için unreadable_fields/conflicting_values üretilmemesi açıklanır. Geçerli 10/11 haneli değerler ve baştaki sıfırlar korunur; checksum veya yasal kimlik doğrulaması eklenmemiştir. Model ve finansal uyarı politikası `receiptValidationPolicy.ts` içinde ortaklaştırılır.

v7 (IMG_7007): Bütün basılı KDV oranlarının okunabilirliği `printedVatRates`/`vatRatesComplete` ile ürün tutarları tamlığından ayrılır. Tek %20 oranlı indirimli fişin 1516.79 brüt / 252.80 KDV toplamı, ürünlerin indirim sonrası tutarları tek tek bulunmadan doğrulanır; kırılım [{vatRate:20,vatAmount:252.8}] olur. İlgili uyarı giderilir; başka sorun yoksa review istenmez. Basılı oran yerine sadece toplamdan hesaplanmış etkin oran otomatik onay kanıtı sayılmamaya devam eder. Önceden hesaplanan orana uyarı üretme, model bütün oranları açıkça doğruladığında bu yolu engellemez.

Oran eksikliği, çoklu oran, toplam uyuşmazlığı, oran listesi/ürün çelişkisi ve ayrı basılı özetle çelişki negatif testlerde korunur. QUICK worker testi kayıt ve otomatik export adımına `needsReview=false` ile ilerler. İlgili 5 paket / 125 test, production TypeScript build ve whitespace kontrolü geçti. Görseldeki değerler elle incelendi; gerçek Luna/S3/Excel çağrısı yapılmadı. Bu değişiklik yeni sürümle işlenen taramalarda geçerlidir; kayıtlı tamamlanmış eski Job/Receipt geçmişine DB müdahalesi yapılmadı.

v6 ürün/özet ayrımı: Model `vatRows[].source` ve `itemRowsComplete` verir. Ürün tutarları tek tek okunur; oran gruplama ve KDV hesabı `src/utils/receiptItemVat.ts` içinde yapılır. Ürün brüt toplamı ve basılı toplam KDV ayrı ayrı doğrulanır. Eksik/indirimli/iade etkisi belirsiz ürün kanıtı onaylanmaz; genel KDV hiçbir ürün satırının KDV'si sayılmaz. Bu daha ayrıntılı yanıt için çıktı token üst sınırı 8192'dir; ücret gerçek kullanımdan hesaplanır. Şema değiştiğinden eski sürümlerin checkpoint'leri v6 olarak yorumlanmaz; yeni tarama gerekir.

IMG_6978 regresyonu: %1 / 1200.00 ve %10 / 142.93 ürün brütlerinden 11.88 ve 12.99 KDV üretilir; toplam 24.87 ve brüt 1342.93 doğrulanır. Ürün satırına model yanlışlıkla 24.87 KDV yazsa bile bu alan kullanılmaz. Eksik ürün, yanlış toplam/KDV, kırpılma/çelişki, aynı oranda tekrar eden ürünler ve ayrı basılı özetle çelişki de test edilir. İlgili 5 paket / 108 test ve TypeScript build geçti. Örnek elle okunan tutarlar ve mock model çıktısıyla sınandı; canlı Luna doğruluğu bu testlerle kanıtlanmaz.

v5: Bilgi fişleri artık genel `not_receipt` sınıfından ayrı `information_slip` olarak çıkarılır. Frontend `discarded=true` veya `discardReason=INFORMATION_SLIP` ile belgeyi inceleme adımı açmadan eler. Kalıcı Job `REJECTED`, `needsReview=false`, `DONE` olarak biter; iş akışı başarılı sınıflandırma olarak tamamlanır, hata/retry değildir. Mali kayıt, kota düşümü ve export yapılmaz. Model yanıtına yanlışlıkla eklenen mali alanlar bu sınıfta atılır. Önceki v4 Job'ları yalnızca `not_receipt` bildirdiğinden eski kayıttan bilgi fişi sonucu otomatik varsayılmaz; v5 için yeni tarama gerekir. Backend frontend kodunu değiştirmez; tüketim sözleşmesi QUICK_SCAN_API_CONTRACT.md içinde yer alır.

## Uygulanan davranış

- `src/services/receiptVisionService.ts`: Responses API, varsayılan `gpt-6-luna`, `OPENAI_VISION_MODEL` override. Eski `OPENAI_MODEL` bu yolu değiştirmez.
- `src/prompts/receiptExtractionPrompt.ts`: Türkçe Vision promptu; `RECEIPT_PROMPT_VERSION=vision-v8`. Prompt veya şema semantiği değiştiğinde sürüm artırılmalıdır.
- v2, kullanıcı taslağındaki ÖKC/e-Arşiv/e-Fatura ayrımını, satıcı/alıcı VKN ve fiş/fatura numarası kurallarını içerir. Şemadaki `firmaAd` ve ödeme enum'ları korunur; yemek kartı açıkça `Diğer` olur. Ondalıklı KDV oranları korunur. Hesaplama yasağıyla çelişen ürün grubu toplama kaldırılmıştır; oran bazlı basılı özet yoksa genel olarak review gerekir. v3 istisnası: Mali belgenin bütün ürünleri ve indirimleri okunuyor, hepsinde aynı açık oran var ve genel TOPKDV basılıysa bu tutar hesap yapılmadan tek orana atanabilir. Genel toplam brüt/matrah alanlarına kopyalanmaz. Yeni belge tipleri benchmark setine eklenmelidir.
- `src/services/receiptVisionSchema.ts`: katı JSON şeması, nullable alanlar, enum'lar, basılı KDV/brüt/matrah ayrımı ve backend hesabı. Mali fiş/POS ayrımı, okunamayan veriyi uydurmama ve çoklu bağımsız fişi reddetme promptta tanımlıdır.
- JPEG/PNG byte imzası kontrolü; boş görsel ve 10 MB üzeri reddedilir. Frontend crop/resize sorumluluğu devam eder. Backend görseli yeniden ölçeklemez. `detail=high` kullanılır; Luna hesabında bu ayar ve uzun/silik fiş kalitesi canlı testte doğrulanmalıdır.
- `reasoning.effort=low`, `max_output_tokens=8192`, timeout 90 saniye, SDK retry=0. İşçi mevcut sınırlı retry/backoff ve lease heartbeat ile devam eder. Ret, eksik/boş yanıt ve şema hataları ayrı kalıcı hata kodlarıdır; kör model retry yapılmaz.
- `store=false`, Standard servis katmanı. Görsel base64 olarak mevcut GET buffer'ından gönderilir; imzalı URL üretilmez. Telemetry görsel içeriğini, OCR metnini veya prompt içeriğini kaydetmez; boyut, prompt sürümü, token, süre ve tahmini maliyet kaydedilir.
- Luna standart fiyatları 2026-12-12 doğrulamasıyla input $0.10 / cached input $0.01 / output $0.50 (milyon token başına). API'nin döndürdüğü input token sayısı görseli zaten içerir; tekrar görsel katsayısı uygulanmaz. Bölgesel ücretler, başarısız çağrılardan dönmeyen kullanım veya farklı model snapshot'ları için tahmin eksik olabilir.

## Checkpoint ve uyumluluk

Ham yanıt `openAiOutput` ve `extractionVersion=vision-v8:<model>` aynı fencing koşullu DB yazımında saklanır. Parse sırasında process kapanırsa aynı yanıt tekrar okunur; S3/API tekrarlanmaz. Eski sürümden gelen checkpoint yeni sürümle parse edilmez; `CHECKPOINT_VERSION` terminal hatası verir. Sürüm yükseltmeden önce bekleyen işleri bitirin veya eski sürüm parser'ı için açık uyumluluk ekleyin.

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

## IMG_6982: tek oran ve tam response

Görselde tek mali ürün satırında %1, TOPKDV 48,12 ve TOPLAM 4.860,00 okunuyor. Önceki prompt yalnızca ürün satırı bulunan fişlerde vatRows'u boş bırakabildiğinden KDV oranı kaybolabiliyordu. v3 yukarıdaki tek oran istisnasını ekler. Tutarı okunamayan satırın oranı da transactionType.kdvRate içinde korunur; birden fazla basılı oran varsa tek oran null kalır. Eksik kanıt ve çelişki review gerektirmeye devam eder.

v4 ayrıca oran eksikken toplam ve KDV'den etkin oran hesaplar: `48.12 / (4860 - 48.12) * 100 ≈ 1`. Kaynak `vatRateSource=calculated` olur. Ortak yardımcı Vision, eski metin parser'ı ve tarama response'larında kullanılır; basılı oran ve çoklu kırılım korunur. Tutar/rate doğrulaması, yapılandırılmış oran eşleştirmesi, kuruş toleransı ve belirsiz eşleşme regresyonları kapsanır. Modelin hesap yapma yasağı devam eder; bu hesap yalnızca backend'dedir. `vat_rate_calculated` uyarısı otomatik onayı engeller; hesap basılı oran kanıtı veya tek oranlı fiş garantisi değildir.

Job detay, Job receipt ve senkron upload cevaplarında ReceiptData alanlarının tamamı döner: businessName, businessTaxNo, transactionDate, receiptNumber, products, kdvAmount, totalAmount, transactionType, paymentType, vatBreakdown, extractionWarnings. transactionType nesnesi type ve kdvRate alanlarını her zaman içerir; bilinmeyen değerler null, boş listeler [] olur. Tek oran vatBreakdown'da güvenle biliniyorsa eksik eski response oranı da doldurulur; kısmen çözülen çok oranlı fiş tek oran gibi gösterilmez. Job listesi mevcut tasarım gereği receipt payload'ını içermez; henüz sonuçlanmamış işte receipt=null kalır.

Görsel yerel HEIC dönüşümüyle incelendi; orijinal dosya değiştirilmedi ve canlı OpenAI çağrısı yapılmadı. Bu örnekteki regresyon elle okunan tutar/oran ve mock model yanıtını sınar; canlı Vision başarımını kanıtlamaz. İlgili Vision/response/Job/upload/mapper/worker turunda 67 test ve TypeScript build geçti. Yeni promptun denenmesi için yeni tarama gerekir; önceden tamamlanmış boş KDV kırılımı görsele bakılmadan yeniden oluşturulmaz.
