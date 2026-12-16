# AstaMesh • keputusan pengembangan setelah v0.11.1

**15 Desember 2026 · acuan Git `17e72755f28d7d7570c65b9f308c065fae6c1b16` · status usulan.** Dokumen ini memisahkan perilaku yang diamati, rancangan perbaikan, dan fitur yang belum dibuat. Seluruh pengujian tambahan memakai lingkungan lokal.

**Dahulukan perlindungan riwayat ruang.** Di basis data uji, sebuah ruang tim dengan dua agen kehilangan riwayat setelah satu agen dikeluarkan dan agen terakhir dihapus. Aplikasi menentukan ruang pribadi dari jumlah agen saat penghapusan. Sampai ada perbaikan, periksa daftar ruang yang hanya memiliki satu agen sebelum menghapus agen tersebut. Keluarkan dari ruang yang riwayatnya perlu dipertahankan dan pastikan cadangan dapat dipulihkan.

**Periksa juga penerima notifikasi penghapusan.** [B02](spesifikasi-bug.md#b02) menemukan bahwa jalur event penghapusan agen tidak meneruskan workspace asal. Lingkup pengiriman perlu dibuktikan dengan penerima tiruan dan dibatasi sebelum rilis. Temuan ini berasal dari inspeksi kode. Belum ada bukti insiden di produksi.

**Fitur pertama yang layak dikirim adalah papan tugas yang bisa dipakai sampai selesai.** Engine sudah memiliki transisi mulai, kirim untuk ditinjau, dan tolak. Klien belum menghubungkan semuanya. Dua orang bisa menguji siklus penuh dengan sesi terpisah tanpa memanggil model berbayar. Setelah itu, sambungkan handoff ke pesan asli, lalu tampilkan tren token ketika atribusi pemakaian sudah benar.

## Cara menggunakan dokumen

| Keperluan | Buka | Hasil yang bisa dipakai |
| --- | --- | --- |
| Menyusun pekerjaan pertama, dependensi dan rilis | [Rencana implementasi](rencana-implementasi.md) | Paket perubahan, estimasi, uji, peluncuran dan pemulihan |
| Membuat tiket koreksi | [Spesifikasi perbaikan bug](spesifikasi-bug.md) | B01–B13 dengan bukti, dampak, akar masalah, perbaikan dan tes |
| Menentukan perilaku produk | [Spesifikasi fitur](spesifikasi-fitur.md) | F01–F03 dengan kontrak data, peran, keadaan UI dan kriteria penerimaan |
| Menemukan lokasi perubahan | [Peta berkas](peta-berkas.md) | Indeks berkas, simbol, tanggung jawab, dan hubungan dengan tiket |
| Mengulang temuan | [Verifikasi lokal](verifikasi.md) | Hasil, batas pengujian, dan dua program uji yang bisa disalin ke checkout sementara |

## Kapasitas yang benar-benar diketahui

| Sumber daya | Bukti pada acuan | Dampak terhadap rencana |
| --- | --- | --- |
| Komputer pengembangan | Windows, 4 prosesor logis, RAM sekitar 7,9 GiB, ruang kosong C sekitar 30,6 GiB saat pemeriksaan. Node 22.18.0, npm 10.9.3, Chrome, Edge, Rust 1.100.1, Java aktif 17, Android SDK 35 tersedia. | Uji core, engine, web dan relay Rust bisa dilakukan lokal. Jalankan tes server serial saat komputer sibuk. Konfigurasi Capacitor meminta Java 21. |
| Aplikasi | Tujuh workspace npm. [Skrip akar](../../package.json) membangun dan menguji core, server dan web. | Gunakan satu perubahan React untuk web dan tampilan dalam shell. Uji distribusi Tauri dan Android secara terpisah. Electron masih ada sebagai jalur lama. |
| Penyimpanan | [SQLite](../../apps/server/src/db.ts#L40) memakai WAL, indeks urutan per ruang, FTS5, tabel tugas, persetujuan serta statistik harian. | Pagination, filter dan agregasi dapat dimulai dengan SQL terindeks. Pastikan transaksi sinkron singkat. Hindari pekerjaan jaringan di dalam transaksi. |
| Infrastruktur | [README](../../README.md) menyebut VPS, PM2, Nginx dan Cloudflare. [Contoh Nginx](../../deploy/nginx-astamesh.conf#L1) meneruskan trafik ke tunnel menuju VM Muse. | Topologi aktif, ukuran mesin, jumlah pengguna bersamaan, biaya, akun penyedia dan bandwidth belum diukur. Rencanakan satu proses engine per basis data sampai ada pengukuran. |
| Pengujian | 34 berkas Vitest dengan **334 tes lulus** pada pengulangan penuh, 5 tes relay Rust lulus terpisah. Smoke WebRTC dan pemeriksaan chat menggunakan Chrome lokal. | Mock brain, fixture Gemini, SQLite dalam memori dan Playwright Core cukup untuk perbaikan utama. Satu tes waktu Windows sempat gagal. Rincian ada di [verifikasi](verifikasi.md). |

Tidak ada informasi alokasi orang atau anggaran. Estimasi menggunakan satu pengembang yang menangani server dan web secara bergiliran. Setiap tahap dapat dihentikan setelah kriterianya lulus. Paket inti tidak memerlukan langganan, perangkat baru, penyedia AI tambahan atau migrasi platform.

## Alur yang menentukan desain

```mermaid
flowchart TD
  Web["React dalam browser, Tauri, Capacitor atau Electron"] -->|HTTP| Routes["Fastify dan validasi"]
  Web <-->|WS| Ws["WsHub"]
  Routes --> Hub["Hub dan antrean per ruang"]
  Ws --> Hub
  Hub --> Router["selectSpeakers di core"]
  Hub --> Brain["Adapter model, CLI, Muse atau mock"]
  Brain --> Tools["ToolGateway"]
  Tools --> Approvals["Memori, tugas, handoff dan persetujuan"]
  Routes --> DB[("SQLite")]
  Hub --> DB
  Approvals --> DB
  Hub -->|event| Ws
  Routes --> Device["DeviceHub"]
  Device <-->|WS perangkat| Agent["Device agent"]
  Routes --> Signal["Signaling layar di memori"]
```

1. **Masuk dan memilih workspace.** [App](../../apps/server/src/app.ts#L92) merangkai DB, vault, manajer akun, Hub dan WebSocket. [Autentikasi](../../apps/server/src/auth.ts#L53) membedakan sesi dan token agen. [Pengguna](../../apps/server/src/users.ts#L217) mempunyai identitas manusia per workspace. Pemilik engine, pemilik workspace dan pemilik tugas punya tanggung jawab berbeda. Kunci data klien harus mengikuti engine, identitas dan workspace aktif.
2. **Pesan sampai balasan.** [Hub](../../apps/server/src/hub.ts#L181) memeriksa induk balasan, menyimpan pesan berurutan dan mengantrekan pekerjaan per ruang. [Router](../../packages/core/src/router.ts#L53) memilih kandidat. Hub menerapkan kuota, rem dua PASS, batas hop bawaan 3, maksimal 4 pemberi balasan, jeda setelah 5 kesalahan berturut-turut dan permintaan lanjut setelah 50 run. Kandidat terpilih belum tentu menghasilkan balasan. Mode parallel juga menjalankan loop dengan `await` per agen.
3. **Konteks dan eksekusi.** [Memori](../../apps/server/src/memory.ts#L207) menggabungkan hasil pencarian sesuai ruang dengan knowledge yang disetujui. [Factory](../../apps/server/src/brains/index.ts#L38) merangkai tujuh adapter yang dapat dipilih termasuk mock. `external-a2a` masih mengembalikan status tidak tersedia. Kemampuan tool bergantung pada adapter dan izin. Muse dan Gemini CLI menggunakan antrean per akun atau direktori sesi.
4. **Konsistensi data.** [ToolGateway](../../apps/server/src/tools.ts#L244) menerbitkan event saat membuat tugas. Jalur REST menggunakan fungsi domain yang sama tanpa penerbitan setara. [Store React](../../apps/web/src/lib/store.tsx#L301) mengambil data awal dan menerima event. [Klien](../../apps/web/src/lib/api.ts#L639) memetakan ulang kontrak core secara manual. Uji harus menjangkau penyimpanan, pemetaan, serta dua klien sekaligus.
5. **Pencatatan token.** [Ledger](../../apps/server/src/budget.ts#L17) mencatat reservasi dan penyelesaian. [Ringkasan](../../apps/server/src/agent-usage.ts#L107) menggabungkan hitungan harian per agen dan estimasi Muse per akun. Ketiga sumber memiliki arti berbeda. Jangan menghitung biaya uang dari total token tanpa tarif, model dan bukti tagihan.
6. **Koneksi lain.** Perintah [perangkat](../../apps/server/src/devices.ts#L321) mempunyai alur persetujuan dan log sendiri. [Berbagi layar](../../apps/server/src/screen-share.ts#L137) memakai signaling HTTP dan persetujuan host, dengan video WebRTC antarklien. Sesi layar, koneksi perangkat, status login jarak jauh dan antrean Hub berada di memori proses. Restart memutus aktivitas tersebut.

## Batas kajian

Pemetaan mencakup 305 berkas terlacak pada commit acuan. Kode TypeScript dan JavaScript ditelusuri dengan parser TypeScript, pencarian pemanggil dan pemeriksaan alur lintas berkas. Pemeriksaan mendalam dan reproduksi dipusatkan pada kasus dalam spesifikasi. Konfigurasi, kode native, fixture, dokumen, lockfile, aset dan berkas hasil generator dicatat sesuai fungsinya. Inventaris tidak mencakup isi dependensi, kredensial, direktori rilis lokal atau data produksi. Tidak ada klaim seluruh cabang kode telah dieksekusi.

Gunakan [desain awal](../DESIGN.md), [perbaikan batas sesi](../superpowers/specs/2026-12-14-session-boundaries-design.md), [panduan Muse](../MUSE-SERVER-PROXY.md) dan [MVP layar](../SCREEN-SHARING-MVP.md) sebagai konteks. Contoh perbedaan dengan dokumentasi lama ada di [README web](../../apps/web/README.md). Endpoint Stop sudah dihubungkan, `VITE_MOCK` tidak memilih klien mock di `createClient` dan CORS sudah ditangani engine. Gunakan [verifikasi berbasis mock](verifikasi.md) untuk pengujian lokal.
