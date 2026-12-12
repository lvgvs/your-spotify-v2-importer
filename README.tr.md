# your-spotify-v2-importer

[English README](README.md) | **Türkçe**

> **Yapay Zekâ Bildirimi:** Bu proje yapay zekâ kullanılarak geliştirilmiştir. İnsan gözetimi yönlendirme ve kapsam/güvenlik kararlarından oluşmaktadır; kod tabanı bir insan tarafından satır satır bağımsız olarak incelenmemiştir.

Spotify'dan indirdiğiniz **Genişletilmiş Dinleme Geçmişi (Extended Streaming History)** dosyalarını (`my_spotify_data.zip` veya `Streaming_History_Audio_*.json`) **[your_spotify_v2](https://github.com/razday/your_spotify_v2)** ([your_spotify](https://github.com/Yooooomi/your_spotify) forku) kurulumunuza güvenle aktaran self-hosted bir web uygulamasıdır.

> **Proje Durumu (8 Aralık 2026 itibarıyla):** Bu araç ilk olarak Spotify'ın Şubat 2026'da Development Mode'daki toplu Web API uçlarını kaldırmasını aşmak için geliştirildi. **8 Aralık 2026** tarihinde Spotify, Development Mode'u **Personal Tier** olarak yenileyip `GET /v1/tracks?ids=...` ve `GET /v1/artists?ids=...` (istek başına 50 kayıt) toplu uçlarını **geri açtı**. Bu nedenle `your_spotify_v2`'nin kendi yerleşik aktarıcısı tekrar çalışır hale geldi ve tekil çekim / OAuth Hızlı Mod geçici çözümlerine **artık gerek kalmadı**.
>
> **Hangi yönlerde hâlâ geçerli:** Aktarım öncesi otomatik tam veritabanı yedeği, sunucu durdurma izolasyon kontrolü, yeniden başlatma sonrası doğrulama, **Geri Al / Yedekten Geri Yükle**, yedek silme ve birden fazla hesap/yıl arasında paylaşılan kalıcı meta veri önbelleği gibi güvenlik ve kullanım kolaylığı özellikleri için bu araç hâlâ geçerlidir (`v1.1.0` itibarıyla Spotify'ın geri açılan 50'li toplu uçlarını doğrudan kullanır; ileride tekrar kısıtlanırsa otomatik olarak eski yöntemlere geri düşer).

> **Uyumluluk:** Yalnızca **`your_spotify_v2`** için geliştirilmiştir. Orijinal `your_spotify` ile **çalışmaz**; çünkü `your_spotify_v2` farklı bir veritabanı şemasına sahiptir (çoklu hesap desteği ve yeni migration'lar). Uygulama yazmadan önce veritabanı sürümünü kontrol eder ve desteklenmeyen veritabanlarına dokunmaz.

## Ne Yapar?

Spotify'dan talep ettiğiniz Genişletilmiş Dinleme Geçmişi arşivini tarayıcıdan yüklersiniz; uygulama sizi **Türkçe / İngilizce** 5 adımlı güvenli bir akıştan geçirir:

1. **Kullanıcı ve Spotify hesabı seçimi:** Doğrudan `your_spotify_v2` veritabanınızdaki kullanıcıları ve bağlı hesapları listeler.
2. **Yükleme ve analiz:** ZIP veya JSON dosyalarınızı tarar (30 saniyenin altındaki kısa dinlemeleri, podcast/videoları ve kopyaları otomatik olarak ayıklar).
3. **Spotify'dan şarkı bilgilerini getirme:** Albüm kapaklarını, çıkış tarihlerini, sanatçı adlarını ve sanatçı profil fotoğraflarını çeker — duraklatma, yeniden başlatma ve Spotify hız sınırlarına karşı kaldığı yerden devam eder.
4. **İnceleme:** Kaç dinleme, şarkı, albüm ve sanatçının aktarılacağını (ve çözülemeyen varsa hangilerinin atlanacağını) önceden gösterir.
5. **Otomatik yedekli güvenli aktarım:** `your_spotify_v2` sunucusunun durdurulduğunu doğrular, tam bir veritabanı yedeği alır, geçmişi aktarır, `your_spotify_v2`'yi yeniden başlattığınızda sonucu doğrular ve gerekirse **Geri Al** ya da **Yedekten Geri Yükle** imkânı sunar.

## Hızlı ve Dayanıklı Spotify API Çekimi

- **50'şerli toplu çekim:** Spotify Personal Tier toplu uçlarını (`GET /v1/tracks?ids=...` ve `GET /v1/artists?ids=...`) kullanarak tek istekte 50 şarkı veya 50 sanatçı profil fotoğrafı çeker (toplu uçlar ileride tekrar kısıtlanırsa otomatik olarak albüm bazlı / tekil çekime geri düşer).
- **Mevcut veriyi yeniden kullanır:** Spotify'a gitmeden önce `your_spotify_v2` veritabanınızda ve yerel `/data/catalog` önbelleğinde zaten bulunan eksiksiz şarkı, albüm ve sanatçıları 0 istekle kullanır.
- **Akıllı hız sınırı yönetimi:** Spotify'ın `Retry-After` bekleme sürelerine (günlük kota sıfırlamaları dahil) otomatik uyar, bekleme süresini yeniden başlatmalarda korur ve kısıtlama algıladığında hızını kendiliğinden düşürür.
- **Tür (Genre) zenginleştirmesine hazır:** Yeni eklenen sanatçıları `your_spotify_v2`'nin yerleşik MusicBrainz tür zenginleştirmesi tarafından otomatik taranacak şekilde bırakır.

## Hızlı Başlangıç (Docker)

1. Önbellek, işler, ayarlar ve aktarım öncesi yedekler için bir veri klasörü oluşturun (UID `1000` sahipliğinde):
   ```bash
   mkdir -p ./importer-data && chmod 700 ./importer-data
   ```
2. [`compose.example.yaml`](compose.example.yaml) dosyasındaki `importer` servisini (`ghcr.io/lvgvs/your-spotify-v2-importer:latest`, hem `amd64` hem `arm64` destekli) mevcut `your_spotify_v2` Docker Compose dosyanıza ekleyin (MongoDB ve `server` kapsayıcılarıyla aynı Docker ağına bağlı olacak şekilde). `IMPORTER_MONGO_URL`, `IMPORTER_MONGO_DB` ve `IMPORTER_V2_PUBLIC_URL` değişkenlerini kendi kurulumunuza göre düzenleyip başlatın:
   ```bash
   docker compose up -d importer
   ```
3. Tarayıcıdan `http://<sunucunuz>:8787` adresini açın ve ekrandaki adımları izleyin.

### Ortam Değişkenleri

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `IMPORTER_MONGO_URL` | `mongodb://mongo:27017` | `your_spotify_v2` MongoDB bağlantı adresi |
| `IMPORTER_MONGO_DB` | `your_spotify` | `your_spotify_v2` veritabanı adı |
| `IMPORTER_V2_API` | `http://server:8080` | `your_spotify_v2` sunucusunun iç adresi (durdurma/yeniden başlatma kontrolü için) |
| `IMPORTER_V2_PUBLIC_URL` | *(isteğe bağlı)* | `your_spotify_v2` web arayüzü adresi (üst menüde "your_spotify'ı aç" bağlantısı gösterir) |
| `IMPORTER_PORT` | `8787` | Aktarıcı web arayüzünün dinleyeceği port |
| `IMPORTER_DATA_DIR` | `/data` | Önbellek, işler, ayarlar ve yedeklerin saklandığı kapsayıcı içi klasör |

## Spotify Geliştirici Uygulaması Kurulumu

Spotify'dan şarkı bilgileri, albüm kapakları ve sanatçı fotoğrafları çekebilmek için:

1. [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) adresinde bir uygulama oluşturun (**Web API** seçeneğini işaretleyin) (Spotify Premium gerektirir).
2. Redirect URI olarak `http://127.0.0.1:8888/callback` adresini ekleyin.
3. **Client ID** ve **Client Secret** bilgilerini aktarıcı arayüzünün 2. adımına yapıştırın.

## Testleri Çalıştırma

Node.js `>= 22` gerektirir. Birim testleri sahte (mock) verilerle çevrimdışı çalışır:

```bash
npm ci
npm test
```

## Lisans

[MIT](LICENSE)
