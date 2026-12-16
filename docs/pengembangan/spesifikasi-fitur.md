# Spesifikasi fitur AstaMesh

[Ringkasan](README.md) · [Bug prasyarat](spesifikasi-bug.md) · [Rencana pengerjaan](rencana-implementasi.md)

**Status rancangan.** Nama field, aturan tambahan, rentang waktu, target uji dan perilaku yang direkomendasikan di bawah adalah keputusan desain yang masih dapat diubah. Bagian “Landasan” menunjukkan apa yang sudah berjalan pada v0.11.1.

| Fitur | Pekerjaan pengguna yang diselesaikan | Landasan yang dipakai | Ketergantungan |
| --- | --- | --- | --- |
| [F01](#f01) | Dua orang menyelesaikan tugas dari awal hingga verifikasi di aplikasi | Enam aksi tugas, identitas manusia, modal detail dan WS | B09, perlindungan data B01–B02 |
| [F02](#f02) | Meneruskan pesan tertentu kepada agen yang tepat dan melihat hasilnya | Pesan multipart, handoff, approval dan routing | B03–B06, B08, B12 |
| [F03](#f03) | Membaca tren penggunaan agen dan membedakan angka terukur dari estimasi | Agregat SQLite harian, waktu Jakarta dan ringkasan UI | B11 dan data setelah peralihan |

## Aturan lintas fitur

- Workspace berasal dari autentikasi aktif. ID objek yang dikirim pengguna harus diperiksa terhadap workspace, lalu terhadap ruang bila operasi terikat ruang. Sesi pengguna memakai identitas agen manusia dari `me.agentId`. Pemilik workspace tidak otomatis berhak bertindak atas nama pemilik tugas.
- Pertahankan kontrak lama bila mungkin. Tambahan field bersifat opsional untuk klien lama. Aktifkan UI baru setelah engine mendukung kontraknya. Pada engine yang belum mendukung, tampilkan aksi lama yang benar atau penjelasan singkat.
- Gunakan pola galat `{ "error": "..." }` yang sudah berlaku. 400 untuk input tidak sah, 401 untuk sesi berakhir, 403 untuk peran yang tidak sesuai, 404 untuk referensi yang tidak tersedia dalam lingkup, 409 untuk konflik status dan 422 untuk prasyarat bisnis yang belum terpenuhi. Pada konflik, muat ulang objek terkait dan pertahankan masukan yang belum terkirim.
- Klien menggabungkan respons HTTP dan event berdasarkan ID. Setelah tersambung lagi, baca keadaan akhir dari engine. Satu aksi bisnis sukses walaupun event dan respons HTTP tiba dalam urutan terbalik. Jangan menampilkan sukses dari klik saja.
- Sediakan keadaan memuat, kosong, gagal dengan coba lagi dan hanya-baca. Dialog dapat ditutup lewat Escape, fokus kembali ke pemicu, dan setiap tombol berlabel. Verifikasi lebar 390 dan 1440 piksel, mode terang/gelap, serta navigasi seluler melalui drawer.

## F01

### Papan tugas sampai verifikasi independen

**Skenario.** Rani mengambil tugas tanpa pemilik, melampirkan bukti pengujian dan mengirimnya ke Dito. Dito meminta revisi. Rani menambahkan bukti kedua lalu mengirim ulang. Dito menyetujui. Kedua pengguna melihat status akhir, pemeriksa dan riwayat keputusan.

**Landasan.** [Server tugas](../../apps/server/src/tasks.ts#L89) sudah memisahkan mulai, tambah bukti, submit, verifikasi dan pembatalan. [Skema verifikasi](../../packages/core/src/schemas.ts#L140) menerima catatan opsional. [UI saat ini](../../apps/web/src/components/TaskBoard.tsx#L62) hanya menyediakan sebagian aksi. [Tool agen](../../apps/server/src/tools.ts#L244) dapat membuat tugas. Menetapkan agen sebagai pemilik belum berarti model akan mengerjakan semua tahap secara otomatis.

### Peran dan transisi usulan

| Keadaan awal | Aksi | Aktor dan syarat | Hasil |
| --- | --- | --- | --- |
| Belum ada | Buat | Anggota workspace yang dapat bekerja di ruang. Pilih diri sendiri, anggota manusia, agen atau tanpa pemilik. Verifier harus berbeda dari pemilik. | `submitted` |
| `submitted` | Ambil dan mulai | Anggota yang memenuhi syarat bila belum ada pemilik dan bukan verifier yang ditunjuk | `working` dengan pemilik dan execution ID baru |
| `submitted` | Mulai | Pemilik yang ditunjuk | `working` |
| `working` | Tambah bukti | Pemilik tugas, payload tidak kosong | Tetap working, jumlah bukti bertambah |
| `working` | Ajukan verifikasi | Pemilik dengan minimal satu bukti yang valid | `input_required` |
| `input_required` | Minta revisi | Verifier yang ditunjuk atau pihak lain selain pemilik bila verifier kosong. Alasan wajib. | `working`, bukti dan catatan lama bertahan |
| `input_required` | Setujui | Aturan pemeriksa sama seperti revisi | `completed` |
| `submitted`, `working`, `input_required` | Batalkan | Pemilik tugas atau pemilik workspace, dengan konfirmasi | `canceled` |
| `completed`, `canceled`, `failed`, `rejected` | Lihat | Pengguna yang dapat mengakses tugas | Hanya-baca, tersedia di riwayat |

Tabel mengusulkan pengetatan izin memasukkan bukti dan membatalkan. Audit klien integrasi yang ada sebelum diberlakukan. Peran manusia dan agen mengikuti identitas yang benar-benar terautentikasi. Untuk rilis awal, gunakan dua orang atau agen yang mempunyai integrasi API aktif. Jangan membuat tombol yang meniru identitas agen.

### UI dan kontrak

1. Di formulir baru, tampilkan “Saya”, anggota lain dan agen yang tersedia. Jelaskan bahwa tugas tanpa pemilik perlu diambil. Kosongkan verifier yang sama ketika pemilik berganti.
2. Detail menampilkan aksi sesuai tabel dan alasan untuk aksi yang belum bisa dikerjakan. Bedakan “Simpan bukti” dan “Ajukan verifikasi”. Jenis bukti tetap `note`, `checks`, `excerpt`, `file_listing` atau `run_output`. Bukti berupa teks. Perintah dalam kontrak hanya ditampilkan.
3. Di `input_required`, tampilkan pemeriksa, semua bukti dan catatan sebelumnya. Dialog revisi memvalidasi alasan setelah trim. Setelah revisi, tunjukkan alasannya di bagian atas dan izinkan penambahan bukti. Untuk MVP, bukti sebelumnya tetap dihitung saat mengirim ulang.
4. Tampilkan tugas dibatalkan dan ditolak di filter riwayat. Jangan menghilangkannya dari pencarian atau tautan detail. Saat pemeriksa historis tidak tercatat gunakan label netral.

| HTTP yang tersedia | Payload | Respons dan tambahan yang diusulkan |
| --- | --- | --- |
| `POST /api/tasks` | `roomId`, `title`, `ownerAgent`, `verifierAgent`, `contract` | 201 `{task}` |
| `POST /api/tasks/:id/start` | `{}` | 200 `{task}`. Ulang oleh pemilik yang sama bersifat idempoten |
| `POST /api/tasks/:id/evidence` | `{"kind":"checks","payload":"24 tes core lulus"}` | 201 `{evidence}`, perbarui waktu tugas dan jumlah bukti |
| `POST /api/tasks/:id/submit` | `{}` | 200 `{task}`. Tanpa bukti mendapat 422 |
| `POST /api/tasks/:id/verify` | `{"decision":"reject","note":"Sertakan hasil tes web"}` atau `{"decision":"approve"}` | 200 `{task}`, satu catatan tinjauan |
| `POST /api/tasks/:id/cancel` | `{}` | 200 `{task}` |
| `GET /api/tasks/:id` | — | 200 `{task,evidence,reviews}`. `reviews` baru, urutan tertua dahulu |

**Penyimpanan usulan.** Tambah `task_reviews(id, task_id, reviewer_agent_id, decision, note, created_at)`, kunci utama `id`, indeks `(task_id, created_at, id)` dan referensi ke tugas dengan penghapusan berantai hanya ketika tugas memang dihapus. Simpan ID pemeriksa historis tanpa ketergantungan pada keberadaan baris agen. Validasi panjang catatan sampai 2.000 karakter. Tulis status dan review dalam satu transaksi. Jangan membuat review fiktif untuk tugas lama. Ambil `verifiedBy` dari persetujuan final. Daftar cukup memuat `evidenceCount` sehingga tidak perlu menarik isi semua bukti.

**Sinkronisasi.** `task.updated` memuat ruang dan ringkasan tugas. Muat ulang detail untuk ID yang sedang terbuka, gabungkan pesan dengan ID yang sama, dan pertahankan ruang, kolom serta posisi gulir. Setelah reconnect, segarkan daftar dan detail aktif. Tugas dari tool tetap mengirim satu event.

### Kriteria penerimaan

| ID | Uji yang harus lulus |
| --- | --- |
| F01.1 | Dua identitas manusia menyelesaikan skenario Rani–Dito termasuk dua bukti dan dua review. Status panel, papan dan detail sama sesudah refresh. |
| F01.2 | Pemilik tidak bisa memverifikasi tugasnya. Verifier yang ditunjuk tidak bisa mengambil tugas kosong itu. Pihak ketiga tidak dapat menggantikan verifier yang ditunjuk. |
| F01.3 | Start bersamaan menghasilkan satu pemilik. Submit tanpa bukti ditolak. Double-click approve hanya menulis satu review. |
| F01.4 | Putus koneksi saat tinjauan, sambung lagi, lalu periksa status dan catatan. Tugas terminal hanya-baca. Migrasi tugas lama mempertahankan bukti dan status. |

## F02

### Handoff dari pesan yang dipilih

**Skenario.** Pengguna memilih jawaban mengenai hasil tes, menekan Handoff, memilih agen peninjau dan menambahkan instruksi “Periksa kegagalan Windows”. Pengguna dapat kembali ke pesan asal, mengetahui apakah permintaan sedang menunggu izin, dan membaca hasil tanpa mencari di seluruh chat.

**Landasan.** [Route](../../apps/server/src/routes.ts#L1484) mendukung 201 dan 202. [Hub](../../apps/server/src/hub.ts#L655) membuat pesan bertarget dan baris handoff. [Penyelesaian](../../apps/server/src/hub.ts#L624) membuat ringkasan untuk intent tertentu. [Klien](../../apps/web/src/components/ChatView.tsx#L71) perlu mempertahankan referensi ke pesan yang dipilih.

### Alur dan kontrak usulan

- Tampilkan aksi pada pesan chat final dengan teks, kecuali PASS. Buka dialog berisi kutipan hingga 500 karakter, ruang asal, target, instruksi, pilihan tugas dari ruang yang sama, dan intent. Jangan tampilkan rahasia konfigurasi, detail tool atau draft agen.
- Target harus agen nonmanusia aktif dalam ruang, bukan observer, bukan pengirim delegasi. Tampilkan alasan tidak tersedia jika kuota habis atau status tidak siap. Periksa ulang di server. Untuk MVP, batasi pada satu target dalam ruang yang sama.
- `ask` meminta hasil, `tell` menyampaikan konteks. `queue` belum ditawarkan UI. Pengiriman handoff tidak mengganti `ownerAgent`. Pengirim aksi UI adalah identitas sesi, terpisah dari penulis kutipan.
- Tombol dari panel kanan membuka pemilih pesan bila belum ada sumber. Setelah konfirmasi, kunci tombol sampai hasil jelas. Pengguna dapat menutup dialog tanpa melakukan pengiriman.

Contoh usulan perluasan `POST /api/handoffs` untuk sesi web

```json
{
  "roomId": "r-1",
  "fromAgent": "human-7",
  "toAgent": "agent-2",
  "intent": "ask",
  "sourceMessageId": "m-14",
  "taskId": "t-3",
  "text": "Periksa kegagalan Windows",
  "clientRequestId": "4e581296-478b-4f66-b192-cba6295a10b4"
}
```

**Validasi.** Perluas [skema](../../packages/core/src/schemas.ts#L145) agar seluruh body tervalidasi termasuk `roomId`. Untuk penerusan dengan sumber, identitas sesi harus cocok dengan `fromAgent`. Untuk tool internal tetapkan pengirim dari konteks agen. Pertahankan kasus lama tanpa sumber ketika pemilik workspace mendelegasikan atas nama agen anggotanya, seperti [tes roll-up](../../apps/server/test/integration.test.ts#L150). Jangan memperluas pengecualian ini ke anggota biasa. Ambil isi sumber di server berdasarkan ID dan ruang. Tolak sumber asing atau hilang tanpa membuat pesan, permintaan maupun handoff. Gunakan teks instruksi ditambah kutipan berlabel agar adapter yang hanya membaca teks tetap menerima konteks meski pesan asal sudah di luar 30 pesan terakhir.

**Data.** Simpan ID sumber dalam `meta.sourceMessageId` pesan handoff dan gunakan `replyTo` untuk tautan induk yang valid. Pertahankan field `toAgent` dan `intent` pada bagian data. Tambahkan `handoffId` pada metadata bila ID dibuat sebelum insert. Sediakan pemetaan ke `handoffTo` dan `handoffId` di web. Jangan mengandalkan posisi pesan. Untuk sumber di luar halaman, muat halaman sebelumnya dengan kursor B05 sampai ditemukan atau riwayat habis.

**Idempotensi.** Satu `clientRequestId` tetap sama selama retry aksi yang sama. Gunakan tabel kecil `handoff_requests(workspace_id, actor_id, request_id, payload_hash, approval_id, handoff_id, created_at)` dengan kunci gabungan tiga kolom pertama. Simpan referensi ke hasil 201 atau 202 dalam transaksi yang sama dengan efeknya. ID sama dengan payload berbeda mendapat 409. Saat approval diputuskan, perbarui referensi hasil tanpa membuat permintaan lain. Permintaan baru dengan isi sama setelah ditolak membutuhkan ID baru.

| Hasil | Tampilan yang diharapkan |
| --- | --- |
| 201 `{handoff}` | Tampilkan tujuan dan status dari engine, tautkan pesan asal. |
| 202 `{approval}` | Tampilkan “Menunggu persetujuan pemilik”. Jangan mengklaim agen sudah menerima pesan. |
| Keputusan ditolak | Tampilkan “Ditolak” beserta opsi membuat permintaan baru. |
| `stored / delivered / acknowledged` | “Tersimpan / Diteruskan / Diterima agen”. Status berasal dari server. |
| `completed` | Tautkan `resultMessageId` jika berisi hasil. Untuk `tell` tanpa jawaban cukup “Selesai”. |
| `failed` atau target berubah | Tampilkan alasan yang boleh dibaca dan opsi memilih ulang. Jangan memilih target pengganti otomatis. |

Baca `GET /api/handoffs?roomId=…` saat ruang dibuka dan setelah reconnect. Tambahkan `handoff.updated` khusus ruang setelah perubahan status. Petakan di core, WsHub, api dan store. Jangan menggandakan balasan utama dan ringkasan menjadi dua pekerjaan. Pastikan `ask` yang menghasilkan PASS, gagal, dihentikan atau kehilangan target mencapai status akhir yang jelas. Gunakan `failed` dengan alasan sesuai kondisi jika hasil tidak ada. Untuk `tell` yang menghasilkan PASS, pertahankan perilaku selesai.

### Kriteria penerimaan

- **F02.1** Pesan sumber di luar 30 pesan terakhir tetap diterima adapter mock beserta instruksi. Event final membuka hasil yang tepat.
- **F02.2** Tiga kiriman lanjut langsung. Kiriman keempat menunggu. Approve menghasilkan tepat satu handoff tambahan. Reject menghasilkan nol. Aksi ganda dan respons yang hilang konsisten dengan tabel permintaan.
- **F02.3** Target yang keluar saat dialog terbuka atau saat menunggu approval tidak menerima pekerjaan. Tugas dari ruang lain ditolak. Tidak ada perubahan pemilik tugas.
- **F02.4** Dua tab dan tampilan 390 piksel dapat mengikuti status sampai selesai, termasuk PASS, Stop dan penyambungan ulang.

## F03

### Laporan pemakaian agen 7 dan 30 hari

**Skenario.** Pemilik ingin membandingkan pemakaian token seminggu terakhir antaragen dan melihat bagian yang merupakan perkiraan. Pengguna akun Muse juga ingin melihat angka akunnya sendiri tanpa menganggap seluruh angka tersebut milik tiap agen yang ditautkan.

**Landasan.** [agent_usage_daily](../../apps/server/src/db.ts#L390) memisahkan token terukur, estimasi dan run. [Muse](../../apps/server/src/muse-accounts.ts#L1805) sudah memiliki statistik akun. [Ringkasan saat ini](../../apps/server/src/routes.ts#L1606) berorientasi hari ini. Statistik gabungan per rentang harus menunggu B11.

### Definisi dan sumber angka

| Angka | Sumber dan aturan |
| --- | --- |
| Terukur | `tokens_in + tokens_out` dari penggunaan yang dilaporkan adapter untuk run agen |
| Estimasi | `est_tokens_in + est_tokens_out`, termasuk estimasi panjang teks Muse. Tampilkan label eksplisit. |
| Run tercatat | `runs` pada agregat agen, selaras dengan kebijakan pencatatan Hub. Jangan menyamakannya dengan semua percobaan jaringan. |
| Estimasi akun Muse | Tampilan akun milik pengguna melalui endpoint akun yang ada. Dapat memuat percobaan gagal. Tidak dijumlahkan ke grafik agen. |
| Hari | Tanggal kalender Asia/Jakarta, termasuk hari berjalan. 7 hari berarti hari ini dan enam hari sebelumnya. |

**Cakupan.** Versi pertama melaporkan agen yang masih terdaftar dalam workspace aktif. Nyatakan batas ini pada tampilan dan jangan mengeklaim biaya penagihan. Simpan tanggal awal atribusi baru per engine dalam `meta`. Tandai hari migrasi sebagai parsial bila berlangsung di tengah hari. Untuk hari lebih lama, pertahankan data non-Muse yang sudah tercatat dan beri tanda bahwa atribusi Muse tidak tersedia. Tidak ada pengisian ulang berdasarkan konfigurasi agen terkini.

Usulan `GET /api/usage/history?days=7&agentId=a-1` dengan `days` hanya 7 atau 30, default 7. Tanpa `agentId` tampilkan agregat per tanggal dan agen workspace. Terapkan hak baca setara ringkasan agen yang ada. Tetap gunakan pemeriksaan pemilik akun untuk statistik Muse. Contoh potongan respons dengan satu hari beraktivitas

```json
{
  "timeZone": "Asia/Jakarta",
  "from": "2026-12-09",
  "to": "2026-12-15",
  "museAttributedFrom": "2026-12-12",
  "rows": [
    {
      "date": "2026-12-15",
      "agentId": "a-1",
      "tokensIn": 800,
      "tokensOut": 200,
      "estTokensIn": 40,
      "estTokensOut": 60,
      "runs": 2
    }
  ]
}
```

**Query dan antarmuka.** Gunakan satu query `agent_usage_daily JOIN agents` dengan workspace, rentang tanggal dan agen opsional. Manfaatkan kunci `(agent_id,date)` serta indeks agen per workspace. Ukur dengan `EXPLAIN QUERY PLAN` sebelum menambah indeks. Klien melengkapi hari tanpa aktivitas dengan nol pada periode cakupan penuh. Beri penanda periode parsial dan keterangan data yang tidak tersedia. Sediakan pemilih periode dan agen, dua seri berlabel, tabel yang dapat dibaca pembaca layar, serta tombol muat ulang tanpa mengubah ruang. Tunda ekspor, prediksi biaya, dan pembatasan anggaran otomatis.

### Kriteria penerimaan

- **F03.1** Contoh menghasilkan 1.000 token terukur, 100 estimasi dan dua run. Penjumlahan per hari sama dengan per agen pada himpunan yang sama.
- **F03.2** Dua agen yang memakai akun sama tidak menggandakan pemakaian. Satu hari historis tanpa atribusi Muse diberi tanda. Memilih seluruh agen tidak menggabungkan statistik akun ke dalam total.
- **F03.3** Uji batas 23.59 dan 00.00 WIB, pergantian bulan serta tahun, agen yang dihapus, pergantian workspace dan periode kosong. Hari ini konsisten dengan `/api/usage/summary` setelah B11.
- **F03.4** Dataset lokal 100 agen × 30 hari dapat dimuat dengan satu permintaan ringkasan tanpa memanggil penyedia model. Catat waktu, ukuran respons dan jumlah kueri. Tentukan target produksi setelah ada pengukuran perangkat dan server yang representatif.
