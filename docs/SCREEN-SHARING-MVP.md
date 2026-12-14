# Streaming layar AstaMesh (MVP lihat saja)

Dasar: `docs/SCREEN-STREAMING-PLAN.md`. MVP memakai WebRTC browser-ke-browser
dan memilih signaling HTTP terautentikasi untuk tetap terpisah dari relay
perintah perangkat. Engine hanya menerima offer/answer/ICE, bukan frame video.

## Menjalankan di staging

1. Set `ASTAMESH_SCREEN_SHARE=1` pada engine (default mati). Lakukan build web
   dan server. Jalankan dengan HTTPS untuk host di luar localhost.
2. Buka **Perangkat → Streaming layar** di Chrome/Edge desktop pada PC yang
   ingin berbagi. Klik **Buat sesi host**. Di perangkat kedua, login sebagai
   **pengguna yang sama** dan pilih workspace yang sama. Masukkan kode sekali
   pakai, lalu klik **Lihat layar**.
3. Di PC host klik **Pilih layar dan izinkan** dan pilih layar/jendela/tab
   melalui dialog browser. Penonton tidak dapat mengaktifkan capture. Salah satu
   sisi dapat menghentikan sesi; menutup halaman host atau memakai Stop
   bawaan browser menghentikan track lokal. Tidak ada audio, rekaman,
   transfer file, kendali input, atau berbagi tanpa ada host.
4. Untuk lintas NAT, konfigurasi opsional `ASTAMESH_SCREEN_STUN_URLS` dan
   `ASTAMESH_SCREEN_TURN_URLS` (dipisah koma) serta
   `ASTAMESH_SCREEN_TURN_SECRET` di engine. Pada coturn gunakan mode shared
   secret dengan secret yang sama. Secret tidak dikirim ke klien;
   kredensial relay berlaku hingga sesi berakhir. Tanpa TURN, koneksi lintas
   NAT tidak dijamin. Konfigurasi coturn, pembatasan tujuan relay, kapasitas,
   port/firewall, TLS, dan kuota bandwidth harus diverifikasi di staging.

## Batas dan bukti

- Kode undangan kedaluwarsa 2 menit; capture maksimal 15 menit. Setiap sesi
  hanya 1 penonton; capability host/viewer terpisah dan berjalan di memori.
  Kedua pihak butuh sesi pengguna yang valid di workspace yang sama.
- Lampirkan bukti uji sebelum mengaktifkan di produksi: perangkat asing tidak
  dapat bergabung, penonton tidak dapat menyetujui capture, layar benar-benar
  muncul, dan Stop memutus track. Jangan gunakan konten pribadi untuk QA.
- Otomasi HTTP/kontrak: `npm test`. Smoke Chromium sintetis:
  `npm run build`, lalu `node tools/smoke-screen-share.mjs` dengan browser
  Playwright terpasang atau `ASTAMESH_SMOKE_CHROMIUM` menunjuk binary Chromium.
  Smoke mengganti hanya pemilih layar dengan canvas, tidak menangkap desktop.
- Tauri dan Capacitor tidak dijanjikan sebagai host. Uji browser di dua jaringan
  berbeda dengan relay nyata sebelum klaim kompatibilitas WAN. Peluncuran
  native unattended, kontrol mouse/keyboard, dan multi-penonton di luar MVP.
- Rollback: nonaktifkan flag dan restart engine. Tidak ada migrasi data.
