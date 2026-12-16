# Rencana implementasi bertahap

[Ringkasan dan kapasitas](README.md) · [Spesifikasi bug](spesifikasi-bug.md) · [Spesifikasi fitur](spesifikasi-fitur.md) · [Verifikasi](verifikasi.md) · [Peta berkas](peta-berkas.md)

**Rekomendasi alokasi.** Mulai dengan 3–5 hari-orang untuk melindungi data ruang dan membatasi distribusi event. Bila hanya satu paket dapat didanai, pilih tahap A. Sesudah itu pulihkan alur chat dan persetujuan, kemudian tambahkan kemampuan menyelesaikan tugas. Setiap tahap memiliki hasil yang bisa dirilis sendiri.

### Model estimasi

Satu pengembang yang memahami TypeScript dan SQL, memakai PC Windows yang tersedia. Satu hari-orang berarti satu hari kerja fokus termasuk penulisan tes dan pemeriksaan lokal. Perkiraan di bawah adalah rentang awal untuk perencanaan. Waktu menunggu tinjauan pemilik, perbaikan lingkungan native, akses staging, publikasi installer dan pemulihan data historis belum dihitung. Kalibrasi ulang setelah A dan B menggunakan waktu nyata per tiket.

| Urutan | Paket dan hasil | Hari-orang | Kumulatif | Syarat mulai |
| --- | --- | ---: | ---: | --- |
| A | B01–B02. Lindungi ruang dan lingkup event hapus | 3–5 | 3–5 | Salinan uji dari commit acuan |
| B | B03–B04, mitigasi B12. Izin sesuai aksi dan handoff tambahan berjalan | 3–5 | 6–10 | A untuk perilaku pembatalan karena hapus |
| C | B05–B08. Chat panjang, Stop, draf dan pengiriman ulang | 5–8 | 11–18 | Kontrak event di A |
| D | B09 dan F01. Papan tugas sampai verifikasi | 4–7 | 15–25 | A. D dapat didahulukan sesudah A bila kebutuhan utama tim adalah tugas |
| E | F02 dan penyelesaian B12. Handoff dari pesan | 3–5 | 18–30 | B dan C |
| F | B10–B11. Pencarian dan pencatatan pemakaian | 3–5 | 21–35 | Dapat dimulai setelah A. Dahulukan B11 bila akan mengumpulkan data tren |
| G | F03. Tren 7 dan 30 hari | 2–4 | 23–39 | B11 aktif dan batas tanggal ditetapkan |
| H | B13 dan verifikasi distribusi | 1–2 | **24–41** | Toolchain Android siap. Jalankan sebelum rilis native pertama |

Kumulatif memakai urutan tabel. Jika kapasitas hanya 10 hari-orang, target realistis A dan B. Untuk mempercepat fitur pengguna, A lalu D membutuhkan 7–12 hari-orang. Estimasi ini tidak menjamin semua kasus dapat diselesaikan pada batas bawah.

## Langkah pembuka

1. Gunakan [checkout sementara dan baseline](verifikasi.md). Bandingkan hasil tes penuh dengan mode serial saat ada kegagalan waktu. Tulis tes gagal spesifik sebelum mengubah implementasi. Salin hanya fixture yang relevan dari V1 atau V2.
2. Pisahkan pemeriksaan kontrak, transaksi dan perilaku antarmuka. Letakkan tes Vitest di direktori `test` workspace masing-masing. Gunakan Playwright Core dari workspace server dengan pola [smoke yang ada](../../tools/smoke-screen-share.mjs). Browser cukup menggunakan loopback, SQLite sementara, data sintetis dan mock brain.
3. Tetapkan acuan data untuk tiap perubahan DB. Uji dua jalur, basis data baru dan basis data lama yang sudah berisi ruang, pesan, bukti, memori FTS, approval dan agregat. Simpan hitungan awal per ruang, jangan menyalin isi pesan produksi ke fixture.
4. Pecah perubahan lintas lapisan dengan urutan kontrak core → penyimpanan dan layanan → route dan WS → pemetaan klien → UI → browser. Hindari memindah seluruh `routes.ts` atau `api.ts` bersamaan dengan koreksi perilaku. Ekstrak hanya fungsi yang dipakai oleh lebih dari satu jalur.

## A • Lindungi riwayat dan penerima event

- [ ] **A1, 1 hari.** Tambah kasus dua agen → satu agen, Ruang Kerja awal, nama mirip ruang privat, ruang tanpa penanda, dan dua penerima event tiruan. Lokasi awal `agents-delete.test.ts`, `agents-edit.test.ts`, `session-boundaries.test.ts` dan `memory-isolation.test.ts`. Hentikan penghapusan otomatis untuk ruang ambigu terlebih dahulu.
- [ ] **A2, 1–3 hari.** Ubah [migrasi](../../apps/server/src/db.ts#L687), tipe Room, skema pembuatan, [store](../../apps/server/src/store.ts#L199), [rename](../../apps/server/src/routes.ts#L744) dan UI pembuatan privat. Sediakan pratinjau daftar nama serta jumlah data terkait melalui usulan `GET /api/agents/:id/deletion-preview` khusus owner. Masukkan versi pratinjau saat konfirmasi. Hitung ulang di transaksi dan kembalikan konflik bila daftar berubah. Klien lama tanpa konfirmasi tidak boleh menghapus ruang bertanda secara tidak sengaja.
- [ ] **A3, 1 hari.** Teruskan workspace asal ke Hub, uji pemetaan `WsHub`, dan bersihkan state UI terkait. Rilis patch server lebih dahulu. Sertakan tes regresi bahwa memori privat tetap dibatasi.

**Keputusan rilis.** Nol ruang bersama ikut terhapus. Satu event hapus per penerima yang berhak. Rollback aman mempertahankan pemblokiran penghapusan ambigu. Bila build lama masih mengandung B01, nonaktifkan operasi hapus di server sampai patch baru siap.

## B • Persetujuan dan handoff

- [ ] **B1, 2–3 hari.** Ekstrak validasi, operasi penyimpanan sinkron dan penerbitan event dari [Hub](../../apps/server/src/hub.ts#L655). Satu jalur persetujuan terikat satu ID. Uji tiga kiriman, kiriman keempat, approve, reject, aksi ganda, target keluar dan kegagalan insert. Jangan menyusun `BEGIN` bersarang karena [tx](../../apps/server/src/db.ts#L72) membuka transaksi langsung.
- [ ] **B2, 1–2 hari.** Jadikan waktu berlaku nullable dari core hingga kartu. Perbaiki konsistensi reject serta kebijakan CLI menurut B04. Sesuaikan label Jeda dan Handoff segera. Buat tes dua klien untuk approval. Konfirmasi keputusan kebijakan CLI dengan pemilik produk sebelum rilis perubahan izin berulang.

**Keputusan rilis.** Approval keempat tidak berulang dan tidak dapat dipakai dua kali. Pengguna melihat hasil yang sama di dua tab. Jika penulisan gagal, hentikan sementara pengiriman tambahan dan tampilkan status sebenarnya. Jangan mengeksekusi ulang massal approval historis yang pernah bertanda executed.

## C • Chat andal

- [ ] **C1, 2–3 hari.** Tambah mode pembacaan riwayat di [store server](../../apps/server/src/store.ts#L423), route dan klien. Pisahkan pemuatan ruang aktif dari daftar awal. Bangun fungsi murni untuk merge, deduplikasi, penggabungan trace dan kursor. Tes halaman 205, 501, reconnect dan event serentak.
- [ ] **C2, 1–2 hari.** Tentukan hasil akhir per run di [Hub](../../apps/server/src/hub.ts#L468) dan [event core](../../packages/core/src/events.ts#L27). Tambah pemetaan `message.done` ke WsHub dan klien. Uji pembatalan sebelum delta, setelah delta, error dan penghapusan agen. Pertahankan rem PASS.
- [ ] **C3, 2–3 hari.** Isolasi draf dan antrean di [store web](../../apps/web/src/lib/store.tsx#L416). Tambah identitas pesan klien dan validasi isi untuk deduplikasi POST. Baru aktifkan retry otomatis pada engine yang mengonfirmasi dukungan. Ulangi uji Chrome V2 pada desktop dan drawer seluler.

**Keputusan rilis.** Pesan paling baru terlihat, muat lama mempertahankan posisi baca, Stop memulihkan tombol Kirim, draf tersimpan di ruang yang sesuai dan tidak muncul dua kali setelah koneksi pulih. Bila perlu rollback, pertahankan server yang dapat membaca parameter lama serta indeks idempotensi. Matikan retry terlebih dahulu.

## D • F01 dari tugas sampai keputusan

- [ ] **D1, 1–2 hari.** Perbaiki B09 terlebih dahulu di [domain tugas](../../apps/server/src/tasks.ts#L89) dan route. Buat tabel pengujian untuk setiap kombinasi status dan aktor yang diizinkan atau ditolak. Uji pemilik dan execution ID tidak berubah saat ditolak.
- [ ] **D2, 1–2 hari.** Tambahkan `task_reviews`, pemetaan detail dan `evidenceCount`. Satukan event perubahan REST dan tool. Periksa penghapusan ruang privat yang mempunyai review agar tidak mematahkan A.
- [ ] **D3, 2–3 hari.** Tambahkan metode klien dan kontrol [TaskBoard](../../apps/web/src/components/TaskBoard.tsx#L62), gunakan data aktor manusia, filter riwayat, dan pengambilan ulang detail terarah. Uji dua sesi melalui F01.1–F01.4, kemudian uji lagi menggunakan token agen fixture.

**Keputusan rilis.** Dua pengguna dapat menyelesaikan tugas tanpa klien API tambahan. Simpan pemeriksa lama yang tidak diketahui sebagai data kosong. Rollback UI mempertahankan review yang sudah ditulis dan aturan server.

## E • F02 dari pesan ke handoff

- [ ] **E1, 1–2 hari.** Validasi `sourceMessageId` dan `clientRequestId`, simpan referensi hasil, dan perluas `handoff.updated` pada semua lapisan. Pertahankan [tes delegasi lama](../../apps/server/test/integration.test.ts#L150). Uji target yang berubah, limit tugas dan percobaan serentak.
- [ ] **E2, 2–3 hari.** Hubungkan [ChatView](../../apps/web/src/components/ChatView.tsx#L71), panel, dialog dan pemetaan isi pesan. Uji sumber di luar jendela riwayat, 201, 202, PASS dan reconnect. Pastikan pengguna dapat kembali ke sumber melalui paginasi C.

**Keputusan rilis.** Tidak ada chat generik yang dilabeli handoff. Jika hasil belum konsisten, sembunyikan aksi dari UI sambil mempertahankan pembacaan riwayat dan dukungan API lama.

## F dan G • Memori dan penggunaan token

- [ ] **F1, 1–2 hari.** Implementasikan B10 di [pencarian](../../apps/server/src/memory.ts#L85), route, API dan MemoryBrowser. Pisahkan mode interaktif dari konteks agen. Uji kueri kosong, nol hasil, kategori berisi satu catatan, kesalahan FTS dan respons yang saling mendahului.
- [ ] **F2, 2–3 hari.** Implementasikan B11. Tetapkan tanggal mulai, pertahankan agregat akun, lalu uji pencatatan per agen dengan adapter Muse tiruan. Bandingkan ringkasan dan statistik akun di fixture. Jangan mengubah data lama berdasarkan perkiraan.
- [ ] **G1, 2–4 hari.** Gunakan query, tipe respons dan UI F03. Buat dataset 3.000 baris dan ukur jumlah query, ukuran respons, waktu p50/p95 lokal serta perbedaan tampilan sebelum dan sesudah pergantian hari WIB. Gunakan sedikitnya 30 pembacaan dengan satu pemanasan. Simpan spesifikasi mesin dan jumlah sampel.

**Keputusan rilis.** Tes isolasi memori lulus dan agregat per agen benar pada skenario terkontrol. Bila perbandingan gagal, matikan grafik dan pertahankan statistik akun terpisah. Jika pencatatan per agen harus dihentikan sementara, tandai rentang yang tidak lengkap agar tidak dibaca sebagai nol.

## H • Verifikasi distribusi

- [ ] **H1, 1–2 hari setelah lingkungan siap.** Perbaiki B13. Pada checkout native terpisah dengan seluruh dependensi, gunakan JDK 21, SDK 35, `npm run build:web -w @astamesh/mobile` dan `npm run sync -w @astamesh/mobile`. Di `apps/mobile/android` jalankan `.\gradlew.bat testDebugUnitTest` dan `.\gradlew.bat connectedDebugAndroidTest` dengan emulator atau perangkat uji. Periksa konfigurasi engine uji sebelum membuka aplikasi.
- [ ] Ulangi smoke web memakai build baru. Untuk Tauri, bangun core, server dan web sebelum `prepare-sidecar` karena skrip menyalin `dist`. Verifikasi engine lokal dan jarak jauh di lingkungan uji, penghentian sidecar serta kompatibilitas dengan engine lama. Pengemasan Linux memerlukan runner Linux tersendiri. Jangan menerbitkan installer dari hasil tes modul Rust saja.

## Migrasi, rilis dan pemulihan

| Paket | Data tambahan usulan | Perlakuan atas data lama |
| --- | --- | --- |
| A | `rooms.private_agent_id` nullable | Null berarti tidak ada bukti untuk hapus otomatis. |
| C | `messages.client_message_id` nullable dan indeks unik parsial | Buat kolom sebelum indeks di fungsi migrasi. Pesan lama tidak memerlukan ID buatan. |
| D | `task_reviews` dan indeks tugas/waktu | Tugas lama tetap dapat dibaca. Tidak ada rekonstruksi pemeriksa. |
| E | `handoff_requests` dan referensi hasil | Deduplikasi berlaku untuk permintaan baru yang membawa ID. |
| F–G | Tanggal peralihan di `meta`, gunakan dua tabel harian yang ada | Jangan menjumlahkan akun menjadi agen. Tandai periode parsial. |

**Sebelum rilis.** Sediakan cadangan SQLite konsisten menggunakan mekanisme backup SQLite atau snapshot setelah penulis berhenti dan WAL ditangani. Uji pemulihan pada lokasi terisolasi dengan konfigurasi vault yang sesuai, jalankan `PRAGMA integrity_check` dan `PRAGMA foreign_key_check`, bandingkan jumlah ruang, pesan, tugas dan bukti per workspace. Jangan menyalin berkas DB utama sendirian ketika WAL aktif. Jalankan migrasi dua kali di salinan dan periksa ulang hasil. Hindari mencatat token, isi chat, cookie atau data pribadi.

**Urutan peluncuran.** Validasi lokal → staging dengan akun uji → engine kompatibel → web pada kelompok uji → web umum → native setelah H. Gunakan klien lama pada engine baru dan klien baru pada engine lama sebagai dua skenario terpisah. Kemampuan baru perlu sinyal eksplisit dari engine, misalnya daftar `capabilities` opsional pada `/api/health`. Engine lama tanpa daftar memakai perilaku kompatibel. Jadwalkan restart sesudah pekerjaan aktif selesai karena antrean proses tidak bertahan saat restart.

**Pantauan awal.** Bandingkan angka sebelum dan sesudah pada jendela beban yang serupa. Gunakan hitungan agregat ruang yang ikut terhapus, keputusan tanpa efek, pesan ganda, stream tanpa penutup, konflik tugas dan selisih pemakaian pada fixture. Bila ditemukan satu kehilangan riwayat, satu event salah lingkup atau satu aksi ganda terkonfirmasi, hentikan perluasan rilis lalu nonaktifkan jalur yang bermasalah. Untuk latensi dan beban, ambil baseline staging dahulu.

**Pemulihan.** Dahulukan rollback UI atau matikan kemampuan terkait. Pertahankan perubahan DB aditif selama server stabil dapat membacanya. Hindari downgrade yang membuka kembali B01–B02. Pemulihan DB adalah langkah terakhir setelah penulisan dihentikan, kondisi terkini dicadangkan dan dampak terhadap transaksi baru direkonsiliasi. Pastikan persetujuan dan pengiriman yang sudah berhasil tidak dijalankan kembali.

## Pilihan yang ditunda

| Kandidat | Alasan penundaan | Pemicu evaluasi ulang |
| --- | --- | --- |
| Embedding dan basis data vektor | FTS dan ranking sudah ada. B10 perlu dikoreksi terlebih dahulu. | Kumpulan kueri Indonesia berlabel menunjukkan hasil yang masih sering terlewat setelah F1. |
| Banyak proses engine atau antrean eksternal | State aktif saat ini tersebar di memori proses. | Pengukuran menunjukkan antrean, WAL atau CPU menghambat target pengguna. Rancang koordinasi sebelum menambah proses. |
| Adapter A2A eksternal | Factory belum menyediakan implementasi. | Ada mitra uji, kontrak resmi yang diperlukan dan anggaran interoperabilitas. |
| Perluasan streaming layar | Smoke lokal baru memverifikasi video sintetis satu penonton. | Uji dua jaringan, biaya TURN dan kapasitas relay terbukti sesuai [batas MVP](../SCREEN-SHARING-MVP.md). |
| Lampiran biner dan penyimpanan objek | Composer baru menyediakan pemberitahuan, belum ada pengelolaan kuota dan retensi berkas. | Bukti kebutuhan pengguna tidak terpenuhi oleh kutipan, bukti teks atau handoff. |

**Selesai untuk tiap paket** bila tes regresi gagal pada versi awal dan lulus setelah perbaikan, build dan typecheck lulus, suite terkait dan smoke yang relevan tercatat, migrasi dan pemulihan diuji bila menyentuh penyimpanan, serta perilaku klien lama dijelaskan. Perbarui README web terkait Stop, CORS, login dan mock pada paket C.
