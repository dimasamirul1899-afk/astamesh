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

## VPN WireGuard untuk slot Muse

Di aplikasi Tauri dengan engine lokal, login manual aktif secara bawaan dan aplikasi mencari browser yang terpasang. Jika menjalankan engine dari kode sumber, ikuti pengaturan lokal di atas. Masuk sebagai pemilik engine. Gunakan passphrase pribadi untuk vault.

1. Unduh profil WireGuard `.conf` dari penyedia VPN yang Anda gunakan. Contohnya ada di [panduan Proton VPN](https://protonvpn.com/support/wireguard-configurations). AstaMesh menyertakan klien WireGuard. Akses ke jaringan VPN berasal dari profil tersebut.
2. Buka **Agent → Slot login Muse → Impor profil utama**. Cukup sekali untuk seluruh slot milik Anda yang memakai VPN utama, termasuk slot yang dibuat kemudian.
3. Buat slot, lalu pilih **Tes koneksi**. Hasilnya menampilkan IP keluar dan total waktu pemeriksaan. Label **Profil utama tersimpan** hanya menandakan file sudah diimpor.
4. Pilih **Buka login Muse**. Engine menghubungkan VPN dan memeriksa koneksi TCP ke `muse.ai:443` sebelum membuka Chromium. Jika gagal, periksa apakah profil masih berlaku, jaringan mengizinkan UDP ke penyedia, dan DNS profil mendukung TCP.
5. Untuk jalur mandiri, pilih **Atur jaringan → Impor profil khusus** dengan kunci klien berbeda pada slot itu. Gunakan **Hapus profil khusus** untuk kembali ke profil utama. Pilih **Gunakan koneksi langsung** hanya jika memang ingin memakai jaringan perangkat.

### Batas dan siklus koneksi

- File maksimum 32 KiB. Profil harus berisi satu `[Interface]` dengan `PrivateKey`, `Address` dan `DNS` IPv4, serta satu `[Peer]` dengan `PublicKey`, `Endpoint` berupa nama host atau IPv4 dan port, serta `AllowedIPs` yang mencakup `0.0.0.0/0`. Kunci tambahan `PresharedKey` dan `PersistentKeepalive` didukung. Engine mengabaikan skrip dan pengaturan rute sistem.
- Setiap slot memiliki direktori browser dan port SOCKS5 acak di `127.0.0.1`. [WireShade](https://github.com/lkathke/WireShade) menghubungkan port itu ke WireGuard di proses engine. Tidak perlu memasang server proxy, driver VPN atau mengubah jaringan perangkat. Gunakan pada desktop tepercaya karena aplikasi lokal lain bisa menjangkau port tersebut selama sesi aktif.
- Trafik web TCP dan DNS tujuan situs melewati tunnel. Nama host server VPN sendiri dapat diresolusi lewat DNS perangkat. Chromium mengecualikan loopback, menonaktifkan QUIC, membatasi UDP WebRTC dan memakai [aturan resolusi nama untuk SOCKS5](https://www.chromium.org/developers/design-documents/network-stack/socks-proxy/). Cakupan ini terbatas pada browser slot. Agent lain dan streaming layar tetap memakai jalur masing-masing.
- Slot dengan profil yang sama berbagi tunnel dan dapat memiliki IP keluar sama. Profil berbeda juga dapat keluar melalui IP yang sama jika penyedia menggunakan NAT. Engine menolak pemakaian serentak kunci yang sama dengan konfigurasi berbeda.
- Saat browser ditutup, engine menutup port slot. Tunnel ditutup setelah pengguna terakhirnya selesai. Untuk mengubah profil, tutup sesi yang memakainya dan tunggu tes selesai. Menghapus slot menghapus profil khususnya. Profil utama disimpan sampai Anda menghapusnya di panel.
- Engine menyimpan data profil terenkripsi di vault terpisah dari kunci API agent. UI tidak menerima kunci kembali. Simpan file asli dengan aman. Endpoint impor profil, perubahan jaringan dan tes IP hanya menerima sesi pemilik di engine lokal dengan pemeriksaan origin yang sama seperti login.
- Tes VPN melakukan pemeriksaan TCP ke Muse dan permintaan IP melalui jalur VPN. Tes mode langsung hanya memeriksa IP. Layanan bawaan adalah `https://api.ipify.org?format=json`. Untuk memakai layanan sendiri, set `ASTAMESH_MUSE_EGRESS_URL`. Nama lama `ASTAMESH_PROXY_EGRESS_URL` masih diterima.

### Migrasi

Slot baru, slot pemilik engine yang sudah ada dan slot proxy lama memakai mode VPN. Profil browser yang ada tetap tersimpan. Kolom proxy dan rahasia lama tidak dibaca untuk jaringan baru. Akun lama milik pengguna selain pemilik engine yang sebelumnya memakai mode langsung tetap menggunakan jalur tersebut. Slot lama dengan proxy tanpa profil VPN akan berhenti sampai tersedia profil yang sesuai. Pengaturan VPN melalui UI tersedia untuk pemilik engine lokal saja.

API memakai `POST /api/muse-accounts/vpn` untuk profil utama, `PATCH /api/muse-accounts/:id/network` untuk mode dan profil slot, serta `POST /api/muse-accounts/:id/network/test` untuk pengecekan. Klien lama dengan endpoint `/proxy` perlu diperbarui.

### Perbandingan proyek

| Referensi | Pola yang relevan dan keputusan AstaMesh |
| --- | --- |
| [MuseDesk](https://github.com/Uki1206/muse-desk), [multi-agent-account-manager](https://github.com/ldjx7/multi-agent-account-manager) | Isolasi penyimpanan per akun. AstaMesh mempertahankan direktori Chromium sendiri untuk tiap slot. |
| [Muse Launcher](https://github.com/seekstars306/muse-launcher), [Muse Switcher](https://github.com/lucaisgrowing/muse-switcher) | Rute per akun serta pengujian waktu koneksi. AstaMesh mengecek IP dan konektivitas melalui profil WireGuard yang dipilih. |
| [Musenatix](https://github.com/fnatyx/musenatix) | VPN dan cek IP tercantum sebagai fitur Pro. Materi publik hanya memperlihatkan deskripsi produk dan gambar. |
| [MuseLink](https://github.com/Aenvo/MuseLink), [Muse4AI](https://github.com/andrew-babo/muse4ai) | Pemisahan izin dan identitas agent dari akun. Profil jaringan mengikuti pemilik dan slot, terpisah dari ruang percakapan. |
| [Magpie Muse Web](https://github.com/JohnWangggg/magpie-muse-web) | Menyediakan pengaturan proxy pada engine. AstaMesh mempertahankan pilihan jalur per slot dan memblokir login ketika VPN gagal. |
| [wireproxy](https://github.com/windtf/wireproxy), [WireShade](https://github.com/lkathke/WireShade) | Keduanya menghubungkan aplikasi ke WireGuard melalui SOCKS. Integrasi Node.js WireShade membuat engine dapat mengatur umur koneksi bersama sesi browser. |
| [A2A](https://github.com/a2aproject/A2A), [agent-room](https://github.com/robinAKL/agent-room), [coturn](https://github.com/coturn/coturn), [Pion](https://github.com/pion/webrtc) | Komunikasi agent dan pengiriman media berada di luar jalur browser Muse. Tidak ada perubahan pada protokol room atau streaming. |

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
