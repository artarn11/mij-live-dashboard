# Deploy ke VPS (live.moncerindonesiajaya.com)

Dashboard jalan di VPS, dibuka lewat `https://live.moncerindonesiajaya.com`, pakai password.

## 1. DNS
Tambah record **A** `live` → IP VPS (di pengelola domain moncerindonesiajaya.com).

## 2. Siapkan server (sekali)
```bash
# Node 20+ (kalau belum ada)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs nginx certbot python3-certbot-nginx

sudo useradd -r -m -d /opt/mij-live-dashboard mijlive
```

## 3. Upload kode (dari laptop)
```bash
rsync -av --exclude node_modules --exclude .env --exclude data --exclude reports \
  /Users/arta/Projects/mij-live-dashboard/ USER@VPS:/tmp/mij-live/
```
Di VPS:
```bash
sudo rsync -a /tmp/mij-live/ /opt/mij-live-dashboard/
cd /opt/mij-live-dashboard && sudo -u mijlive npm ci --omit=dev
```

## 4. Isi `.env` di VPS
`sudo -u mijlive nano /opt/mij-live-dashboard/.env`, salin dari `.env.example`, lalu isi minimal:
```
PUBLIC_URL=https://live.moncerindonesiajaya.com
DASHBOARD_PASSWORD=<password tim>
SESSION_SECRET=<teks acak panjang>
INGEST_KEY=<teks acak panjang lain>
SHOPEE_REDIRECT=https://live.moncerindonesiajaya.com/api/shopee/callback
```
plus semua key Shopee / TikTok Shop / Facebook yang sudah ada di `.env` laptop.
Bikin teks acak: `openssl rand -hex 24`.

Token yang sudah tersimpan di laptop bisa ikut dipindah (opsional, biar tidak perlu izin ulang):
`data/tiktokshop-token.json`, `data/facebook-token.json`, dan token Shopee di `.env`.

## 5. Jalankan otomatis
```bash
sudo cp deploy/mij-live.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now mij-live
sudo journalctl -u mij-live -f        # lihat log
```

## 6. nginx + HTTPS
```bash
sudo cp deploy/nginx-live.conf /etc/nginx/sites-available/live.moncerindonesiajaya.com
sudo ln -s /etc/nginx/sites-available/live.moncerindonesiajaya.com /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d live.moncerindonesiajaya.com
```

## 7. Daftarkan alamat kembali (callback) di tiap app
| App | Tempat | Isi |
|---|---|---|
| Facebook | developers.facebook.com → app → Facebook Login → Settings → Valid OAuth Redirect URIs | `https://live.moncerindonesiajaya.com/api/facebook/callback` |
| TikTok Shop (Livestreambot) | Partner Center → app → Redirect URL | `https://live.moncerindonesiajaya.com/api/tiktokshop/callback` |
| Shopee | Shopee Open Platform → app → Redirect URL domain | `https://live.moncerindonesiajaya.com/api/shopee/callback` |

Setelah itu, klik tombol izin di tiap kartu sekali saja: langsung balik ke dashboard dan tersambung, tanpa tempel link.

## 8. Session Shopee dari PC live (opsional)
PC yang menjalankan Shopee Live Studio bisa mengirim Session ID otomatis:
```
POST https://live.moncerindonesiajaya.com/api/shopee/session
X-Ingest-Key: <INGEST_KEY>
{"session": "233596544"}
```
Kalau session sama dengan yang sedang tersambung, tidak terjadi apa-apa.

## Update versi baru
Ulangi langkah 3, lalu `sudo systemctl restart mij-live`.

## Catatan
- TikTok kadang lebih ketat ke IP server (datacenter). Kalau sering gagal connect, isi `EULER_API_KEY`.
- Tanpa `DASHBOARD_PASSWORD`, siapa pun yang tahu alamatnya bisa buka dashboard. Wajib diisi di VPS.

## Helper Shopee di PC live (Windows)
Bikin kartu Shopee tersambung sendiri tiap mulai live di Shopee Live Studio, tanpa tempel link.

1. Copy `deploy/shopee-helper.ps1` ke PC live, misalnya ke `C:\mij\shopee-helper.ps1`.
2. **Cek dulu saat sedang live** (tidak mengirim apa-apa, hanya menampilkan temuan):
   ```
   powershell -ExecutionPolicy Bypass -File C:\mij\shopee-helper.ps1 -Scan
   ```
   Kalau di akhir muncul `session 2335…` hijau, helper sudah bisa menemukan sesi. Kalau kuning, kirim hasilnya ke Claude buat disesuaikan.
3. Pasang supaya jalan sendiri setiap PC menyala (Command Prompt sebagai Administrator, ganti KUNCI dengan `INGEST_KEY`):
   ```
   schtasks /create /tn "MIJ Shopee Helper" /sc onlogon /rl limited /tr "powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\mij\shopee-helper.ps1 -Key KUNCI"
   ```
   Hapus lagi: `schtasks /delete /tn "MIJ Shopee Helper" /f`

Helper juga membaca clipboard PC: copy link live Shopee di PC itu = langsung tersambung.
Kalau PC mati lampu, begitu menyala lagi dan login Windows, helper jalan sendiri; dashboard di VPS tetap jalan selama itu.

## Ekstensi TikTok Pin (Chrome di PC live)
TikTok tidak punya API pin. Ekstensi ini menerima perintah Pin dari dashboard dan mengklik Pin produk yang sama di halaman LIVE TikTok.
1. Copy folder `deploy/tiktok-pin-extension` ke PC live (atau ekstrak `mij-tiktok-pin.zip`).
2. Chrome → `chrome://extensions` → nyalakan **Developer mode** → **Load unpacked** → pilih folder `tiktok-pin-extension`.
3. Klik ikon ekstensi 📌 → isi alamat dashboard (`https://live.moncerindonesiajaya.com`) dan kunci (`INGEST_KEY`) → Simpan.
4. Saat live: buka halaman LIVE TikTok yang menampilkan daftar produk dengan tombol Pin, biarkan tetap terbuka.
Produk dicocokkan dari nama (nama Shopee dan TikTok boleh sedikit beda). Kalau tidak yakin, ekstensi tidak mengklik dan dashboard memberi tahu.

## Notifikasi Telegram
Isi di `.env` VPS: `TELEGRAM_BOT_TOKEN` (dari @BotFather) dan `TELEGRAM_CHAT_ID` (ID grup, diawali `-100`). Bot harus sudah dimasukkan ke grup.
Lalu `sudo systemctl restart mij-live`. Yang dikirim:
- ⚠️ kartu live putus lebih dari 2 menit (dan ✅ saat tersambung lagi)
- ⚠️ ekstensi TikTok Pin di PC live tidak terhubung saat TikTok sedang live
- 🏁 ringkasan + link laporan setiap live selesai
