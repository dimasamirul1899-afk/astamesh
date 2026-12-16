# Spesifikasi perbaikan bug

[Ringkasan](README.md) · [Bukti dan program uji](verifikasi.md) · [Urutan implementasi](rencana-implementasi.md) · [Fitur terkait](spesifikasi-fitur.md)

Temuan pada `17e7275`. Semua tiket di bawah masih terbuka. **P0** berpotensi menghilangkan data atau mengirim informasi ke lingkup yang salah. **P1** memutus alur inti atau menghasilkan informasi yang dapat memicu tindakan keliru. **P2** membatasi kegunaan atau kualitas verifikasi. Tingkat bukti berlaku pada perilaku yang diuji, bukan frekuensi di produksi.

| ID | Prioritas | Gejala utama | Bukti |
| --- | --- | --- | --- |
| [B01](#b01) | P0 | Ruang tim ikut terhapus ketika tersisa satu agen | Engine dan SQLite |
| [B02](#b02) | P0 | Event penghapusan agen kehilangan konteks workspace | Inspeksi jalur event |
| [B03](#b03) | P1 | Persetujuan handoff keempat berulang tanpa pengiriman | Engine dan SQLite |
| [B04](#b04) | P1 | Penolakan tidak disiarkan, masa berlaku dan cakupan izin menyesatkan | Engine untuk penolakan, inspeksi UI dan CLI |
| [B05](#b05) | P1 | Pesan terbaru hilang dari tampilan setelah 200 pesan | Engine dan Chrome |
| [B06](#b06) | P1 | Tombol Hentikan tertinggal setelah stream berakhir | Engine dan Chrome |
| [B07](#b07) | P1 | Draf ikut berpindah ruang | Chrome |
| [B08](#b08) | P1 | Antrean menyimpan penolakan tetap dan memberi laporan keberhasilan keliru | Chrome dengan 403 sintetis dan reconnect |
| [B09](#b09) | P1 | Transisi tugas gagal tetap mengubah pemilik dan status klien tertinggal | Engine dan inspeksi UI |
| [B10](#b10) | P2 | Pencarian memori tanpa kecocokan memberi hasil lain | Engine dan inspeksi filter |
| [B11](#b11) | P1 | Estimasi Muse terhitung berulang pada akun bersama | Fixture basis data |
| [B12](#b12) | P1 | Jeda hanya memberi notifikasi dan Handoff mengirim chat biasa | Chrome dan SQLite |
| [B13](#b13) | P2 | Tes instrumentasi Android mengharapkan ID aplikasi contoh | Inspeksi Gradle dan Java |

## B01

### Ruang tim terhapus bersama agen terakhir

**Reproduksi.** Buat ruang biasa dengan agen A dan B, simpan satu pesan, keluarkan B, lalu hapus A. Hanya lakukan pada fixture. Dalam uji `ruang`, ID ruang masuk `privateRoomIds` dan jumlah pesan turun menjadi nol. [Dialog hapus](../../apps/web/src/components/AgentsView.tsx#L662) menyatakan pesan di ruang bersama tetap ada.

**Penyebab.** [deleteAgentCascade](../../apps/server/src/store.ts#L199) menganggap semua ruang dengan tepat satu anggota nonmanusia sebagai ruang pribadi, lalu menghapus pesan, tugas, bukti, memori dan ruang. [Tombol ruang pribadi](../../apps/web/src/components/AgentsView.tsx#L702) memakai nama dan jumlah anggota. [isPrivateRoom](../../apps/server/src/memory.ts#L156) juga memakai jumlah anggota untuk membatasi konteks. Ketiga keputusan ini memiliki konsekuensi berbeda.

**Perubahan.** Hentikan penghapusan otomatis ruang yang asalnya tidak pasti. Tambahkan `rooms.private_agent_id TEXT NULL` melalui `ensureColumn`. Ruang biasa bernilai null. Tandai ruang pribadi baru hanya saat pemilik secara eksplisit memilih agen tujuan dalam workspace dan anggota sesuai. Setelah penambahan agen lain, lepaskan penanda secara permanen dalam transaksi yang sama dan beri tahu pengguna. Mengeluarkan anggota tidak mengaktifkan kembali penanda. Sebelum hapus, tampilkan nama ruang yang terdampak, validasi ulang penanda dan susunan anggota saat transaksi. Ruang lama tetap dipertahankan meski namanya cocok. Untuk kasus ambigu, izinkan pengarsipan atau peninjauan terpisah.

**Batas penting.** Jangan memperluas akses memori ruang lama. Pertahankan aturan konservatif konteks satu agen, terpisah dari kriteria penghapusan. Periksa juga logika penamaan ulang ruang saat agen diedit. Ubah fixture [agents-delete](../../apps/server/test/agents-delete.test.ts#L144) untuk menandai ruang yang memang sengaja pribadi.

**Lulus bila** ruang tim, Ruang Kerja awal, ruang lama ambigu dan pesan beserta bukti serta FTS bertahan. Hanya ruang bertanda dengan target tepat dan konfirmasi terkini boleh terhapus. Mengubah anggota sesudah pratinjau membatalkan konfirmasi lama. Jalankan ulang migrasi dua kali dan simulasi kegagalan di tengah transaksi.

## B02

### Lingkup event penghapusan agen

**Bukti statis.** [Route hapus](../../apps/server/src/routes.ts#L779) masih memegang workspace asli. [Hub](../../apps/server/src/hub.ts#L177) menerbitkan `agent.deleted` dengan ID agen dan ID ruang pribadi saja, sesuai [tipe event](../../packages/core/src/events.ts#L38). [eventWorkspace](../../apps/server/src/ws.ts#L189) tidak memetakan tipe ini. Kondisi penyaringan di `broadcast` memerlukan hasil workspace yang terisi. Akibatnya metadata penghapusan berpotensi dikirim di luar workspace. Tidak ada pengujian terhadap akun atau layanan nyata.

**Perubahan.** Sertakan workspace yang telah divalidasi dari route sebagai metadata internal pengiriman. Hindari lookup agen setelah penghapusan. Buat pemetaan event eksplisit untuk workspace, ruang, pengguna atau koneksi tunggal. Hentikan pengiriman event yang semestinya terbatas jika konteks hilang. Pertahankan `refreshAuth` dan `sendToUser`. Klien penerima juga membersihkan `memberIds` ruang yang bertahan serta memuat ulang tugas dan persetujuan yang terdampak.

**Lulus bila** tes unit dengan penerima tiruan memverifikasi hanya penerima workspace yang benar mendapat satu notifikasi, termasuk saat cache dingin. Event tanpa konteks dibuang. Tes batas sesi dan event perangkat tetap lulus. Tidak ada ID ruang dalam log diagnostik.

## B03

### Handoff tambahan kembali meminta persetujuan

**Reproduksi.** Kirim tiga `tell` pada satu tugas, minta yang keempat, setujui permintaan HTTP 202. Hasil `handoff approved true 3 1` menunjukkan keputusan approved, `executed_at` terisi, tiga handoff tersimpan dan satu permintaan pending baru.

**Penyebab.** [Batas tiga](../../apps/server/src/tasks.ts#L14) diperiksa [createHandoff](../../apps/server/src/hub.ts#L668). [executeApproval](../../apps/server/src/hub.ts#L710) menandai eksekusi lalu memanggil fungsi yang memeriksa batas yang sama. Handoff dan pesan ditulis lewat dua fungsi berbeda.

**Perubahan.** Pisahkan pemeriksaan permintaan baru dari pelaksanaan persetujuan spesifik. Keputusan harus terikat ke ID approval, aksi, aktor, workspace, ruang, tugas dan tujuan yang sudah divalidasi ulang. Jalur internal ini hanya dapat mengesahkan satu handoff tambahan. Jangan menerima parameter pembebasan batas dari HTTP atau tool. Pisahkan helper penulisan pesan tanpa transaksi dari [insertMessage](../../apps/server/src/store.ts#L388) yang sudah memanggil `tx`. Tulis keputusan, pesan, handoff dan penanda eksekusi dalam satu transaksi sinkron. Terbitkan event dan jadwalkan routing setelah commit. Jika validasi gagal, tampilkan alasan dan jangan tandai sudah dieksekusi. Pertahankan aturan persetujuan untuk permintaan berikutnya.

**Lulus bila** persetujuan menghasilkan empat handoff, tanpa pending pengganti. Penolakan menyisakan tiga. Dua klik serentak tidak menambah baris kelima. Kegagalan penulisan tidak meninggalkan pesan yatim. Permintaan kelima tetap butuh izin. Gunakan tes [integrasi](../../apps/server/test/integration.test.ts#L234) sebagai pola pemeriksaan keputusan kedua.

## B04

### Status, masa berlaku dan ruang lingkup persetujuan

**Bukti.** Hasil `tolak null rejected 0` menunjukkan approval tanpa waktu kedaluwarsa berhasil ditolak tanpa event keputusan dari Hub. [Route](../../apps/server/src/routes.ts#L1592) hanya memanggil Hub untuk approve. [mapApproval](../../apps/web/src/lib/api.ts#L537) menciptakan batas 15 menit sejak pemetaan ulang ketika nilainya null. [Kartu](../../apps/web/src/components/ApprovalCard.tsx#L46) selalu menjanjikan eksekusi sekali. [CLI](../../apps/server/src/hub.ts#L434) menggunakan [izin berulang](../../apps/server/src/approvals.ts#L123) untuk konfigurasi yang cocok.

**Perubahan.** Kirim satu `approval.decided` setelah keputusan tersimpan untuk kedua hasil, termasuk penolakan sistem yang relevan. Hilangkan emit ganda dari jalur eksekusi. Perbarui kartu dari respons dan event secara idempoten. Gunakan `expiresAt: string | null`, tampilkan “Tanpa batas waktu” untuk null. Bila ada tanggal, server memeriksa tenggat ketika memutuskan dan saat mencari izin aktif. Tolak aksi yang kedaluwarsa dan beri UI status yang dapat dimengerti. Jangan membuat tenggat saat render.

Untuk CLI, rekomendasi awal adalah **izin per permintaan** sesuai label saat ini. Ikat izin ke pemicu dan ruang yang sama. Jangan memakai kembali keputusan lama sebagai persetujuan baru secara otomatis. Simpan keputusan historis. Perubahan perilaku CLI perlu catatan rilis bagi pengguna yang mengandalkan izin berulang. Jika kebijakan berulang dipertahankan, sediakan pilihan eksplisit, batas waktu dan pencabutan sebelum mengaktifkannya.

**Lulus bila** dua klien melihat hasil sama tanpa pindah ruang. Memuat ulang tidak memperpanjang tenggat. Klien anggota tidak mendapat tombol keputusan. Pengujian memakai adapter tiruan untuk memastikan permintaan CLI kedua memerlukan keputusan baru.

## B05

### Riwayat berhenti pada 200 pesan pertama

**Bukti.** Fixture 205 pesan mengembalikan `1…200`, lalu `201…205` ketika kursor diberikan. Chrome hanya menampilkan sampai 200. [SQL](../../apps/server/src/store.ts#L423) mengurutkan naik, [klien](../../apps/web/src/lib/api.ts#L833) mulai dengan `after_seq=0&limit=200`. [Pemuatan awal](../../apps/web/src/lib/store.tsx#L318) dan [sambung ulang](../../apps/web/src/lib/store.tsx#L435) membaca satu halaman per ruang. [Muat lebih lama](../../apps/web/src/components/ChatView.tsx#L99) hanya memperbesar potongan lokal.

**Perubahan.** Tambahkan `latest=1` dan `before_seq` pada endpoint yang sama. Jadikan keduanya dan `after_seq` saling eksklusif. Pertahankan perilaku tanpa parameter untuk klien lama. Validasi bilangan bulat positif untuk limit 1–500, `after_seq` mulai 0. Baca halaman terbaru dan sebelumnya secara menurun dengan `limit + 1`, buang baris ekstra lalu balik hasil ke urutan naik. Kembalikan `messages` dan metadata halaman opsional berisi `oldestSeq`, `newestSeq` dan `hasMore` sesuai arah.

Muat 60 pesan terbaru ruang aktif terlebih dahulu, kemudian muat ruang lain saat dibuka. Simpan posisi gulir saat menyisipkan riwayat. Setelah koneksi pulih, ulangi `after_seq` dari urutan persisten terakhir yang berkesinambungan sampai habis. Gabungkan HTTP dan WS menurut ID, urutkan per ruang, satukan trace ke induk hanya sekali. Jangan gunakan nomor sementara sebagai kursor. Hindari memajukan `seen_seq` ruang latar ketika menyinkronkan data. Pertahankan ruang aktif yang valid ketika data disegarkan.

**Lulus bila** kasus 0, 60, 61, 200, 205 dan 501 pesan dapat ditelusuri lengkap. Untuk 205 pesan teks, halaman awal berisi 146–205. Uji 401 pesan masuk selama offline, event bersamaan dengan GET, dua halaman yang berbagi induk dan trace, serta pindah ruang saat permintaan masih berjalan.

## B06

### Stream berhenti tetapi composer tetap menunggu

**Bukti.** Uji mock mengirim satu delta, lalu Stop. Hub selesai dengan pesan sistem dan error. Chrome tetap memiliki satu tombol Hentikan dan nol tombol Kirim. [Hub](../../apps/server/src/hub.ts#L494) menghentikan loop dengan hasil awal error. [Store](../../apps/web/src/lib/store.tsx#L185) mencari balasan final berdasarkan ruang dan pengirim. Pesan sistem memiliki pengirim berbeda. [Composer](../../apps/web/src/components/Composer.tsx#L14) masih menemukan pesan sementara yang streaming.

**Perubahan.** Tetapkan hasil terminal `completed | passed | stopped | failed` per run. Tambahkan event `message.done` di core, pemetaan klien dan pembatasan per ruang di WS. Bawa `roomId`, `agentId`, `messageId` sementara, `outcome` dan `finalMessageId` opsional. Bersihkan controller, status, reservasi dan gelembung sementara pada setiap jalan keluar. Kirim penutup sekali setelah hasil final tersimpan. Stop oleh pengguna tidak menambah penghitung error. Untuk kegagalan, tampilkan satu pesan yang dapat ditindaklanjuti. Saat reconnect, bersihkan sementara yang telah usang dan rekonsiliasi dengan data persisten.

**Lulus bila** sesudah delta lalu Stop, tombol Kirim tersedia lagi tanpa refresh dan pesan berikutnya berhasil. Uji juga error setelah delta, PASS, Stop dua kali, agen dihapus, serta dua ruang yang memakai agen sama. Tidak ada sisa reservasi atau hasil final ganda.

## B07

### Draf berpindah ke ruang lain

**Bukti.** Ketik `DraftRiset` di Riset tanpa mengirim, lalu pilih Lain. Uji Chrome membaca teks yang sama dari kotak pesan di Lain. [Composer](../../apps/web/src/components/Composer.tsx#L8) menyimpan teks dan pilihan mention pada instance yang sama. [ChatView](../../apps/web/src/components/ChatView.tsx#L136) tidak mengikatnya ke ruang. [sendMessage](../../apps/web/src/lib/store.tsx#L416) memakai ruang aktif saat pengiriman.

**Perubahan.** Simpan draf di memori dengan kunci engine, pengguna, workspace dan ruang. Reset saran mention, pilihan balasan serta tinggi bidang saat berpindah. Ambil salinan ID ruang dan versi teks ketika mengirim. Bersihkan hanya versi yang berhasil diserahkan ke antrean yang benar atau dikonfirmasi server. Hapus draf saat logout, ruang terhapus atau identitas berubah. Jangan menyimpan isi draf di log atau penyimpanan persisten pada tahap awal.

**Lulus bila** A → B menampilkan draf milik B atau bidang kosong, lalu kembali ke A memulihkan teks A. Respons lambat dari A tidak menghapus teks baru B. Ulangi melalui drawer seluler dan pergantian akun.

## B08

### Antrean kirim ulang dan status keberhasilan

**Bukti.** Ketika Chrome menerima respons 403 buatan, UI menampilkan satu pesan menunggu koneksi. Saat WS lokal diputus lalu tersambung lagi, POST kembali ditolak. Label satu pesan menunggu dan notifikasi satu pesan terkirim muncul bersamaan. [Store](../../apps/web/src/lib/store.tsx#L416) memasukkan semua kesalahan ke antrean. [Loop retry](../../apps/web/src/lib/store.tsx#L447) mengantrekan kembali kegagalan tetapi toast menghitung seluruh percobaan sebagai sukses. Respons POST berhasil juga diabaikan sehingga tampilan bergantung pada WS. Antrean hanya berisi ruang dan teks tanpa identitas asal.

**Perubahan.** Bedakan kegagalan jaringan, penolakan tetap, sesi berakhir, dan respons ambigu. Untuk 400/403/404/422, pulihkan teks serta beri alasan tanpa retry otomatis. Untuk 401, hentikan pemrosesan sampai identitas jelas. Gabungkan respons sukses dengan event WS menurut ID. Kaitkan setiap entri ke identitas dan ruang B07. Batalkan pekerjaan lama saat logout atau perpindahan workspace. Tampilkan jumlah aktual berhasil, tertunda dan gagal.

Sebelum retry otomatis pada timeout yang mungkin sudah tersimpan, tambahkan `clientMessageId` opsional ke skema pesan, jalur POST dan kolom nullable `messages.client_message_id`. Buat indeks unik parsial `(room_id, sender_id, client_message_id)` untuk ID non-null setelah kolom tersedia. ID yang sama dan payload identik mengembalikan pesan semula tanpa memicu routing lagi. Konten berbeda dengan ID sama ditolak 409. Selama server lama belum mendukungnya, tampilkan “Pengiriman belum terkonfirmasi” dan lakukan rekonsiliasi sebelum retry manual.

**Lulus bila** 403 tidak diulang, dua sukses dari tiga percobaan dilaporkan tepat, respons hilang setelah commit tetap menghasilkan satu pesan dan satu routing, dan entri akun A tidak dikirim oleh akun B. UI menjelaskan antrean sementara hilang bila halaman ditutup.

## B09

### Tugas berubah setelah permintaan gagal

**Bukti.** Batalkan tugas tanpa pemilik, panggil start. Status 409 tetapi `owner_agent` terisi. Dua kali start pada tugas working mengganti `execution_id`. Uji REST membuat dan memulai tugas tanpa satu pun `task.updated`. [startTask](../../apps/server/src/tasks.ts#L89) menulis pemilik sebelum validasi status. [cancelTask](../../apps/server/src/tasks.ts#L165) tidak memeriksa status lama. [Route tugas](../../apps/server/src/routes.ts#L1427) dan [jalur tool](../../apps/server/src/tools.ts#L264) berbeda dalam menerbitkan event.

[TaskBoard](../../apps/web/src/components/TaskBoard.tsx#L72) dapat menawarkan verifikasi saat tugas belum `input_required` dan tidak memeriksa verifier yang ditunjuk. [API web](../../apps/web/src/lib/api.ts#L880) hanya menyimpan bukti dan menyetujui. [Pemetaan tugas](../../apps/web/src/lib/api.ts#L471) mengisi bukti dengan array kosong ketika daftar tidak memuat rinciannya. Label “Agent terhapus” dipakai saat identitas pemeriksa sebenarnya belum dicatat.

**Perubahan.** Validasi status, aktor dan relasi sebelum menulis. Gunakan satu transaksi atau UPDATE bersyarat untuk klaim dan eksekusi. Ulang start oleh pemilik yang sama saat working mengembalikan hasil sekarang. Larang pembatalan status terminal. Terbitkan `task.updated` sekali setelah commit melalui satu jalur untuk REST dan tool. Bedakan bukti belum dimuat dari jumlah nol. Perbarui detail aktif tanpa `retryLoad` seluruh aplikasi. Aturan produk tambahan dijabarkan di [F01](spesifikasi-fitur.md#f01).

**Lulus bila** 403/409/422 mempertahankan seluruh nilai lama, dua klaim berbeda hanya memenangkan satu aktor, penolakan mengembalikan tugas ke working, dan dua tab tetap konsisten. Riwayat lama tanpa pemeriksa diberi label “Pemeriksa belum tercatat”.

## B10

### Pencarian memori memberi kecocokan semu dan hasil kategori tidak lengkap

**Bukti.** Dalam 56 catatan, kata `zzzznomatch` menghasilkan 50 hasil. Satu catatan ruang berprioritas rendah tidak masuk 50 besar global, tetapi pencarian dengan lingkup ruang tepat mendapatkannya. [searchMemory](../../apps/server/src/memory.ts#L97) menggunakan catatan terkini setiap kali hasil FTS kosong. Kesalahan FTS juga masuk jalur ini. [Klien](../../apps/web/src/lib/api.ts#L890) menerapkan kategori setelah limit. [MemoryBrowser](../../apps/web/src/components/MemoryBrowser.tsx#L25) mengirim permintaan tiap perubahan tanpa melindungi urutan hasil.

**Perubahan.** Pisahkan pencarian interaktif ketat dari strategi pengambilan konteks agen. Pada UI, kueri bermakna tanpa kecocokan menghasilkan daftar kosong. Kueri kosong tetap menampilkan rekomendasi. Untuk masukan tanpa istilah yang bisa dicari, tampilkan petunjuk. Jika FTS gagal, laporkan galat terkendali. Tambah filter `category=global|room|agent|user` yang dipetakan ke kondisi SQL tetap sebelum limit, sambil menjaga `scope` spesifik dan workspace. Jangan mengirim kategori `room` sebagai nilai literal scope. Gunakan nomor permintaan atau AbortController agar hanya hasil terakhir diterapkan. Jangan mencampur event baru yang tidak cocok ke hasil aktif.

**Lulus bila** hasil fixture berubah menjadi 0 untuk kata asing dan 1 untuk kategori room. Catatan yang sudah diganti tetap tersaring, pencarian kosong berfungsi, dan tes [isolasi memori](../../apps/server/test/memory-isolation.test.ts) tetap lulus. Kegagalan FTS mempunyai tampilan berbeda dari hasil kosong.

## B11

### Estimasi akun Muse berlipat pada ringkasan agen

**Bukti.** Fixture mengaitkan dua agen ke satu ID akun buatan dengan 80 token masuk dan 20 keluar. [agentUsageToday](../../apps/server/src/agent-usage.ts#L140) memberi masing-masing 100, kemudian [klien](../../apps/web/src/lib/api.ts#L928) menjumlahkannya menjadi 200. [Penghitung akun](../../apps/server/src/muse-accounts.ts#L1773) berbasis akun per tanggal, sedangkan [Hub](../../apps/server/src/hub.ts#L549) melewatkan pencatatan per agen untuk Muse. Atribusi historis juga mengikuti konfigurasi agen saat dibaca.

**Perubahan.** Pisahkan statistik akun dan agen. Pastikan satu eksekusi yang dapat diatribusikan dicatat ke `agent_usage_daily` dengan ID agen dan tanggal saat eksekusi, termasuk estimasi Muse. Pertahankan `muse_usage_daily` untuk tampilan akun, percobaan dan penggunaan yang tidak dapat diatribusikan. Hentikan penyalinan agregat akun ke setiap agen. Untuk data lama tanpa pembagian yang dapat dibuktikan, tampilkan status “Atribusi belum tersedia”. Jangan membagi rata, menebak dari pemetaan saat ini atau menambahkan kembali total akun. Detail masa transisi ada di [F03](spesifikasi-fitur.md#f03).

**Lulus bila** dua agen dengan kontribusi terukur melalui fixture 40 dan 60 menghasilkan total agen 100. Satu akun historis dengan 100 tanpa rincian hanya muncul di statistik akun. Mengubah akun agen tidak memindahkan riwayat. Angka API terukur dan estimasi tetap terpisah. Tidak ada panggilan Muse sungguhan.

## B12

### Jeda dan handoff belum menjalankan aksi yang dijanjikan

**Bukti.** Di ruang uji dengan dua agen mock, klik Jeda tidak menghasilkan perubahan HTTP. Setelah memilih pesan agen sumber lalu menekan Handoff ke sini, agen tujuan yang baru dijeda tetap menjawab sekali. Browser mengirim POST pesan biasa dan jumlah baris handoff tetap nol. [Panel kanan](../../apps/web/src/components/RightPanel.tsx#L195) hanya menampilkan toast untuk Jeda. Tombol Handoff mengirim teks mention generik. [ChatView](../../apps/web/src/components/ChatView.tsx#L71) membuang pesan asal. [mapMessage](../../apps/web/src/lib/api.ts#L432) tidak membaca `toAgent` dari bagian data handoff yang dibuat [Hub](../../apps/server/src/hub.ts#L682), sementara [kartu](../../apps/web/src/components/MessageItem.tsx#L271) memerlukan `handoffTo`.

**Perubahan segera.** Hilangkan klaim sukses Jeda. Sembunyikan atau nonaktifkan kontrol disertai alasan sampai ada kebijakan jeda yang tersimpan. Bedakan dari Stop satu rantai. Ubah label aksi mention menjadi “Minta lewat chat” dan nonaktifkan penerusan pesan yang belum tersambung. Implementasikan handoff terstruktur melalui [F02](spesifikasi-fitur.md#f02).

**Lulus bila** setiap notifikasi sukses mempunyai perubahan yang bisa dibaca kembali. Mention tidak menjanjikan perubahan penanggung jawab. Setelah F02 aktif, satu klik konfirmasi menghasilkan satu handoff atau satu permintaan persetujuan yang jelas.

## B13

### Tes Android masih memeriksa paket contoh

**Bukti statis.** [ExampleInstrumentedTest](../../apps/mobile/android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java#L24) mengharapkan `com.getcapacitor.app`. [applicationId](../../apps/mobile/android/app/build.gradle#L7) serta [konfigurasi Capacitor](../../apps/mobile/capacitor.config.ts#L4) menggunakan `id.astastore.astamesh`. Tes ini tidak termasuk `npm test` dan belum dijalankan pada perangkat.

**Perubahan.** Pindahkan tes ke paket aplikasi, ganti asersi contoh dengan pemeriksaan identitas target dan tambahkan smoke pembukaan MainActivity. Pisahkan tes aturan proxy lokal dari tes pada perangkat. Catat kebutuhan Java 21, SDK 35 dan hasil sinkronisasi Capacitor.

**Lulus bila** `testDebugUnitTest` serta `connectedDebugAndroidTest` lulus di lingkungan Android yang siap. Tes menguji identitas aplikasi yang diharapkan dan kegagalan registrasi aktivitas dapat terdeteksi.

## Catatan yang belum dipromosikan menjadi bug

- [Router](../../packages/core/test/router.test.ts#L49) dapat memilih dua agen ketika manusia menyebut dua handle. [Hub relay](../../apps/server/src/hub.ts#L374) berhenti setelah balasan sukses pertama. Sepakati apakah pilihan berarti urutan kandidat atau kewajiban menjawab, lalu uji ujung ke ujung sebelum mengubah jumlah panggilan model.
- [Tes timeout Gemini CLI](../../apps/server/test/gemini-cli.test.ts#L206) gagal sekali lalu lulus secara serial dan pada pengulangan penuh. Ukur waktu mulai, pembatalan dan penutupan proses secara terpisah. Pertahankan asersi bahwa proses turunan tidak menyelesaikan pekerjaan setelah dibatalkan.
- Ukuran aset JavaScript utama melebihi ambang peringatan build. Ukur waktu interaktif di Android dan desktop sebelum memecah bundle. Tidak ada bukti angka latensi pengguna produksi.
