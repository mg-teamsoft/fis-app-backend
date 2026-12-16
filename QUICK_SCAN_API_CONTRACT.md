# MyFişApp — Quick Scan V1 Backend API ve teslimat raporu

Bu belge uygulanmış kodu tanımlar. Mevcut belge ve API adları korunur. Dokümantasyon bu repository'de kök dizinde tutulduğu için bu dosya da aynı yerdedir. Yollar `/api` mount'u hariç verilmiştir; örneğin production isteği `/api/upload/by-key` olur. Kimlik doğrulama mevcut Bearer token mekanizmasıdır. Frontend bu repository'de değiştirilmemiştir.

## 0. Vision Only geçişi (feature/gpt-6-luna-vision)

v8 isteğe bağlı satıcı VKN: `businessTaxNo` zorunlu değildir. Okunamayan/eksik/geçersiz uzunluktaki VKN/TCKN null olur; bu tek başına extraction uyarısı, anomali veya validation hatası üretmez. Tarihsel `invalid_business_tax_number` uyarısı finansal doğrulamayı engellemez; diğer uyarılar engelleyici kalır. OCR/Vision, mapper, manuel kayıt/düzeltme ve ortak doğrulama bu politikayı kullanır. Görselde okunan %1, 495.00 toplam ve 4.90 KDV birbirini doğruluyorsa VKN bulunmaması otomatik tamamlamayı engellemez. Eski kayıtların kalıcı processing/error geçmişi kendiliğinden yeniden yazılmaz.

v7 tek oranlı indirim doğrulaması: Model, ürün tutarı tamlığından bağımsız `printedVatRates` ve `vatRatesComplete` alanlarını çıkarır. İndirim sonrası ürün tutarları tek tek belirlenemese de tüm mali ürün oranları açık ve aynıysa, nihai brüt toplam ile toplam KDV bu basılı oran üzerinden bir kuruş toleransla doğrulanır. Başarılıysa tek oranlı `vatBreakdown` oluşturulur, çözülen `vat_evidence_incomplete` kaldırılır ve oran yeniden hesaplanmış gibi uyarı üretilmez. Başka hata/uyarı yoksa `COMPLETED`, `needsReview=false` olur; QUICK otomatik export koşullarına normal şekilde devam eder. Birden fazla/eksik/belirsiz oran, basılı oran listesiyle çelişen ürün oranı, yanlış toplam/KDV veya ayrı basılı özetle çelişkide bu tamamlama kullanılmaz. Döviz/tevkifat/ek vergi gibi temsil edilemeyen durumlarda tamlık false olmalıdır. `cropped_receipt`, `unreadable_fields`, `conflicting_values` gibi diğer uyarılar silinmez. Bu alanlar modelin iç sözleşmesidir; frontend için yeni alan gerektirmez.

v6 ürün bazlı KDV: Modelin iç `vatRows` satırlarında `source=summary|item` ve kökte `itemRowsComplete` zorunludur. `summary` yalnızca ayrı basılı oran özetini, `item` ürünün açık oranı ve KDV dahil satır tutarını taşır. Ürün satırında modelin verdiği `vatAmount`/`netAmount` kullanılmaz; KDV backend'de oran bazında gruplanan brütlerden hesaplanır. Tüm ürünlerin okunmuş olması, indirim/iade gibi paylaştırılmamış etkilerin bulunmaması, ürün brütlerinin basılı genel toplamla ve hesaplanan KDV'nin basılı toplam KDV ile bir kuruş toleransta uyuşması gerekir. Ayrı özet yoksa bu doğrulama KDV kırılımını oluşturur ve yalnızca çözülen `vat_evidence_incomplete` uyarısını kaldırır; diğer uyarılar korunur. Basılı ayrı özet varsa ürün hesabıyla otomatik üzerine yazılmaz; çelişki review gerektirir. Eksik ürünler, bilinmeyen tutarlar, toplam uyumsuzluğu veya belirtilmeyen düzeltmelerde otomatik onay yapılmaz. Özet ve ürün aynı belgede varsa iki kez toplanmaz. Public ReceiptData formatı değişmez.

v5 bilgi fişi elemesi: Model `documentType=information_slip` döndürür. Job sonucu `status=done`, `queueState=DONE`, `processingStatus=REJECTED`, `needsReview=false`, `processingError=null`, `canRetry=false` olur. Liste/detay/receipt özetleri ve receipt payload'ı `documentType`, `discarded=true`, `discardReason=INFORMATION_SLIP` ve `discardMessage` alanlarını taşır. Frontend bu belgeyi tarama/inceleme akışından doğrudan çıkarmalıdır; kullanıcı kontrol ekranı açılmamalıdır. Job/idempotency kaydı korunur; mali Receipt oluşturulmaz, Receipt kotası düşülmez, Excel'e aktarılmaz. Senkron `/image/upload` sonucunda aynı eleme alanları `response` veya çoklu `responses` öğesindedir. `TÜR: E-ARŞİV FATURA` yazan fakat kendisi `BİLGİ FİŞİ / MALİ DEĞERİ YOKTUR` olan belge de bu sınıftır. Gerçek mali belgeye eşlik eden ek bilgi/POS slipi tek başına gerçek belgenin reddine neden olmamalıdır.

Frontend örneği:

```json
{
  "documentType": "information_slip",
  "discarded": true,
  "discardReason": "INFORMATION_SLIP",
  "discardMessage": "Bilgi fişi. Dijital e-Fatura/e-Arşiv belgesini kullanın.",
  "processingStatus": "REJECTED",
  "needsReview": false,
  "canRetry": false
}
```

Bu branch'te yeni analizler S3 → GPT-6 Luna Vision → şemalı JSON → backend doğrulaması akışını kullanır. Textract yeni analizlerde çağrılmaz. Prompt `src/prompts/receiptExtractionPrompt.ts`, sürümü `vision-v8`; şema ve KDV hesapları `src/services/receiptVisionSchema.ts` içindedir. Model `OPENAI_VISION_MODEL` ile seçilir, varsayılan `gpt-6-luna`; eski `OPENAI_MODEL` ayarı yeni görsel akışını değiştirmez. Responses API, `detail=high`, `reasoning.effort=low`, en fazla 8192 çıktı token'ı, 90 saniye timeout ve SDK retry=0 kullanılır. Kalıcı worker retry/backoff'u geçerlidir. Görsel ayrıntı seçimi ve model hesabı erişimi canlı örneklerle henüz doğrulanmamıştır.

Görsel byte imzası JPEG/PNG ve en fazla 10 MB olmalıdır. Bu kontrol STANDARD ve QUICK için ortaktır. Ham yanıt, model/prompt sürümünü taşıyan `extractionVersion` ile aynı atomik checkpoint yazımında saklanır. Uyumlu checkpoint'ten tekrar S3/API çağrısı yapılmadan devam edilir; farklı sürüm terminal `CHECKPOINT_VERSION` verir. Sürümsüz eski `openAiOutput`, eski metin parser'ı ve varsa eski `ocrLines` ile işlenir. Yalnızca OCR satırları kaydedilmiş eski iş görsel üzerinden Vision'a geçirilir; tamamlanmış `receipt` yeniden analiz edilmez. Eski alanlar ve parser bu uyumluluk için korunur.

KDV oranı ve basılı brüt/matrah/KDV ayrı alanlar olarak çıkarılır. Eksik KDV yalnızca açık oran bazlı brüt veya matrahtan backend'de hesaplanır; fiş toplamı her orana uygulanmaz. Toplam çelişkisi, eksik/tekrar oran veya model uyarısı `REVIEW_REQUIRED` yapar ve otomatik export'u engeller. Modelin verdiği kanıt bağımsız OCR doğrulaması değildir. Mali fiş olmayan veya birden fazla bağımsız mali fiş içeren görsellerden kaydedilebilir Receipt oluşturulmaz.

v4: Toplam ve toplam KDV biliniyor, oran/kırılım bilinmiyorsa backend etkin oranı `KDV / (Toplam - KDV) * 100` ile hesaplar. `transactionType.kdvRate` ve `vatRateSource=calculated` döner; basılı oran/kırılım üzerine yazılmaz. Birden fazla basılı oran biliniyorsa tek oran üretilmez. Kuruş yuvarlaması içinde KDV'yi üreten tek yapılandırılmış oran varsa o oran kullanılır; aksi halde etkin oran dört ondalıkla döner. Geçersiz tutarlarda veya modelin 0–100 aralığı dışındaki oranlarda hesap yapılmaz. Hesaplanmış oran basılı KDV özeti sayılmaz; `vatBreakdown` uydurulmaz ve `vat_rate_calculated` uyarısı ile review korunur. Kaynak alanı `extracted|calculated|multiple|unknown` olabilir. Eski Job'ların receipt response'u da bu eksik oranı DB'ye yazmadan hesaplayabilir; Job'ın kayıtlı processing/error geçmişi değiştirilmez.

Eski `/image/upload` yolu da aynı servisi kullanır; Python OCR ve Textract çağrıları çıkarılmıştır. Dosya başına 10 MB, istek başına 10 dosya sınırı vardır. Tek görsel cevabı `{response, message}` korunur; çoklu görselde ilk sonuç `response`, bütün sonuçlar ek `responses` dizisindedir. Tüm geçici dosyalar başarı/hata sonrasında temizlenir. Hata durumunda ham servis hatası açılmadan 502 döner. Bu senkron yol worker kuyruğunun kullanıcı/global rezervasyonuna dahil değildir; yeni mobil akış için kalıcı Job yolu tercih edilmelidir.

Benchmark hazırlığı, kabul ölçütleri ve canlı test sınırı için [Vision geçiş planı](VISION_MIGRATION.md). Gerçek fiş karşılaştırması tamamlanmadan doğruluk, hız veya tasarruf oranı doğrulanmış sayılmaz. Bu branch production'a dağıtılmamıştır.

## 1. Mimari ve önceki Job mekanizmasının analizi

Önceki Job modeli MongoDB'de UUID `jobId`, `userId`, S3 `sourceKey`, `queued/processing/done/error`, parse edilmiş OCR sonucu, inceleme ve hata bilgisini tutuyordu. İş yürütme process belleğindeki FIFO closure kuyruğundaydı. Process başına concurrency vardı; kalıcı yürütme kuyruğu, atomik Job rezervasyonu, kullanıcı limiti, instance'lar arası limit, retry, heartbeat veya restart recovery yoktu. Restart sonrası Mongo'da bekleyen iş bulunsa da yürütülmüyordu.

Önceki Textract/metin parser akışının yerine yukarıdaki Vision analizi ve backend KDV doğrulaması kullanılır. Receipt mapper, tek/çoklu KDV kontrolleri, kota/abonelik modelleri, kullanıcı kuralları, ExcelJS/S3 yazıcısı ve Mongo workbook kilidi kullanıldı. İkinci bir Job kuyruğu veya broker eklenmedi. `JobQueue` bellek implementasyonu Mongo kabul/lease yardımcılarına dönüştürüldü; işler hâlâ mevcut Job koleksiyonunda.

Deployment mevcut Node HTTP servisi ve standalone MongoDB 6 Compose yapısıdır. Worker aynı backend process'inde başlar; birden fazla instance aynı MongoDB üzerinden koordine olur. Replica set veya transaction gerektiren yeni bağımlılık yoktur. Uygulama başlangıcında veri migration'ı çalışmaz.

Önceki `RECEIPT_STATUS_API_CONTRACT.md`, processing/export durumları ve güvenli toplu aktarım açısından kodla uyumluydu. Önceki kapsam dışı hızlı tarama/recovery açıklaması yeni sözleşmeye yönlendirildi. Yeni davranış farkları: kaydedilebilir QUICK inceleme fişi, `QUOTA_PENDING`, otomatik UNKNOWN engeli, yeni Job alanları ve endpoint'leri. Manuel UNKNOWN seçimi, supervisor Receipt okuma kapsamı ve eski Receipt davranışı korunur.

## 2. STANDARD ve QUICK

| Mod | Davranış |
|---|---|
| STANDARD veya eksik `scanMode` | Mevcut OCR ve inceleme sonucu; otomatik Receipt/Excel yok |
| QUICK | Fotoğraf başına bağımsız Job; kaydedilebilir sonuçtan Receipt; yalnızca uygun fişte otomatik Excel |

Eski Job'lar okunurken STANDARD görünür; kendiliğinden QUICK yapılmaz. Mevcut `/image/upload` çoklu fotoğraf yolu korunur. Kaynak kodda ayrıca bir çoklu fotoğraf scanMode enum'u yoktur. Uzun fiş görsellerini birleştirme eklenmemiştir.

QUICK için `autoExport` varsayılan true; false gönderilirse yalnızca otomatik kayıt yapılır. STANDARD'da otomatik export etkinleşmez. Kullanıcı adına `acknowledgeReview=true` üretilmez; OCR uyarıları silinmez.

## 3. Frontend Local Upload Queue ve görsel formatı

Frontend her fotoğraf için bir kalıcı `clientScanId`, yerel görsel dosyası ve upload/Job durum kaydı tutmalıdır. ID, kamera işlemi tamamlanınca bir kez üretilmeli; restart veya bağlantı hatasında aynı mantıksal tarama için korunmalıdır. Öneri UUID. Backend 1–128 karakter harf/rakam/tire/alt çizgi kabul eder.

Crop/resize frontend sorumluluğudur. STANDARD ve QUICK JPEG veya PNG, boş olmayan ve en fazla 10 MB görsel kabul eder. Özel piksel ölçüsü veya frontend resize algoritması zorunlu tutulmamıştır. Fotoğraf içinde tek bağımsız fiş beklenir. Her tarama için ayrı S3 key kullanılmalı; Job teslim edildikten sonra key'in içeriği değiştirilmemelidir.

Frontend kullanıcıya upload hatası, devam eden analiz, inceleme gereksinimi ve Excel hatasını ayrı gösterecek. Kamera önceki Job'ın bitmesini beklemeyecek.

## 4. S3 upload akışı

1. Mevcut `POST /file/init`: SHA-256, MIME, dosya adı ve mevcut checksum alanlarıyla presigned PUT alınır. Doğrulanmış e-posta ve aktif kota kontrolü korunur.
2. Görsel S3'e mevcut presigned URL ve belirtilen header'larla yüklenir; PUT başarısı beklenir.
3. `POST /upload/by-key` çağrılır. Görsel upload'u bitmeden Job başlatılmamalıdır.
4. Job kimliği Local Upload Queue'ya kalıcı yazılır, ardından polling yapılır.

`/file/init` mevcut bir asset için `status=duplicate`, mevcut `key` ve varsa `existingJobId` dönebilir; yeni PUT URL'si verilmez. Frontend mevcut key/Job ile devam etmelidir. Backend'deki fiziksel Receipt duplicate kontrolü ayrıca çalışır.

Job oluşturma key'in mevcut upload prefix'i + oturum sahibinin `userId/` prefix'inde olmasını şart koşar; yabancı key 400'dür. Worker S3 HEAD/GET yapar; ETag saklanır ve GET `If-Match` kullanır. Retry sırasında değişmiş kaynak terminal hatadır. Head/GET için kullanıcıdan gelen URL'ye fetch yapılmaz.

## 5. QUICK Job oluşturma

```http
POST /upload/by-key
Authorization: Bearer ...
Content-Type: application/json
```

```json
{
  "key": "receipts/<userId>/2026/12/image.jpg",
  "mime": "image/jpeg",
  "scanMode": "QUICK",
  "clientScanId": "173346a4-587c-4a87-ac48-c8ade2fb2544",
  "autoExport": true
}
```

`receipts/` varsayılandır; `S3_UPLOAD_PREFIX` ile değişebilir. QUICK `clientScanId` gerektirir. Mevcut STANDARD çağrısı yalnızca `key` ile çalışmaya devam eder. Kabul HTTP 200'dür; OCR/OpenAI/Excel beklenmez. Job MongoDB'ye yazılmadan başarı dönülmez.

Örnek cevabın önemli alanları:

```json
{
  "status": "success",
  "jobId": "b8627160-d7ec-494f-aeb1-987b4ac1aef4",
  "duplicate": false,
  "message": "processing queued",
  "job": {
    "jobId": "b8627160-d7ec-494f-aeb1-987b4ac1aef4",
    "status": "queued",
    "scanMode": "QUICK",
    "clientScanId": "173346a4-587c-4a87-ac48-c8ade2fb2544",
    "autoExport": true,
    "queueState": "READY",
    "currentStage": "QUEUED",
    "processingStatus": "PENDING",
    "receiptId": null,
    "canRetry": false
  }
}
```

Cevapta ayrıca hata, sayaç, aşama geçmişi ve zaman alanları bulunur. Aynı `(userId, clientScanId)` tekrarında aynı Job ve güncel özet, `duplicate=true` döner; ilk istekteki `message` tekrar cevabında bulunmayabilir. Mevcut işi sorgulamak için tekrar gönderim kota ön kontrolünden önce çözülür; son hakkını kullanmış kişi de Job'ına ulaşabilir. Aynı ID farklı key, mod veya autoExport tercihiyle kullanılırsa 409'dur. Gövdedeki `userId`, durum, hata, lease, sayaç ve sistem tarihleri kabul edilmez.

## 6. Listeleme, sorgulama, retry ve metrikler

| Endpoint | Uygulanan davranış |
|---|---|
| `GET /job?page=1&limit=20&status=queued` | Oturum sahibinin sayfalı Job listesi; limit en fazla 100 |
| `GET /job/:jobId` | Tam Job özeti ve mevcut parse edilmiş OCR `receipt` |
| `GET /job/:jobId/receipt` | OCR sonucu veya null, inceleme ve yeni durum özeti |
| `POST /job/:jobId/retry` | Yalnızca güvenli transient terminal Job'ı sınırlı şekilde tekrar kuyruğa alır |
| `GET /job/metrics` | Yalnızca oturum sahibinin kuyruk/sonuç göstergeleri |
| `GET /receipts/:id` | Güncel Receipt, imzalı görsel URL'si, işleme/aktarım uygunluğu |
| `PATCH /receipts/:id` | Mevcut kullanıcı düzeltmesi/explicit review onayı |
| `POST /receipts/export` | Mevcut manuel toplu aktarım/retry |

`GET /job` mevcut `status=queued|processing|done|error` filtresini korur; yeni enum filtreleri eklenmemiştir. Devam eden retry işleri de `queued` olarak görünür. `GET /job/:jobId` dış cevabı `{ "status":"success", "job":{...} }`, OCR endpoint'i dış cevabı `{ "status":"success", "receipt":..., ...durumAlanları }` biçimindedir. `receipt`, OCR payload'ıdır; kayıtlı Receipt nesnesi değildir.

Liste/detay/OCR cevapları `receiptId` varsa `receiptStatus` altında `{id, processingStatus, exportStatus, canExport, cannotExportReason, processingError, exportError, processedAt, exportedAt, exportAttemptCount}` döner. Bu nesne güncel DB fişinden alınır. Oluşturma cevabı yalnızca Job özetini içerir; bağlı fiş için liste/detayı yenileyin.

Retry request body'si gerektirmez ve keyfi sistem alanlarını kullanmaz. Başarı 200 `{status, jobId, job}`; bulunamayan/yabancı Job 404; güvenli olmayan, aktif veya eş zamanlı değişmiş iş 409'dur. `canRetry` güvenli kullanıcı eylemini belirtir. Review için PATCH/kayıt akışı, export-only kullanıcı retry için mevcut Receipt export endpoint'i kullanılabilir. Terminal kalıcı veri/yetki/kota hatalarında Job retry verilmez.

Mevcut DELETE endpoint'i legacy Job'larda korunur. Kalıcı kuyruk Job'ları idempotency kanıtını korumak için 409 ile silmeye kapalıdır; bu kasıtlı uyumluluk farkıdır. Arşivleme/retention API'si eklenmemiştir.

## 7. Job durumları ve aşamalar

`status` eski alanıdır. Teknik `queueState` bağımsızdır:

| queueState | Anlam |
|---|---|
| READY | Kalıcı kuyrukta bekliyor |
| RUNNING | Worker, token ve lease ile rezerve |
| RETRY | `nextRetryAt` bekliyor; terminal değildir |
| DONE | Akış tamamlandı; veri REVIEW_REQUIRED olabilir |
| DEAD | Terminal kuyruk hatası veya deneme sınırı |

Aşamalar `QUEUED → S3 → VISION → PARSING_MAPPING → MAPPING_VALIDATION → RECEIPT → EXPORT_ELIGIBILITY → EXPORT → COMPLETED`. Uygun olmayan dallarda Receipt veya export aşamaları atlanır. `stageHistory` aşama başlangıcı, zaman ve toplam claim numarasını tutar. `currentStage`, queueState ve hata alanları birlikte değerlendirilir. Yapılandırılmış loglar aşama başlangıcını, attempt bitişini, süreyi, hata kodunu ve export sonucunu verir.

Yeni Vision yanıtı `openAiOutput` + `extractionVersion`, parse edilmiş ReceiptData mevcut `receipt` alanında checkpoint edilir. `ocrLines` yalnızca eski iş uyumluluğu için korunur. Retry mümkün olduğunca bunlardan devam eder. Ham veri DB'de kalır, public Job cevabına veya loga eklenmez. Uzak servis tamamlanıp checkpoint DB'ye yazılmadan process ölürse o uzak çağrı tekrar gerekebilir; tam exactly-once OCR garantisi yoktur.

`processingStatus=PENDING|PROCESSING|COMPLETED|REVIEW_REQUIRED|FAILED` korunur. Export başarısızlığı başarılı OCR'ı FAILED yapmaz. İş akışı export beklerken `RETRY` olsa da işleme `COMPLETED` kalabilir. `queueErrorCode/queueError` kuyruk hatasını, `processingError` OCR/veri hatasını, bağlı Receipt'in `exportError` alanı mali aktarım hatasını açıklar.

## 8. Receipt oluşturma, KDV ve otomatik aktarım

QUICK, gerçek şirket/fiş no/tarih/toplam/işlem ve ödeme türü ile sonlu KDV alanları güvenli biçimde modele sığan sonucu kaydeder. Alan uydurulmaz; mapper'ın placeholder/tarih/0 fallback'leri QUICK kaydına kaynak yapılamaz. Eksik zorunlu kaynak varsa Job REVIEW_REQUIRED kalır ve Receipt oluşturulmaz. Kaydedilebilir tutarsızlıklar/uyarılar Receipt REVIEW_REQUIRED olarak tutulur. Bu kayıtların aktarımı engellenir; kullanıcı düzeltir.

Tek oran, %1+%10, %1+%20, %10+%20, üç oran ve ortak doğrulamanın kabul ettiği diğer kombinasyonlar aynı yoldan geçer. Oran sayısı aktarım engeli değildir. Geçerli sıfır oran korunur. KDV detay toplamı, oran/tutar, brüt toplam ve OCR uyarı kontrolleri mevcut ortak servistedir. Excel toplam KDV ve oran kolonları korunur. Ayrı KDV tablosu olmayan tek oranlı fişlerde, ürün satırlarındaki açık oranlar tek bir oran gösteriyor, tüm ürün brütleri basılı TOPLAM ve model toplamıyla eşleşiyor, basılı TOPKDV de bu oranla hesaplanan KDV ile uyuşuyorsa modelin eksik/yanlış tek oran detayı basılı TOPKDV üzerinden uzlaştırılır. Çok oranlı model detayı bu kuralla tek orana indirilmez; eksik veya çelişkili kanıtta düzeltme yapılmaz. Mevcut OCR uyarıları korunur. Eksik/tutarsız KDV veya kullanıcı onayı gerektiren OCR uyarısı otomatik onaylanmaz.

Kayıt mevcut manuel controller ile paylaşılan `receiptPersistence` insert-only mekanizmasını kullanır. Fiziksel kimlik kullanıcı+şirket+fiş no+tarihtir. `sourceJobId` ek partial unique index'i aynı Job'ın ikinci Receipt'ini engeller. Job'ın `receiptId` alanı kalıcı bağdır. Başka Job'dan gelen fiziksel duplicate mevcut fişi değiştirmez, tekrar kota tüketmez ve otomatik export yapmaz.

Yeni QUICK Receipt için aktif plan sabitlenir (`quotaPlanId`). Aynı plan dokümanında Receipt ID'yi `receiptCharges` listesine ekleme ve quota düşümü atomiktir. Retry/çökme sonrası aynı fiş ikinci kez ücretlenmez. Onay beklerken `quotaPending=true`, `canExport=false`, neden `QUOTA_PENDING` olur. Sonra false yapılır. Güvenli biçimde saklanan inceleme fişi de yeni bir Receipt olduğu için kota tüketir. Kayıt/kota arasında çökmede fiş korunur; plan yoksa export yapılmaz ve Job hata verir. Sabit plan başka plana sessizce taşınmaz.

Otomatik aktarım QUICK + autoExport + COMPLETED + güncel canExport + KDV/kullanıcı kategori/tutar kuralları + quota onayı + mükerrer olmama koşullarını ister. Mevcut `exportReceiptBatch`, ExcelJS/S3 yazıcısı ve ortak kullanıcı workbook kilidi kullanılır. STANDARD manuel aktarımı ve toplu aktarım da aynı kilide tabidir. Yeni yazıcı yoktur.

Otomatik yol `UNKNOWN` geçmişi olan kaydı atlar; manuel UNKNOWN seçimi eski sözleşmeye göre mümkündür. EXPORTED/EXPORTING/OUTCOME_UNKNOWN otomatik yazılmaz. Sonuç yalnızca kalıcı yazım başarısından sonra EXPORTED olur. `autoExportResult`, son otomatik denemenin özetidir; imzalı filePath Job'a kaydedilmez. Dosya için mevcut Excel liste/presign API'sini kullanın.

## 9. Retry ve hata kodları

Varsayılan analiz denemesi ilk dahil 3'tür. `attemptCount` toplam worker claim sayısı, `analysisAttemptCount` henüz ReceiptData checkpoint'i olmayan analiz claim sayısıdır. `exportAttemptCount` bu Job'ın gerçek export rezervasyonlarını sayar; Receipt'in aynı adlı alanı kendi tüm aktarım rezervasyonlarını sayar. Busy rezervasyon alamadığından iki export sayacını da artırmaz.

Export transient denemeleri ayrı en fazla 3, workbook busy beklemeleri ayrı en fazla 20'dir. Busy analiz hakkını tüketmez. Her beklemede exponential backoff (2 saniyeden başlayıp 5 dakika taban sınırına kadar) ve 0–1 saniye jitter kullanılır. Sağlayıcının Retry-After saniye/tarih veya retry-after-ms bilgisi varsa bekleme bu süreden kısa olmaz. Provider SDK'larının kendi transport retry'ları Job claim sayısından ayrıdır.

Transient S3/ağ/Textract/OpenAI 429/5xx ve güvenli yazım öncesi transient Excel hataları tekrar denenir. Kalıcı yetki, bozuk görsel, JSON/veri/KDV hatası, inceleme uyarısı, kota/kural ihlali, duplicate veya belirsiz Excel sonucu otomatik denenmez. Aynı ham OpenAI metni tekrar parse edilirken OpenAI'ye tekrar istek yapılmaz.

Manuel retry yalnızca DEAD + transient kanıtı + kalan manuel retry hakkıyla mümkündür; varsayılan en fazla 3 kullanıcı requeue'su. Her requeue aşama sayaçlarını sıfırlar, audit niteliğindeki toplam claim sayısını korur ve backoff/önceki nextRetryAt'i atlatmaz. Bağlı Receipt UNKNOWN/EXPORTED/EXPORTING/OUTCOME_UNKNOWN ise Job retry kapalıdır. Eş zamanlı retry CAS ile yalnızca bir kez kabul edilir.

| Kod / durum | İstemci davranışı |
|---|---|
| HTTP 400 | Geçersiz key/mod/ID/MIME; isteği düzelt |
| HTTP 401 / 403 | Mevcut oturum, e-posta veya kota kontrolü |
| HTTP 409 ID çakışması | Aynı clientScanId başka görsele ait; kör tekrar yapma |
| `QUEUE_CAPACITY`, HTTP 429 | Bekleyen iş ön limiti; daha sonra aynı ID ile dene |
| `JOB_NOT_FOUND`, HTTP 404 | Job yok veya kullanıcıya ait değil |
| `JOB_NOT_RETRYABLE`, HTTP 409 | Review, aktif/kalıcı iş veya retry sınırı |
| `STATE_CHANGED`, HTTP 409 | Durumu yenile |
| `REQUIRED_FIELD`, `VAT_INCONSISTENT`, `EXTRACTION_WARNING` | Kullanıcı incelemesi/düzeltmesi |
| `JSON_PARSE_ERROR`, `INVALID_AI_DATA` | Model çıktısı geçersiz; Job ve checkpoint korunur |
| `QUOTA_EXHAUSTED`, `QUOTA_PENDING` | Yeni export yok; kota/plan mutabakatı |
| `WORKBOOK_BUSY` | Sınırlı otomatik bekleme |
| `EXPORT_FAILED` | Yalnızca transient ve kesin yazım öncesi ise otomatik retry |
| `EXPORT_OUTCOME_UNKNOWN`, OUTCOME_UNKNOWN | Otomatik retry yok; operasyonel inceleme |
| `EXPORT_UNKNOWN`, `EXPORT_EXPORTED`, `RULE_VIOLATION` | Otomatik seçim atlanır |

Provider hataları kendi isim/kodlarıyla da saklanabilir. Her hata bu tablodaki sabit enum ile sınırlanmamıştır. HTTP 500'de mevcut Job'ın kabul edilmiş olma ihtimalini aynı clientScanId ile uzlaştırın.

## 10. Polling, bağlantı kesilmesi ve uygulamanın yeniden açılması

Frontend aktif Job'ları yaklaşık 2–3 saniyede bir sorgulayabilir; arka planda aralığı artırmalı, jitter ve mevcut rate limit yanıtlarını dikkate almalıdır. Ayrı socket/SSE API'si eklenmedi. DONE/DEAD olduğunda hızlı polling durur; kullanıcı manuel retry yapınca yeniden başlar. DONE her zaman export başarısı demek değildir.

Upload başarısı ve Job kabulü ayrı durumlar olarak yerelde tutulur. PUT sonucu belirsizse mevcut key/upload protokolü üzerinden uzlaştırın. Job HTTP cevabı kaybolursa yeni ID oluşturmayın; aynı key/clientScanId ile POST'u tekrarlayın. Sunucu mevcut işi döner. Uygulama yeniden açılınca yerel kayıtlardaki jobId'leri sorgulayın; jobId alınmamış fakat upload edilmiş taramaları aynı ID ile teslim edin. Devam eden işi baştan taramayın.

Yerel görsel için korumacı silme noktası: PUT ve Job kabulü kalıcı kaydedilmiş, Job terminal duruma gelmiş ve `receiptId` ile kalıcı Receipt doğrulanmış olmalıdır. Bu noktada yalnızca yerel kopya silinebilir; S3 nesnesini silmeyin. Receipt oluşmamış review/bozuk görsel veya geri kazanılamayan upload durumunda kullanıcı yeniden çekme/iptal kararını verene kadar yerel görseli koruyun. Excel hatası tek başına yerel görseli yeniden upload etmeyi gerektirmez.

## 11. Concurrency, lease, kapasite ve shutdown

Tek `jobadmissions` dokümanında `_id=ocr`, aktif slotlar ve cluster limitleri tutulur. Slot ekleme sırasında hem global hem kullanıcı limiti aynı atomik Mongo update ile kontrol edilir. Ardından Job atomik rezervasyonla alınır. İki işlem arasında çökme yalnızca lease kadar kapasite kaybı yaratır. Yerel sayaç tek başına global limit sayılmaz.

Kullanıcılar arasında döngüsel seçim, kullanıcı içinde en eski uygun Job tercih edilir. READY/RETRY ve expired RUNNING sorguları indekslidir. Poll varsayılan 2 saniyedir; sürekli busy loop yoktur. Kuyruk backlog'u kullanıcı başına 100 için ön kontrol uygulanır. Bu kontrol concurrency rezervasyonu değildir; eş zamanlı intake isteklerinde küçük bir aşım mümkündür. Mevcut IP başına 100 istek/dakika limit korunur; distributed abuse kontrolü eklenmedi.

Heartbeat lease'in üçte birinde yeniler. Her durum/checkpoint yazımı token + geçerli lease koşuluna bağlıdır. Eski token yeni sahibin durumunu ezemez. Lease kaybında destekleyen S3/OpenAI istemcilerine abort sinyali verilir. Uzak servis bağlantı kesildikten sonra kendi kabul ettiği işi bitirebilir; global limit canlı uygulama rezervasyonları içindir, sağlayıcı tarafında tam exactly-once garantisi değildir. Instance saatleri senkron tutulmalıdır.

SIGTERM/SIGINT yeni HTTP bağlantısı ve claim'leri durdurur, mevcut işleri heartbeat ile bitirmeyi bekler, sonra Mongo'yu kapatır. Production Compose grace süresi 60 saniyedir; daha uzun işte zorunlu kill sonrası analiz lease ile kurtarılır. Aynı workbook'a güvenli yazım limiti 1'dir; `EXCEL_USER_CONCURRENCY` yalnızca 1 kabul eder. Daha büyük değer ortak S3 dosyası için güvenli olmadığından startup reddeder.

## 12. Excel crash recovery ve operasyonel sınırlar

Workbook kilidine TTL veya otomatik silme eklenmedi. S3 yazımı ve Mongo tek transaction değildir. Upload başlamış ve sonucu belirsizse OUTCOME_UNKNOWN ve kalıcı kilit tutulur. S3 başarıdan sonra Receipt durum yazımı başarısızsa da kilit tutulur; Receipt EXPORTING kalabilir. Yeni OCR worker kilidi otomatik kaldırmaz veya tekrar yazmaz.

Kurtarma için ilgili eski worker'ın ve S3 isteğinin durduğunu kanıtlayın; mevcut workbook/S3 sürümleri ve fiş kimliği/tarih/tutarlarını DB ile mutabık hale getirin. Fiş durumunu yalnızca kanıta göre düzeltin, en son kullanıcı workbook kilidini kaldırın. Yazılmadığı kanıtlanmadan FAILED/NOT_EXPORTED atanmaz. Public recovery endpoint'i yoktur. Bu incelemeler operatör gerektirir.

Plan ledger'ı aynı fişi ikinci kez ücretlememe kanıtıdır; eski charge kayıtları kontrolsüz temizlenmemeli. Plan başına büyüme Mongo 16 MB sınırı açısından izlenmelidir. Kota sabitlenen plan kullanılamazsa başka plana otomatik taşıma uygulanmadı. Bu durum da charge mutabakatı gerektirir.

## 13. Veri modeli ve index değişiklikleri

Job'a `clientScanId`, `scanMode`, `autoExport`, `mime`, `fullname`, `queueState`, `currentStage`, `stageHistory`, toplam/analiz/export/busy/manuel retry sayaçları, `retryable`, `queueErrorCode`, `durationMs`, retry/lease/worker alanları, `receiptId`, `duplicateReceipt`, `imageETag`, `ocrLines`, `openAiOutput`, `autoExportResult` eklendi. Mevcut `sourceKey` imageKey, `finishedAt` completedAt eşdeğeri olarak korundu. Var olan `receipt`, processing/hata alanları tekrar oluşturulmadı.

Receipt'e `sourceJobId`, `quotaPlanId`, `quotaPending`; UserPlan'a `receiptCharges` eklendi. Kabul dokümanı küçük bir koordinasyon kaydıdır; ikinci iş kuyruğu değildir.

Job index'leri: mevcut unique `jobId`; partial unique `(userId, clientScanId)` yalnızca string ID'lerde; `(queueState, nextRetryAt, createdAt)`; `(queueState, lockExpiresAt)`; `(userId, createdAt desc)`. Receipt'e partial unique `sourceJobId` eklendi; mevcut fiziksel kimlik/durum index'leri korundu. Kabul ve workbook kilidi `_id` benzersizliği kullanır. Eski alanı olmayan Job ve Receipt kayıtları partial index'lere dahil değildir.

## 14. Environment ve güvenli deployment hazırlığı

| Değişken | Varsayılan |
|---|---:|
| JOB_CONCURRENCY | 2 |
| JOB_USER_CONCURRENCY | 2 |
| EXCEL_USER_CONCURRENCY | 1; yalnızca 1 desteklenir |
| JOB_POLL_MS | 2000 |
| JOB_LEASE_MS | 120000 |
| JOB_MAX_ATTEMPTS | 3 |
| JOB_EXPORT_MAX_ATTEMPTS | 3 |
| JOB_MAX_BUSY_WAITS | 20 |
| JOB_MAX_MANUAL_RETRIES | 3 |
| JOB_MAX_PENDING_PER_USER | 100 |

Pozitif tam sayılar gerekir; lease en az poll aralığının üç katı olmalıdır. Kabul kaydı cluster/user limitlerini tutar; farklı limitlerle başlayan instance reddedilir. Limit değişikliği worker'lar durdurulup aktif slotlar bittikten sonra kabul kaydı ve tüm env ayarları birlikte değiştirilerek yapılmalıdır.

Production bağlantısında autoIndex/autoCreate kapalıdır; başlangıç index'leri yalnızca kontrol eder, eksikse HTTP/worker devreye girmez. Başlangıçta legacy Job migration'ı yoktur. Hazırlanan `src/scripts/migrateQuickScan.ts` varsayılan dry-run, hedef için ayrı `QUICK_SCAN_MIGRATION_URI` gerektirir; NODE_ENV=production ile çalışmayı reddeder. URI/credential shell geçmişine veya loga yazılmamalıdır.

Başlangıç yalnızca `index.ts` tarafından yönetilir; `app.ts` import edilirken Mongo bağlantısı veya hesap silme işleri başlatılmaz. Sıra konfigürasyon → Mongo → Receipt model hazırlığı → production indeks kontrolü → worker → HTTP şeklindedir. Bekleyen hesap silme işleri HTTP hazır olduktan sonra devam ettirilir. Başlangıç hatası `backend.startup_failed` JSON olayıyla aşama ve güvenli hata kodunu verir; ham hata/URI loglanmaz. `REQUIRED_INDEX_MISSING` koleksiyon, indeks anahtarı ve unique/partial koşullarını; `INVALID_QUEUE_CONFIG` ayar anahtarını; `QUEUE_ADMISSION_CONFIG_MISMATCH` cluster limit uyuşmazlığını belirtir. Eksik koleksiyon da eksik indeks olarak raporlanır. Bu kontroller indeks oluşturmaz veya mevcut veriyi değiştirmez.

Doğrulanmış boş test/staging hedefinde:

```bash
npx ts-node src/scripts/migrateQuickScan.ts
npx ts-node src/scripts/migrateQuickScan.ts --apply
```

Dry-run duplicate kimlik gruplarını, eski bekleyen Job sayısını ve planlanan index'leri raporlar. Apply yalnızca eklemeli createIndexes yapar; index düşürmez, Receipt verisi değiştirmez, duplicate silmez. Duplicate varsa durur. Eski bellek worker'ları tamamen durdurulduktan sonra isteğe bağlı `--apply --resume-legacy --workers-stopped`, yalnızca queueState bulunmayan queued/processing eski işleri STANDARD READY yapar. Eski done/error kayıtları yeniden çalıştırılmaz. Bu işaret açık bir operatör beyanıdır; betik uzak worker'ın durduğunu teknik olarak kanıtlayamaz.

Bu oturumda production deployment, migration, index kurulumu veya kullanıcı verisi silme yapılmadı. Gelecek rollout için backup/staging doğrulaması, eski worker'ların durdurulması, gereken index'lerin ayrı onaylı operasyonla hazırlanması ve sonrasında uygulamanın başlatılması gerekir. Otomatik migration'a güvenilmemelidir.

## 15. Logging ve göstergeler

`job.stage_started`, `job.retry_scheduled`, `job.failed`, `job.export_result`, `job.attempt_finished` JSON olayları jobId/clientScanId/workerId/receiptId, aşama, sayaç, zaman, duration ve hata kodu taşır. OCR metni, fiş payload'ı, imzalı URL veya credential loglanmaz. Mevcut OpenAI usage telemetry'si içerik yerine boyut/token/süre/kimlik kaydeder.

`GET /job/metrics` READY/RUNNING/DONE/DEAD/RETRY sayıları, Job başına son tamamlanmış attempt süresinin ortalaması, en eski bekleyenin tarihi/yaşı, son Job export sonuçlarında success/failed sayısını verir. Son export sonucu sayaçları tüm tarihsel HTTP denemelerinin sayısı değildir. Instance'lar arası operasyonel inceleme için mevcut JSON logları ve Mongo alanları kullanılabilir; global kullanıcı verisi açan public metrics endpoint'i veya yeni monitoring platformu kurulmadı.

## 16. Çalıştırılan testler ve manuel doğrulama sınırı

Jest/ts-jest ve Supertest kullanıldı. Son birleşik turda **27 paket / 244 test** geçti. Bunların **14'ü gerçek geçici localhost standalone MongoDB entegrasyon testi**, kalanları mock/birim/API regresyonlarıdır. Production build ve diff whitespace kontrolü geçti. Mevcut `src/test/crc32.test.ts` Jest testi içermeyen bağımsız script olduğundan genel komutta hariç tutuldu; değiştirilmedi.

```bash
npm test -- --runInBand --testPathIgnorePatterns=src/test/crc32.test.ts
QUICK_SCAN_TEST_MONGO=mongodb://127.0.0.1:27189 npm test -- --runInBand src/services/quickScan.integration.test.ts
npm run build
```

Entegrasyon testi yalnızca localhost URI kabul eder; uygulamanın MONGODB_URI'sini kullanmaz. Kendine ait rastgele veritabanını oluşturup sonunda yalnızca o veritabanını siler. Mongo işlemleri gerçektir; AWS/OpenAI ve workbook dosya yazımı mock edilir.

Kapsananlar: 10 bağımsız taramanın kabul/drain'i; startup'ta kalıcı Job yürütme; global/user limit yarışları; partial index/eski kayıt uyumluluğu; expired slot ve eski token; gerçek heartbeat ve graceful drain; tek manual retry yarışı; eş zamanlı Receipt/kota ve debit-sonrası replay; fiziksel duplicate/export geçmişi; review kaydı; tek/iki/üç/sıfır KDV; transient/permanent ayrımı; Retry-After/backoff/sınırlar; busy analiz hakkı ayrımı; JSON checkpoint/parse; otomatik UNKNOWN engeli; belirsiz workbook kilidi; owner key izolasyonu; mevcut Receipt/Excel/OCR regresyonları.

Canlı S3/Textract/OpenAI doğruluğu, gerçek S3 upload ortasında process kill/ağ kopması, gerçek çok-process/container restart, gerçek MongoDB 6 hedefinde rollout, offline hazırlık betiğinin staging apply'ı ve mobil Local Upload Queue bu oturumda test edilmedi. Mantıksal restart/claim recovery ve birden fazla eş zamanlı Mongo rezervasyonu testleri gerçek process kill testi olarak sunulmamalıdır. Eski çoklu fotoğraf yolunda payload logları kaldırıldı; canlı çoklu fotoğraf E2E doğrulaması yapılmadı. Bunlar staging manuel doğrulama gerektirir.

## 17. Değiştirilen dosyalar ve frontend teslimatı

| Alan | Dosyalar |
|---|---|
| Modeller | `src/models/JobModel.ts`, `ReceiptModel.ts`, `UserPlanModel.ts`, yeni `JobAdmission.ts` |
| Kuyruk/worker | `src/services/jobProcessor.ts`, `jobQueue.ts`, yeni `jobRetry.ts`, `jobManagement.ts`, `jobObservability.ts`, `quickScanIndexes.ts` |
| Kayıt/doğrulama | yeni `receiptPersistence.ts`, `quickReceiptService.ts`; `receiptStatus.ts`, `src/utils/receiptMapper.ts`, `checkAnomaly.ts`, `rulesValidator.ts`, `src/controllers/receiptController.ts` |
| API | `src/routes/uploadByKey.ts`, `jobs.ts`, hassas payload logları için `upload.ts` ve `excelFile.ts` |
| Servisler | `s3Service.ts`, `awsTextractService.ts`, `openaiToReceiptDataService.ts`, `excelWriterWithExcelJs.ts`, `receiptExportService.ts` |
| Başlangıç/konfigürasyon | `src/index.ts`, `src/db/mongo.ts`, `src/configs/config.ts`, `docker-compose.prod.yml` |
| Offline hazırlık | yeni `src/scripts/migrateQuickScan.ts`; mevcut `migrateReceiptStatuses.ts` bağlantısında autoIndex kapatılması |
| Testler | Job processor/queue, retry, management, quickReceipt, gerçek Mongo integration, Job/uploadByKey API, OpenAI, receiptStatus, güvenli kural logu ve export testleri |
| Dokümantasyon | `RECEIPT_STATUS_API_CONTRACT.md`, bu dosya |

Frontend: kalıcı fotoğraf/ID kuyruğu; crop/resize ve S3 PUT; QUICK body; aynı ID ile uzlaştırma; Job polling; processing/export ayrı etiketleri; bağlı Receipt ve canRetry kullanımı; explicit review/PATCH; manuel güvenli export retry; belirsiz yazımda operasyonel mesaj; kontrollü yerel görsel temizliği uygulanmalıdır. Bunlar backend'de uygulanmış frontend özellikleri olarak değerlendirilmemelidir.

Açık riskler bu belgedeki lease/uzak servis sınırı, manuel workbook mutabakatı, plan ledger büyümesi, sabit plan kurtarması, soft intake kapasitesi ve staging/live test gereksinimleridir. Yeni paket bağımlılığı eklenmedi. Bu belgedeki önceki test sayıları ilk Quick Scan teslimatına aittir; Vision doğrulaması VISION_MIGRATION.md içinde ayrıca belirtilir.
