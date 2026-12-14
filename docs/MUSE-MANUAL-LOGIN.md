# Slot login Muse manual

## Batas implementasi: slot login manual lokal

`POST /api/muse-accounts` kini hanya membuat slot. Pada komputer desktop
terpercaya, set `ASTAMESH_MUSE_MANUAL_LOCAL=1` dan
`ASTAMESH_MUSE_BROWSER_PATH` ke path absolut executable Chromium/Chrome/Edge,
lalu jalankan engine dengan listener loopback (mis. `127.0.0.1`) dan buka UI
lokal sebagai pemilik engine. Gunakan **Buka login Muse** untuk membuka
`https://muse.ai/` di profil yang berbeda untuk setiap slot. Masukkan email
dan verifikasi akun Meta langsung di situs resmi. Browser mengelola sesi
sendiri; AstaMesh tidak membaca sesi, melakukan tes prompt, atau mengimpor
cookie. Host publik, reverse proxy, dan mesin headless tidak didukung untuk
login lokal. Jangan aktifkan opsi ini pada deployment publik.

Slot manual baru tidak dapat menjalankan brain konsumen otomatis. Jika perlu
respons di room, gunakan adapter API model yang resmi; keluaran API bukan
akses ke sesi, riwayat, atau langganan Muse pribadi. Profil dan konfigurasi
legacy tidak dihapus otomatis; endpoint impor cookie dan tes otomatis
mengembalikan 410 untuk akun milik sendiri. Hanya tutup jendela sebelum
menghapus slot dan profilnya melalui UI. Uji otomatis memakai fixture, bukan
akun Muse yang sebenarnya.
