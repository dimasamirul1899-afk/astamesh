# Proxy server Muse, login lokal, dan perbaikan batas akses

Tanggal: 2026-12-15 (Asia/Jakarta).
Status: DISETUJUI pengguna pada 2026-12-15; implementasi selesai 2026-12-15 di PC kantor (Task 1–5, commit 3281ad5, faa21e4, f1561e6, 9dcbf53 + commit final dokumentasi/verifikasi). Belum di-push dan belum di-deploy: verifikasi akhir + deploy oleh koordinator. Panduan operator: docs/MUSE-SERVER-PROXY.md. Penerimaan cookie akun nyata tetap memerlukan login pengguna.

## Tujuan dan keputusan pengguna

Pengguna meminta audit proyek serta perbaikan bug, terutama proxy bawaan untuk
agent Muse agar pengguna aplikasi tidak perlu menyiapkan proxy. Pengguna memilih:
"browser lokal, yg dicatat vps/server ku cookies loginnya".

Alur yang dirancang: login secara manual melalui browser lokal aplikasi desktop
atau Android, kirim cookie sesi lewat HTTPS ke akun Muse milik pengguna tersebut,
simpan terenkripsi di server, lalu jalankan agent Muse melalui proxy bawaan server.
Password login Meta tidak dikumpulkan. Kredensial proxy penyedia tetap di server.

Pilihan implementasi yang diajukan penulis: browser login lokal menggunakan koneksi
perangkat; hanya aktivitas Muse di server memakai proxy bawaan. Ini tidak menjamin
IP login sama dengan IP agent. Sesi harus diverifikasi dari server; bila Muse menolak
cookie dari perangkat/IP berbeda, jangan tampilkan sukses atau diam-diam pindah ke
login jarak jauh. Tampilkan alasan dan pilihan hubungkan ulang. Penerimaan cookie
akun nyata belum diuji karena memerlukan login pengguna.

## Pendekatan yang dipertimbangkan

1. **Browser login server + proxy server.** Menggunakan remote-login yang sudah ada;
   proxy tidak perlu dibagikan. Tidak dipilih: pengguna ingin browser lokal.
2. **Browser lokal + impor cookie + proxy khusus aktivitas server.** Dipilih sesuai
   jawaban pengguna; mempertahankan arsitektur native yang sudah ada. Konsekuensi:
   penerimaan sesi lintas perangkat/IP perlu verifikasi nyata. Direkomendasikan.
3. **Browser lokal lewat relay server terautentikasi.** Bisa menyamakan jalur keluar
   tanpa membagikan password penyedia, tetapi menambah layanan tunnel, protokol
   native, pembatasan tujuan, kuota, dan operasi server. Ditunda; bukan prasyarat
   pendekatan 2 dan bukan pekerjaan yang diam-diam ditambahkan.

## Bukti audit dan batas cakupan

Audit awal meliputi struktur workspace dan dokumentasi, router/auth/vault,
brain factory dan eksekusi, proxy/VPN Muse, browser dan cookie Muse, remote login,
native desktop/Android, device agent, konfigurasi Nginx, serta suite tes yang ada.
Ini bukan pernyataan bahwa seluruh jalur aplikasi telah bebas bug.

### Temuan terkonfirmasi melalui reproduksi

- `muse-proxy.ts:playwrightProxy` memberikan username/password SOCKS5 langsung ke
  Playwright. Pemanggilan Chromium dengan opsi tersebut ditolak sebelum navigasi:
  `Browser does not support socks5 proxy authentication`. Preflight TCP/cek IP bisa
  berhasil karena memakai pustaka SOCKS yang berbeda, sehingga hasil tes proxy
  tidak membuktikan browser bisa dibuka.
- Dari komputer pengembangan, GET `https://muse.ai/` langsung, melalui HTTP 8443,
  dan melalui SOCKS5 1080 semuanya menghasilkan HTTP 200 dengan validasi TLS
  berhasil. Chromium melalui HTTP 8443 juga memperoleh HTTP 200 dengan judul
  `Muse — Your Personal AI Agent from Meta`. Ini belum membuktikan konektivitas VPS,
  login Meta, pengiriman chat, atau penerimaan cookie akun pengguna.
- `parseDefaultProxyEnv` menolak URL HTTP valid dengan port eksplisit 80 karena
  WHATWG URL mengosongkan port default dan kode menganggapnya port 0.
- Pada fixture proxy HTTP yang menutup koneksi sebelum menjawab CONNECT, promise
  `connectThroughProxy` masih pending. Implementasi tidak menangani `end`/`close`
  sebelum handshake selesai; timeout soket bukan deadline absolut operasi.

### Temuan dari penelusuran kode yang harus ditutup dan diberi tes regresi

- `muse-accounts.ts:proxyDefaultAvailable`, `proxyConfig`, dan `resolveProxy`
  membatasi `ASTAMESH_DEFAULT_PROXY` pada pemilik engine. Pengguna SaaS biasa tidak
  otomatis mendapatkan proxy server. Ini perilaku lama yang sengaja dites,
  bukan alasan cukup untuk sekadar menghapus pemeriksaan owner.
- `/api/muse-accounts/:id/proxy-for-native` mengembalikan password proxy kepada
  sesi pemilik akun. Jika default server diperluas tanpa pemisahan sumber, rahasia
  penyedia akan dibagikan ke semua klien. Sumber proxy server harus dikecualikan.
- `brains/index.ts` mengambil secret dari namespace global bila secret agent
  tidak ada, dengan nama secret dan base URL yang bisa diatur pemilik workspace.
  Tidak ada pemeriksaan pemilik engine pada pembacaan tersebut. Cookie Muse juga
  saat ini berada dalam namespace global. Ini melanggar batas secret antar tenant.
  Temuan ini berdasarkan aliran kode; belum diuji sebagai eksploitasi end-to-end.
- Pembuatan brain `cli` dan persetujuan `cli.run` hanya memerlukan owner workspace.
  Hub kemudian menjalankan command/args di server. `gemini-cli` juga meneruskan
  override command/extraArgs dari konfigurasi agent ke service. Owner workspace
  tidak boleh memperoleh hak menjalankan program arbitrer pada host engine.
  Ini juga berdasarkan aliran kode; tidak ada eksekusi serangan terhadap server.
- `findChromiumPath` hanya mencari cache `.cache/ms-playwright` dan beberapa layout
  lama. Chrome/Edge terpasang di Windows ini tidak ditemukan tanpa env override.
- Nginx membatasi body 10 MB, sedangkan endpoint sinkron profil mengizinkan 80 MB.
  Arsip besar akan ditolak sebelum sampai ke validasi aplikasi. Sinkron profil
  bukan jalur default desain cookie-only ini.

### Baseline verifikasi

- `npm test`: core 23 lulus; server 202 lulus, 14 gagal, satu suite gagal dimuat
  (total 5 file gagal dan 19 lulus). Kegagalan browser termasuk executable Chromium
  tidak ditemukan. Tes web tidak dijalankan oleh rantai root setelah server gagal.
- Tes web dijalankan terpisah: 4 lulus; suite Markdown gagal dimuat karena
  `react-markdown` belum tersedia di node_modules.
- `npm run build`: core berhasil, server gagal karena `wireshade` belum tersedia
  dan tipe terkait tidak terselesaikan; build web dalam rantai belum berjalan.
- Kedua dependensi tercatat di manifest dan lockfile. Ini ketidaklengkapan instalasi
  lokal, bukan bukti dependensi tidak dideklarasikan.
- Pengujian ulang empat suite Muse dengan `ASTAMESH_CHROMIUM_PATH` menunjuk Chrome
  terpasang: seluruh 44 kasus lulus; 3 file lulus dan 1 file gagal pada teardown
  `muse-remote-login.test.ts:216` karena EPERM saat menghapus folder sementara.
  Jadi perintah pengujian ulang tetap gagal, bukan keseluruhan suite hijau.
  `WsHub.close` memulai remoteLogin.closeAll tanpa await; buildApp.close juga tidak
  menunggu operasi ini secara eksplisit. Urutan shutdown perlu direproduksi dengan
  fixture close tertunda sebelum menetapkan penyebab pasti kunci folder Windows.

## Rancangan perubahan

### A. Batas akses server dan secret lebih dahulu

1. Batasi brain generic CLI pada pemilik engine, baik create/update maupun tepat
   sebelum eksekusi. Konfigurasi lama non-owner harus gagal tertutup; persetujuan
   workspace tidak dapat mengesampingkan batas ini. Device agent yang memang
   dipasangkan pengguna adalah sistem terpisah dan tidak diubah menjadi CLI host.
2. Gemini CLI untuk pengguna biasa tetap diperbolehkan dengan akun miliknya, model,
   dan executable yang ditentukan operator. Tolak override command/extraArgs
   berisiko dari tenant di API dan runtime. Tetapkan allowlist opsi publik; opsi
   operator berasal dari konfigurasi server, bukan payload pengguna.
3. API brain membaca API key milik agent saja untuk tenant biasa. Jika kompatibilitas
   global API key operator dipertahankan, batasi pada agent milik pemilik engine dan
   nama API key yang diizinkan. Secret internal tidak dapat dipilih lewat apiKeySecret.
4. Pindahkan cookie Muse ke namespace vault internal khusus. Migrasikan cookie lama
   secara transaksional dan idempoten, lalu hapus salinan global setelah tersimpan.
   Pembacaan cookie selalu melalui manager yang memeriksa kepemilikan akun.
5. Tambahkan tes negatif berbasis secret dummy dan process/fetch stub lokal, serta
   tes bahwa akun sah tetap dapat menjalankan model dengan kredensial miliknya.

### B. Proxy Muse yang dikelola server

- Tambahkan konfigurasi operator `ASTAMESH_MUSE_SERVER_PROXY` terpisah dari
  `ASTAMESH_DEFAULT_PROXY` lama. Nilai nyata disimpan hanya dalam konfigurasi rahasia
  deployment. Contoh dokumentasi memakai placeholder; tidak ada password, token
  usage, atau cookie asli di Git, bundel web/native, respons API, atau log.
- Tambahkan mode jaringan eksplisit `server-proxy` pada kontrak core/server/web.
  Bila konfigurasi operator tersedia, akun brain Muse baru tanpa profil pengguna
  otomatis memakai mode ini untuk semua pengguna. Profil default pribadi yang
  sudah dipilih pengguna tetap dihormati. Slot manual lokal mempertahankan perilaku
  lama. Mode ini memakai hanya konfigurasi server, bukan profil tenant.
- Akun lama tidak dimigrasikan diam-diam dari direct/VPN/proxy karena kode lama tidak
  menyimpan apakah direct dipilih eksplisit. Sediakan aksi sekali klik "Gunakan
  proxy server" untuk akun lama; tidak membutuhkan pengguna mengisi host/password.
- Mode server-proxy tanpa konfigurasi valid atau dengan koneksi gagal menghasilkan
  error terstruktur dan tidak fallback ke direct. Menonaktifkan env tidak mengubah
  diam-diam IP akun yang sudah memilih mode ini.
- Gunakan HTTP pada port 8443 untuk penyedia yang diberikan. Jangan mengasumsikan
  port 8443 berarti skema `https://`: parameter pengguna menyebut HTTP dan uji HTTP
  CONNECT berhasil. TLS koneksi ke situs tujuan tetap diverifikasi.
- Proxy dipasang per browser/context Muse saja. Jangan mengatur proxy OS,
  `HTTP_PROXY`, `HTTPS_PROXY`, Nginx forward proxy, fetch global, atau agent lain.
- API config hanya mengekspos ketersediaan, validitas, dan label "Proxy server Muse".
  Endpoint native untuk akun mode server-proxy memberikan `{mode:'direct',proxy:null}`
  sebagai instruksi jaringan login lokal, dengan metadata tambahan bahwa eksekusi
  server dikelola proxy. Jangan mengembalikan kredensial server, bahkan kepada owner.
  Endpoint akun tetap menyatakan jaringan eksekusi yang sebenarnya `server-proxy`.
- UI membedakan "Login di perangkat" dari "Jaringan agent di server" agar tidak
  mengesankan keduanya melalui IP yang sama. Pengaturan proxy pribadi tetap sebagai
  opsi lanjutan; tidak wajib bagi akun baru.

### C. Login lokal dan cookie server

- Gunakan kembali nativeLoginCookies, plugin desktop/Android, dan session-import.
  Untuk server-proxy, login lokal tidak memasang proxy global WebView atau relay
  berkredensial penyedia. Profil proxy pribadi eksplisit mempertahankan jalurnya.
- Cookie hanya diimpor ke akun milik sesi pengguna, difilter ke domain Muse yang
  sesuai, disimpan terenkripsi, lalu diverifikasi melalui proxy server.
- Mode default adalah cookie: browser server efemeral saat verifikasi/eksekusi.
  Tidak otomatis mengunggah profil browser penuh. Fallback sinkron profil yang
  sudah ada hanya digunakan jika dipilih pengguna dan dijelaskan isinya.
- Jika cookie tidak diterima, tampilkan status yang membedakan sesi kedaluwarsa,
  proxy gagal autentikasi, jaringan gagal, dan UI Muse berubah. Jangan mengklaim
  akun connected hanya karena cookie hatch_sess ditemukan di perangkat.
- Web SPA biasa tidak dapat mengambil cookie HttpOnly dari muse.ai lintas origin.
  Login lokal otomatis berlaku pada aplikasi native yang memiliki bridge browser.
  Web biasa tetap menggunakan pilihan login yang sudah tersedia; pembangunan
  ekstensi browser atau protokol handoff baru berada di luar cakupan ini.

### D. Bug transport proxy dan dukungan lingkungan

- Tangani CONNECT `end`, `close`, error, deadline absolut, header terlalu besar,
  dan sisa data setelah header. Selesaikan promise tepat sekali dan bersihkan
  listener/timer/socket pada kegagalan. Jangan membocorkan auth pada error.
- Terima default port HTTP 80; tetap validasi protokol, host, port dan userinfo.
- SOCKS5 berpassword untuk profil pribadi memerlukan relay loopback server tanpa
  auth browser yang mengautentikasi upstream. Gunakan connectThroughProxy sebagai
  transport; batasi listener ke 127.0.0.1, tutup soket aktif saat context ditutup,
  dan jangan fallback direct. Tes harus benar-benar menavigasi browser, bukan hanya
  memeriksa IP menggunakan pustaka SOCKS.
- Perbaiki deteksi browser sesuai platform/cache Playwright dan Chrome/Edge lokal,
  dengan env operator sebagai prioritas. Hindari unduhan browser diam-diam.
- Perbaiki siklus penutupan remote login: shutdown menunggu handle browser/CDP
  selesai ditutup sebelum database dan direktori fixture dibersihkan; uji dengan
  close tertunda. Jangan menutupi kegagalan EPERM dengan mengabaikan cleanup.
- Pulihkan dependensi sesuai lockfile pada tahap implementasi. Jangan mengganti
  versi atau menghapus fitur VPN/Markdown hanya agar build terlihat lulus.
- Jika sinkron profil tetap disediakan, samakan batas Nginx khusus route dengan
  batas aplikasi; jangan menaikkan batas semua endpoint tanpa kebutuhan.

## Validasi yang menjadi kriteria penerimaan

- User biasa dapat membuat akun Muse baru dan langsung mendapat proxy server.
- Native login pada akun tersebut menerima nol kredensial penyedia dan tetap lokal.
- Cookie tersimpan terenkripsi, tidak muncul di API/log, hanya dapat dipakai akun
  milik pengguna, dan server memverifikasinya melalui proxy.
- Proxy HTTP terautentikasi dan SOCKS5 terautentikasi diuji dengan fixture browser;
  salah password, koneksi putus, timeout, dan konfigurasi invalid gagal tertutup.
- Akun lama, profil pribadi, VPN, mode lokal, dan agent lain tidak berubah diam-diam.
- Tenant biasa tidak dapat menjalankan CLI host atau memakai secret global/internal;
  tes meliputi konfigurasi baru, konfigurasi legacy, perubahan config dan runtime.
- Semua suite core/server/web serta build diperiksa kembali setelah dependensi
  benar. Tes native dijalankan sesuai toolchain yang tersedia; keterbatasan dilaporkan.
- Uji di VPS mengulang HTTP/TLS/egress dan satu login manual + chat Muse milik
  pengguna sebelum klaim produksi berhasil. Saat ini akses administrasi deployment
  belum ditetapkan; repo hanya memuat konfigurasi Nginx dan petunjuk topologi lama.

## Batas pekerjaan dan urutan

Perbaikan keamanan server didahulukan, kemudian proxy terkelola dan alur cookie,
transport/browser, lalu verifikasi integrasi. Detail penamaan helper, pemecahan
modul, dan fixture diserahkan kepada implementer dengan TDD, YAGNI, dan DRY.
Tidak ada pembuatan VPS baru, pembelian layanan, penggantian proxy OS, unggah cookie
akun nyata, deployment, atau publikasi kredensial selama tahap desain ini.

Setelah dokumen disetujui, buat rencana implementasi di docs/superpowers/plans/,
jalankan implementasi dan review terpisah, lalu laporkan bukti verifikasi beserta
hal yang masih memerlukan akses server atau login manual pengguna.

## Referensi

- [Playwright: proxy jaringan](https://playwright.dev/docs/network): username dan
  password didokumentasikan untuk proxy HTTP(S).
- [Chromium: dukungan proxy](https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md):
  Chromium tidak mendukung autentikasi SOCKSv5 secara langsung.
