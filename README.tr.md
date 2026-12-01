# your-spotify-v2-importer

[English README](README.md) | **Türkçe**

> **Yapay Zekâ Bildirimi:** Bu proje yapay zekâ kullanılarak geliştirilmiştir. İnsan gözetimi yönlendirme, kapsam/güvenlik kararları ve sürüm kararlarından oluşmaktadır; kod tabanı bir insan tarafından satır satır bağımsız olarak incelenmemiştir.

Spotify'dan indirdiğiniz **Genişletilmiş Dinleme Geçmişi (Extended Streaming History)** dosyalarını (`my_spotify_data.zip` veya `Streaming_History_Audio_*.json`) **[your_spotify_v2](https://github.com/razday/your_spotify_v2)** ([your_spotify](https://github.com/Yooooomi/your_spotify) forku) kurulumunuza güvenle aktaran self-hosted bir web uygulamasıdır.

> **Uyumluluk:** Yalnızca **`your_spotify_v2`** için geliştirilmiştir. Orijinal `your_spotify` ile **çalışmaz**; çünkü `your_spotify_v2` farklı bir veritabanı şemasına sahiptir (çoklu hesap desteği ve yeni migration'lar). Uygulama yazmadan önce veritabanı sürümünü kontrol eder ve desteklenmeyen veritabanlarına dokunmaz.

## Ne Yapar?

Spotify'dan talep ettiğiniz Genişletilmiş Dinleme Geçmişi arşivini tarayıcıdan yüklersiniz; uygulama sizi **Türkçe / İngilizce** 5 adımlı güvenli bir akıştan geçirir:

1. **Kullanıcı ve Spotify hesabı seçimi:** Doğrudan `your_spotify_v2` veritabanınızdaki kullanıcıları ve bağlı hesapları listeler.
2. **Yükleme ve analiz:** ZIP veya JSON dosyalarınızı tarar (30 saniyenin altındaki kısa dinlemeleri, podcast/videoları ve kopyaları otomatik olarak ayıklar).
3. **Spotify'dan şarkı bilgilerini getirme:** Albüm kapaklarını, çıkış tarihlerini, sanatçı adlarını ve sanatçı profil fotoğraflarını çeker — duraklatma, yeniden başlatma ve Spotify hız sınırlarına karşı kaldığı yerden devam eder.
4. **İnceleme:** Kaç dinleme, şarkı, albüm ve sanatçının aktarılacağını (ve çözülemeyen varsa hangilerinin atlanacağını) önceden gösterir.
5. **Otomatik yedekli güvenli aktarım:** `your_spotify_v2` sunucusunun durdurulduğunu doğrular, tam bir veritabanı yedeği alır, geçmişi aktarır, `your_spotify_v2`'yi yeniden başlattığınızda sonucu doğrular ve gerekirse **Geri Al** ya da **Yedekten Geri Yükle** imkânı sunar.

## Spotify'ın 2026 Web API Sınırlarına Göre Tasarlandı

Spotify, Geliştirici Modu'nda (Development Mode) toplu şarkı/sanatçı sorgu uçlarını kaldırdığı için yıllarca süren geçmişi tek tek çekmek çok uzun sürebilir. Bu uygulama, albüm kapakları ve sanatçı fotoğraflarından ödün vermeden API isteklerini en aza indirir:

- **Mevcut veriyi yeniden kullanır:** Spotify'a gitmeden önce `your_spotify_v2` veritabanınızda ve yerel önbellekte zaten bulunan eksiksiz şarkı, albüm ve sanatçıları kullanır.
- **İsteğe Bağlı Hızlı Mod (Spotify ile giriş):** İsterseniz kendi Spotify hesabınızla giriş yaparak eşleşen şarkı ve sanatçı fotoğraflarını kitaplığınızdan toplu şekilde önceden doldurabilirsiniz.
- **Albüm bazlı toplu çekim:** Aynı albümden 3 veya daha fazla eksik şarkı varsa, her şarkı için ayrı istek atmak yerine albümün parça listesini toplu çeker.
- **Akıllı hız sınırı yönetimi:** Spotify'ın `Retry-After` bekleme sürelerine (günlük kota sıfırlamaları dahil) otomatik uyar, bekleme süresini yeniden başlatmalarda korur ve kısıtlama algıladığında hızını kendiliğinden düşürür.
- **Tür (Genre) zenginleştirmesine hazır:** Yeni eklenen sanatçıları `your_spotify_v2`'nin yerleşik MusicBrainz tür zenginleştirmesi tarafından otomatik taranacak şekilde bırakır.

## Hızlı Başlangıç (Docker)

1. Depoyu klonlayın ve imajı oluşturun:
   ```bash
   git clone https://github.com/lvgvs/your-spotify-v2-importer.git
   cd your-spotify-v2-importer
   docker build -t your-spotify-v2-importer:local .
   ```
2. Önbellek, işler, ayarlar ve aktarım öncesi yedekler için bir veri klasörü oluşturun (UID `1000` sahipliğinde):
   ```bash
   mkdir -p ./importer-data && chmod 700 ./importer-data
   ```
3. [`compose.example.yaml`](compose.example.yaml) dosyasındaki `importer` servisini mevcut `your_spotify_v2` Docker Compose dosyanıza ekleyin (MongoDB ve `server` kapsayıcılarıyla aynı Docker ağına bağlı olacak şekilde). `IMPORTER_MONGO_URL`, `IMPORTER_MONGO_DB` ve `IMPORTER_V2_PUBLIC_URL` değişkenlerini kendi kurulumunuza göre düzenleyip başlatın.
4. Tarayıcıdan `http://<sunucunuz>:8787` adresini açın ve ekrandaki adımları izleyin.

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
4. *(İsteğe bağlı)* Kalan şarkıları çekmeden önce 2. adımdaki **Hızlı Mod** ile kendi Spotify kitaplığınızdaki (beğenilen şarkılar, kayıtlı albümler, sahip olduğunuz ve ortak çalma listeleri, takip ettiğiniz sanatçılar ve en çok dinlenen şarkılar/sanatçılar) eşleşen şarkı ve sanatçı fotoğraflarını önceden doldurabilirsiniz.

## Testleri Çalıştırma

Node.js `>= 22` gerektirir. Birim testleri sahte (mock) verilerle çevrimdışı çalışır:

```bash
npm ci
npm test
```

## Lisans

[MIT](LICENSE)
