# Dashboard Live Chat MIJ

Satu halaman untuk lihat chat live **TikTok + Facebook + Shopee** sekaligus. Tidak perlu extension.

## Nyalakan
Klik 2x **`Mulai Dashboard.command`**. Browser otomatis kebuka di http://localhost:3939.
Biarkan jendela Terminal-nya terbuka selama live; tutup = dashboard mati.

(Pertama kali dibuka, macOS mungkin tanya izin: klik kanan file → Open.)

## Sambungkan platform
| Platform | Isi kolom | Perlu isi `.env`? |
|---|---|---|
| TikTok | username akun yang live, mis. `paradisefishing` | Tidak |
| Facebook | kosongkan (otomatis cari live Page) atau link video live | `FB_PAGE_ACCESS_TOKEN` |
| Shopee | Session ID / link live (`...session=123456`) | `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`, `SHOPEE_USER_ID`, `SHOPEE_ACCESS_TOKEN`, `SHOPEE_REFRESH_TOKEN` |

Isi kredensial di file `.env` (contoh di `.env.example`), lalu nyalakan ulang dashboard.

## Catatan
- **TikTok** pakai library tidak resmi (tiktok-live-connector + Euler Stream gratis). Kalau sering gagal connect, isi `EULER_API_KEY`.
- **Shopee** pakai Open Platform `v2.livestream.get_latest_comment_list` (cek tiap 3 detik). Token harus level **user** dari otorisasi Livestream, bukan token shop. Token diperbarui otomatis pakai refresh token dan disimpan di `data/`.
- **Facebook**: nama komentator kadang tidak dikirim Facebook (privasi) → muncul sebagai "Penonton Facebook".
- Pesan berisi pertanyaan (harga, ready, stok, ongkir, COD, "?") dikumpulkan di panel **Pertanyaan pembeli**.
