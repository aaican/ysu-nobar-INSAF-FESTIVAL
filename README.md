# ysu-nobar-INSAF-FESTIVAL
NOBAR Film "The Sun Gazer" CGV Cinema Fx Sudirman, Sabtu 26 Des 2026 jam 09.30

Aplikasi web pemesanan tiket **Nobar Amal "The Sun Gazer"** (Yayasan Satu Umat × Silah Ukhuwah Majelis 70).
Harga Rp 100.000 per kursi, sudah termasuk tiket + donasi Palestina.

## Fitur

| Halaman | URL | Keterangan |
|---|---|---|
| Info film | `/` | Tampilan ala halaman info film Netflix: hero poster, detail acara, alur pemesanan, info pembayaran, sisa kursi secara langsung. |
| Data diri | `/pesan` | Pemesan wajib mengisi **nama** dan **nomor WhatsApp** (divalidasi, format Indonesia) sebelum bisa memilih kursi. |
| Pilih kursi | `/kursi` | Denah studio sesuai gambar denah (baris J–B kursi 3–17, baris A kursi 1–18, total **138 kursi**). Nomor kursi bisa diklik langsung, maks. 10 kursi per pesanan, batas waktu memilih 30 menit. Kursi yang sudah dipesan tidak bisa diklik, dan denah diperbarui otomatis tiap 5 detik. |
| Berhasil | `/sukses` | Notifikasi pemesanan berhasil + kode booking, rincian kursi & total, instruksi pembayaran (QRIS / Bank Muamalat 303 911 7070 a.n. Yayasan Satu Umat), tombol konfirmasi via WhatsApp panitia. |
| Admin | `/admin` | Login admin → laporan pemesanan: ringkasan (kursi terjual/tersisa, total tagihan, sudah dibayar), tabel pemesanan dengan pencarian & filter, ubah status (Menunggu pembayaran / Lunas / Dibatalkan — membatalkan pesanan membebaskan kursinya), denah kursi terisi beserta nama pemesan, unduh CSV. |

Kursi tidak mungkin terpesan ganda: server memeriksa ketersediaan dan menyimpan pesanan dalam satu langkah, dan menolak pesanan bila ada kursi yang sudah diambil orang lain.

## Menjalankan

Hanya butuh Node.js 18+ (tanpa dependensi tambahan).

1. Salin `.env.example` menjadi `.env`, lalu isi `ADMIN_PASSWORD` dengan password admin.
   File `.env` tidak ikut masuk git, sehingga password tidak tersimpan di repositori.
2. Jalankan:

```bash
npm start
```

Buka http://localhost:3000 — dashboard admin di http://localhost:3000/admin
(username `ysu70`, password sesuai isi `.env`).

| Variabel | Default | Fungsi |
|---|---|---|
| `PORT` | `3000` | Port server |
| `DATA_DIR` | `./data` | Folder penyimpanan data pemesanan (`db.json`) |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | – (wajib diisi) | Login dashboard admin |

## Struktur

```
server.js          Server HTTP + API (Node.js murni)
event.config.js    Info acara: harga, jadwal, rekening, kontak, maks. kursi per pesanan
seatmap.js         Definisi denah kursi
public/            Halaman web (index, pesan, kursi, sukses, admin), CSS, JS, gambar
test/              Uji API (npm test)
.env.example       Contoh konfigurasi (salin menjadi .env)
data/db.json       Data pemesanan (dibuat otomatis, tidak masuk git)
```

## Catatan

- Data disimpan dalam file JSON di server. Cadangkan `data/db.json` secara berkala. Hosting yang file sistemnya
  tidak permanen (mis. serverless) tidak cocok tanpa mengganti penyimpanan ke database.
- Pembayaran tidak terverifikasi otomatis; panitia menandai pesanan sebagai **Lunas** dari dashboard setelah
  menerima bukti transfer.
- Jalankan di belakang HTTPS saat dipakai publik.
