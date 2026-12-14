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

## Proxy per slot

Setiap slot punya mode jaringan sendiri di panel **Slot login Muse →
Jaringan**: **Langsung** (default) atau **Proxy** (SOCKS5/HTTP, host, port,
username/password opsional). AstaMesh tidak menyediakan server proxy —
pemilik membawa endpoint proxy sendiri. Password proxy disimpan terenkripsi
di vault engine, bersifat write-only (UI hanya menampilkan "tersimpan"),
dan tidak pernah muncul di respons API.

Cara kerja: browser slot diarahkan ke forwarder SOCKS5 loopback milik
engine (port acak di 127.0.0.1) yang meneruskan koneksi ke proxy upstream
dengan autentikasi bila ada — kredensial tidak pernah muncul di argumen
proses browser. Alamat localhost/127.0.0.1 selalu dilewatkan langsung
(bypass). Sesi brain Muse server-side (legacy) memakai forwarder yang
sama lewat opsi proxy per konteks Chromium.

**Fail-closed:** sebelum browser/sesi slot dibuka, engine menguji proxy
upstream bisa membuka tunnel ke muse.ai:443. Bila gagal, browser tidak
dibuka dan error ditampilkan — tidak ada fallback diam-diam ke koneksi
langsung. Tombol **Tes koneksi** memeriksa IP keluar (egress) melalui
rute slot itu (layanan echo IP; bisa diganti lewat
`ASTAMESH_PROXY_EGRESS_URL`). Mengubah jaringan slot yang browser/sesinya
sedang terbuka ditolak — tutup dulu browsernya.

## Usage token per kartu akun

Kartu akun menampilkan usage **terpakai** dari aktivitas AstaMesh sendiri:
estimasi token masuk+keluar (chars/4), jumlah pesan, dan terakhir aktif
untuk jendela hari ini, 7 hari, dan total — semua diberi label estimasi.
Angka dicatat per akun per hari (`muse_usage_daily`) setiap run
muse-session selesai maupun gagal.

**Sisa kuota tidak ditampilkan sebagai angka** karena muse.ai tidak
menyediakan endpoint usage/limit yang terverifikasi: probe tanpa sesi
mengembalikan 401 yang identik untuk path nyata maupun path karangan,
sehingga bentuk respons sisa tidak bisa dibuktikan. Kartu menampilkan
"Sisa: tidak disediakan Muse" dan mengandalkan status kuota dari deteksi
brain (Terhubung / Kuota habis / Sesi kedaluwarsa / Belum terhubung).

Slot manual baru tidak dapat menjalankan brain konsumen otomatis. Jika perlu
respons di room, gunakan adapter API model yang resmi; keluaran API bukan
akses ke sesi, riwayat, atau langganan Muse pribadi. Profil dan konfigurasi
legacy tidak dihapus otomatis; endpoint impor cookie dan tes otomatis
mengembalikan 410 untuk akun milik sendiri. Hanya tutup jendela sebelum
menghapus slot dan profilnya melalui UI. Uji otomatis memakai fixture, bukan
akun Muse yang sebenarnya.
