# Rova eSIM · Flutter

Rova, Android ve iOS için Türkçe ve İngilizce bir eSIM uygulamasıdır.
NestJS API’sine JWT ile bağlanır ve ödemelerde Stripe Payment Sheet kullanır.

## Ekranlar

Aşağıdaki görüntüler Flutter uygulamasından alındı. Paketler, fiyatlar ve
kullanım bilgileri örnek veridir. Diğer ekran görüntülerini görmek için **Koyu tema** bölümünü aç.

| Keşfet | Paket seçimi | eSIM’lerim |
|:---:|:---:|:---:|
| ![Keşfet](../docs/screenshots/home.PNG) | ![Paket seçimi](../docs/screenshots/country.PNG) | ![eSIM’lerim](../docs/screenshots/esim.PNG) |

[Kaç GB yeter?](../docs/screenshots/estimate.PNG) · [Paket detayı](../docs/screenshots/package_info.PNG)

<details>
<summary>Koyu tema</summary>

| Keşfet | Paket seçimi | eSIM’lerim |
|:---:|:---:|:---:|
| ![Keşfet](../docs/screenshots/home-dark.PNG) | ![Paket seçimi](../docs/screenshots/country-dark.PNG) | ![eSIM’lerim](../docs/screenshots/esim-dark.PNG) |

[Kaç GB yeter?](../docs/screenshots/estimate-dark.PNG) · [Paket detayı](../docs/screenshots/package_info-dark.PNG)

</details>

## Uygulama akışı

1. **Keşfet** sekmesinde ülke, bölge veya desteklenen bir şehir ara. Paketleri süreye ve kotaya göre filtrele.
2. **Kaç GB yeter?** seçeneğinde seyahat süresini ve kullanım yoğunluğunu belirle. Örneğin 7 gün boyunca sosyal medya kullanımı için tahmin 4,2 GB’tır. Uygulama, süreyi ve tahmini kotayı karşılayan süresi gün cinsinden belirtilen paketler arasından en ucuzunu önerir.
3. **Devam et** ile paket detayını aç. Süreyi, kapsamı ve fiyatı kontrol ettikten sonra **Hemen al** ile ödeme adımına geç.
4. **eSIM’lerim** sekmesinden siparişleri ve kurulum bilgilerini aç, kalan interneti kontrol et veya uygun hatlara ek paket al.
5. **Profil** sekmesinde dili değiştir veya sistem, açık ve koyu tema seçeneklerinden birini seç.

## Çalıştırma

Önce [yerel kurulum rehberini](../SETUP.md) izleyerek API’yi başlat.
Aşağıdaki komutları `mobile/` klasöründe çalıştır. Örnek anahtarı kendi
Stripe test ortamının yayımlanabilir anahtarıyla değiştir.

```bash
flutter pub get

# Android emülatörü (host backend'e 10.0.2.2 ile erişir):
flutter run \
  --dart-define=API_BASE_URL=http://10.0.2.2:3000 \
  --dart-define=STRIPE_PUBLISHABLE_KEY=pk_test_xxx

# iOS simülatör (localhost direkt çalışır):
flutter run -d ios \
  --dart-define=API_BASE_URL=http://localhost:3000 \
  --dart-define=STRIPE_PUBLISHABLE_KEY=pk_test_xxx
```

## Yerel kontroller

```bash
flutter analyze
flutter test
flutter test test/rova_test.dart
```

Son komut açık ve koyu temada şehir aramasını, paket seçimini, kullanım
tahminini ve eSIM kartlarını denetler. Testler örnek verilerle çalışır.
Stripe’ın cihazdaki ödeme ekranı ve operatör aktivasyonu ayrı doğrulama gerektirir.

## Proje yapısı

| Dizin | İçerik |
| --- | --- |
| [lib/app](lib/app/) | Yönlendirme, sekmeler, tema ve ortam ayarları |
| [lib/data](lib/data/) | API istemcisi, modeller ve veri erişimi |
| [lib/features](lib/features/) | Giriş, katalog, ödeme, siparişler, eSIM, ek paket ve profil |
| [lib/shared](lib/shared/) | Ortak bileşenler, logo ve uçak çizimi |
| [assets/i18n](assets/i18n/) | Türkçe ve İngilizce metinler |
| [assets/rova](assets/rova/) | Rota görselleri ve [Plus Jakarta Sans lisansı](assets/rova/OFL.txt) |
