# Proxy Server Muse — Panduan Operator

Dokumen ini menjelaskan cara mengaktifkan **Proxy server Muse**
(`ASTAMESH_MUSE_SERVER_PROXY`): proxy terkelola operator yang dipakai
engine untuk menjalankan aktivitas Muse di server, sementara login
tetap dilakukan pengguna di perangkatnya sendiri.

## Prinsip

- **Login di perangkat.** Pengguna login Muse di browser lokal /
  aplikasi native miliknya. Kata sandi Meta tidak pernah diminta atau
  dikirim ke server; yang diunggah hanya cookie sesi, tersimpan
  terenkripsi di vault server (namespace internal `muse-cookies`).
- **Eksekusi di server.** Agent Muse berjalan di engine dan keluar
  lewat proxy server. Kredensial proxy penyedia hanya hidup di
  konfigurasi server — tidak pernah tampil di API, UI, payload
  aplikasi native, atau log.
- **Fail-closed.** Bila proxy server terkonfigurasi tapi tidak valid
  atau tidak terjangkau, eksekusi Muse gagal dengan error terbaca
  (`proxy_unreachable` / `proxy_auth_failed`). Tidak ada peralihan
  diam-diam ke koneksi langsung.
- UI membedakan dua hal ini secara eksplisit: "Login di perangkat"
  dan "Jaringan agent di server".

## Konfigurasi

Atur variabel lingkungan pada proses engine (file `.env` di server,
izin file `600`, tidak pernah di-commit):

```text
ASTAMESH_MUSE_SERVER_PROXY=http://USERNAME:PASSWORD@HOST:8443
```

- Skema yang diterima: `http://` atau `socks5://`, dengan atau tanpa
  username/password. Port boleh dikosongkan (HTTP = 80, SOCKS5 = 1080).
- Nilai contoh di atas hanya placeholder. Ganti dengan host/port dan
  kredensial penyedia proxy milik operator.
- Variabel terkait yang sudah ada sebelumnya tetap bekerja:
  `ASTAMESH_DEFAULT_PROXY` (proxy bawaan khusus pemilik engine) dan
  profil proxy per pengguna.

Setelah mengubah `.env`, restart engine:

```bash
pm2 restart astamesh-engine --update-env
pm2 save
```

Verifikasi proses benar-benar berganti (PID baru) dan health OK:

```bash
pm2 jlist | grep -A2 astamesh-engine
curl -s https://mesh.astastore.id/api/health
```

## Perilaku akun

| Situasi | Mode jaringan akun |
| --- | --- |
| Akun brain baru, pengguna punya profil proxy default | `proxy` (profil default pengguna menang) |
| Akun brain baru, proxy server terkonfigurasi | `server-proxy` ("Proxy server Muse") |
| Akun brain baru, pemilik engine + `ASTAMESH_DEFAULT_PROXY` | `proxy` (bawaan engine) |
| Akun brain baru, tanpa konfigurasi apa pun | `direct` |
| Slot login manual baru | `vpn` (perilaku lama dipertahankan) |
| Akun lama dengan pilihan eksplisit direct/VPN/proxy | **tidak berubah** — tidak ada migrasi diam-diam |

Akun lama dapat beralih satu klik lewat tombol **"Gunakan proxy
server"** di panel jaringan akun Muse (tampil bila proxy server
terkonfigurasi). Mode dapat diganti kembali kapan saja lewat
**Atur jaringan**.

Bila `ASTAMESH_MUSE_SERVER_PROXY` dihapus atau menjadi tidak valid:

- Akun `server-proxy` tetap tercatat sebagai `server-proxy`; eksekusi
  dan Tes koneksi gagal fail-closed dengan pesan yang menyebut
  variabelnya.
- Login lokal (aplikasi native / browser slot lokal) tetap bisa
  dilakukan: endpoint native mengembalikan instruksi
  `{mode: 'direct', proxy: null, serverManaged: true}` tanpa host,
  username, atau password proxy.
- API konfigurasi hanya mengekspos boolean `hasServerProxy` dan
  `serverProxyInvalid`.

## Login native vs eksekusi server

- Aplikasi desktop/Android meminta `GET /api/muse-accounts/:id/proxy-for-native`.
  Untuk akun terkelola jawabannya selalu direct + `serverManaged: true`,
  sehingga jendela login lokal memakai koneksi perangkat pengguna.
- Browser slot lokal di engine desktop pemilik juga memakai koneksi
  perangkat untuk akun terkelola.
- Semua jalur eksekusi di server (browser login jarak jauh, sesi
  agent, verifikasi akun, Tes koneksi) memakai proxy server.
- SOCKS5 berpassword didukung penuh di server: browser memakai relay
  HTTP loopback lokal (127.0.0.1) yang meneruskan ke SOCKS5 dengan
  kredensial server; Chromium tidak pernah menerima kredensial itu.

## Verifikasi HTTPS dan cookie

1. Pastikan situs dilayani HTTPS dan cookie sesi Muse terbit untuk
   domain `muse.ai` (login lokal di perangkat pengguna).
2. Setelah login lokal, aplikasi mengunggah cookie sesi; server
   menyimpannya terenkripsi di vault. Periksa status akun menjadi
   `connected` di panel Akun Muse.
3. Jalankan **Tes koneksi** pada akun: IP keluar harus IP egress
   proxy server (bukan IP server), mode terbaca `server-proxy`.
4. Buat agent Sesi Muse dan kirim pesan di room: balasan harus
   datang lewat sesi tersebut.
5. Bila status `expired`, ulangi login lokal — cookie sesi lama
   tidak lagi diterima Muse.

## Smoke check VPS

```bash
# Health + root
curl -s https://mesh.astastore.id/api/health
curl -sI https://mesh.astastore.id/ | head -1

# Konfigurasi proxy server terbaca (hanya boolean; butuh token sesi)
curl -s https://mesh.astastore.id/api/muse-accounts/config \
  -H "Authorization: Bearer <TOKEN_SESI>"

# Log engine bersih dari error proxy berulang
pm2 logs astamesh-engine --lines 50 --nostream
```

Cek tambahan:

- `client_max_body_size 80m` hanya berlaku pada route
  `POST /api/muse-accounts/:id/profile-sync` (sinkron profil dari
  aplikasi); route lain tetap 10m. Lihat `deploy/nginx-astamesh.conf`.
- Setelah deploy, verifikasi PID pm2 berubah dan unduhan aplikasi
  menunjuk versi yang sama dengan engine.

## Rollback

1. Hapus atau kosongkan `ASTAMESH_MUSE_SERVER_PROXY` di `.env`.
2. `pm2 restart astamesh-engine --update-env && pm2 save`.
3. Akun `server-proxy` akan fail-closed sampai operator mengganti
   mode akun (Langsung/Proxy/VPN) atau mengaktifkan kembali proxy
   server. Akun lain tidak terpengaruh.
4. Untuk rollback kode: deploy ulang build sebelumnya dari backup
   database pra-deploy; mode `server-proxy` yang tersimpan di akun
   dibaca versi lama sebagai VPN, jadi ganti mode akun terkelola ke
   `direct`/`proxy` sebelum rollback bila versi lama belum mengenal
   mode ini.

## Keamanan kredensial

- Kredensial proxy server hanya di `.env` server (izin 600) dan
  memori proses saat koneksi dibuka.
- Tidak ada nilai kredensial di repositori, fixture tes, respons
  API, payload native, atau log. Dokumen ini memakai placeholder.
- Bila kredensial pernah terekspos (mis. tertempel di chat), rotasi
  di penyedia proxy lalu perbarui `.env` file-to-file dan restart.
