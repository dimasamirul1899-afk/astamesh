# Desain Marketplace Skill dan Topup ASTAC — v0.20.0 sisi mesh

Status: DISETUJUI OWNER pada 18 Desember 2026 melalui percakapan; rencana TDD dan implementasi diizinkan.
Tanggal: 18 Desember 2026.
Baseline: tag `v0.18.1`, commit `d0facd1bd24bb8e765c0fb2312e6b00afb30710b`.
Lokasi kerja: `C:\Users\TEKNOS\Documents\ASTA\astamesh-codex`.
Branch: `marketplace-v020`.

## Tujuan dan batasan

Pengguna menjual dokumen SKILL.md lintas workspace, membeli dengan saldo bot ASTAC, dan memasangnya pada agent sendiri. Penjual menerima seluruh harga (fee 0%). Pengguna tanpa Telegram dapat membeli ASTAC lewat QRIS, menerima saldo wallet mesh hanya setelah SETTLED, lalu memindahkannya sekali ke bot saat menghubungkan Telegram.

Brief owner adalah sumber kebutuhan. Keputusan tambahan di bawah merupakan usulan implementasi, bukan persetujuan yang sudah diberikan. Kontrak bot yang dituliskan owner diperlakukan sebagai tetap; tidak ada perubahan bot dalam pekerjaan ini.

- Checkout utama `astamesh` tidak dipakai untuk perubahan, build, atau instalasi.
- Jangan ubah `apps/server/src/tools.ts`, `apps/server/src/brains/astac-free.ts`, maupun `apps/web/src/components/AgentDetail.tsx` (termasuk toggle kapabilitas).
- Jalur debit token Model A tetap utuh. Tidak mengubah respons kontrak link/verify atau provision.
- Migrasi baru hanya `apps/server/migrations/pg/0006_marketplace_topup.sql`; nomor 0005 milik v0.19.0.
- Tidak merge, deploy, bump versi, mengakses VPS, atau menggunakan pembayaran uang nyata.
- Commit bertahap berbahasa Indonesia, stage path eksplisit. Pulihkan perubahan hasil tooling pada `package-lock.json` dan `apps/web/tsconfig.tsbuildinfo` sebelum commit.
- Push hanya branch `marketplace-v020`. Laporan diberikan dalam percakapan kepada owner untuk diteruskan ke Malika, tanpa mengirim pesan eksternal.

## Temuan baseline dan pendekatan

`db.ts` menyediakan driver async SQLite/PostgreSQL, transaksi, serta migrasi saat boot; skema SQLite berada di file ini, bukan di `store.ts`. `store.ts` adalah lapisan CRUD agent. `routes.ts` memiliki guard sesi pengguna, guard owner workspace, dan guard internal loopback. `astac-bot.ts` sudah membaca secret dari file dan menerapkan timeout. `astac-link.ts` menyimpan link dan memiliki outbox khusus debit token, yang tidak akan dipakai untuk marketplace.

Skill agent sudah berupa `card.skills[].content`, dibatasi 20.000 karakter oleh schema core. `brains/shared.ts` menyisipkan kontennya sebagai `## Skill: <nama>`. Tidak perlu mengubah brain atau tools. UI memakai `View` dalam store, lazy components dalam App, token gaya yang ada, dan `lucide-react`.

Pendekatan yang direkomendasikan: modul marketplace, wallet, dan klien bot perdagangan terpisah di server yang ada, dengan jurnal transaksi database dan worker retry kecil. Integrasi `app.ts`/`routes.ts` dibatasi registrasi, lifecycle, serta hook merge setelah verifikasi/status link.

Alternatif request sinkron tanpa jurnal tidak memenuhi pemulihan setelah proses mati atau respons bot hilang. Layanan pembayaran terpisah/antrean Redis baru menambah operasi di luar kebutuhan v1 dan menyulitkan desktop SQLite. Karena itu, hanya pendekatan modul plus jurnal yang diteruskan dalam rancangan ini; pilihan ini masih menunggu persetujuan owner bersama dokumen.

## Invarian transaksi

1. Harga, nominal, delta, dan saldo menggunakan integer aman; tolak angka pecahan, negatif, non-finite, dan perkalian/penjumlahan yang melebihi batas integer aman JavaScript. PostgreSQL menggunakan BIGINT untuk jumlah ASTAC; parser harus diperiksa terhadap batas aman aplikasi.
2. Setiap langkah bot mempunyai request ID tetap, payload tersimpan, dan hasil persisten. Tidak membuat ID baru untuk retry akibat timeout.
3. Database tidak menahan transaksi terbuka selama panggilan jaringan.
4. Unique constraint, compare-and-swap perubahan tahap, dan claim/lease persisten mencegah dua worker memajukan tahap yang sama. Bukan hanya mutex dalam satu proses. Worker lama tidak boleh menyimpan hasil setelah kehilangan lease; payload/idempotensi bot membatasi efek panggilan yang tumpang tindih.
5. Kredit wallet, ledger, dan status settlement ditulis dalam satu transaksi. Nilai ledger adalah bukti pembukuan, bukan tombol kredit manual.
6. `settled` tidak boleh mundur menjadi pending/expired/failed karena respons polling terlambat. `expired` tidak memberi kredit; callback SETTLED autentik yang terlambat tetap diproses sekali.
7. Semua route finansial pengguna memerlukan sesi pengguna. Token agent tidak boleh membeli, topup, atau mengelola wallet.

## Skema data

Enam tabel utama mengikuti field brief:

- `skill_listings`: id, seller_user_id, title, description, skill_md, skill_sha256, price_astac, status, sales_count, created_at, updated_at.
- `skill_purchases`: id, listing_id, buyer_user_id, price_astac, txid unik, status, created_at. Tambahan metadata tahap: buyer_telegram_id, seller_telegram_id, stage, attempts, next_retry_at, last_error_code, lease_token, lease_until, updated_at. Snapshot identitas Telegram dan harga tidak berubah saat retry.
- `mesh_wallets`: user_id PK, balance_astac, frozen, created_at, updated_at. Tambahan merge_request_id, merge_amount_astac, merge_telegram_id, merge_status, merge_error_code, merged_at, lease_token, lease_until. Payload merge pertama menjadi tetap sampai hasilnya pasti.
- `mesh_wallet_ledger`: id, user_id, delta_astac, reason, ref unik, created_at. Reasons mengikuti brief; v1 hanya menulis `topup_settled` dan `merge_out`. Tidak menyediakan API `adjust`.
- `topup_invoices`: invoice_id PK, user_id, amount_rp, astac_amount, status, credited_to, settled_at, created_at; tambahan request_id unik nullable, qr_string, qr_image_url, expires_at, updated_at.
- `topup_requests` (tabel pendukung tambahan): request_id PK, user_id, client_request_id, amount_rp, status, invoice_id nullable, attempts, next_retry_at, last_error_code, lease_token, lease_until, created_at, updated_at. Unique(user_id, client_request_id). Diperlukan sebelum invoice_id dari bot diketahui, khususnya 502/restart.

Nama enam tabel di atas mencakup lima tabel domain dalam brief dan satu tabel jurnal tambahan. Foreign key pengguna/listing dijaga; tidak menghapus riwayat finansial secara cascade. CHECK memastikan enum dan nilai nonnegatif. Partial unique index `(buyer_user_id, listing_id)` untuk completed memenuhi brief; index tambahan untuk status pending/completed mencegah dua debit konkuren sebelum completed. Refunded/failed dapat dicoba sebagai pembelian baru melalui tindakan baru yang eksplisit.

Migrasi SQLite diterapkan di pemilik skema sebenarnya (`db.ts`), dengan operasi store dalam modul baru. Migrasi PostgreSQL 0006 berdiri sendiri terhadap baseline 0004 dan tidak tergantung 0005. Loader saat ini mencatat nama file yang sudah diterapkan, sehingga nomor yang dilewati tidak perlu file placeholder.

## Marketplace: akses, unggah, dan lifecycle listing

Marketplace global untuk semua sesi pengguna pada satu engine, lintas workspace; tidak publik anonim. Identitas penjual yang diekspos hanya display name dan ID yang diperlukan, bukan email/Telegram.

`POST /api/marketplace/listings` menerima JSON `{title, description, filename, skill_md, price_astac}`. UI membaca file lokal; server memvalidasi filename berekstensi `.md` tanpa membukanya sebagai path. UTF-8 skill maksimal 262.144 byte, title 3–80 karakter setelah trim, description 10–2.000, price integer minimal 100. Tolak dokumen kosong/UTF-8 tidak valid bila upload decoding mendeteksinya. SHA-256 dihitung atas konten yang disimpan. Batas body route memperhitungkan overhead/escaping JSON, sementara batas dokumen tetap byte UTF-8. Tidak memerlukan dependency baru untuk unggah.

`GET /api/marketplace/listings` menampilkan listing active dengan pagination terbatas; response memuat title, seller, price, sales_count, description dan sepuluh baris pertama skill. `GET /api/marketplace/listings/:id` mengembalikan preview yang sama, tanpa skill penuh untuk nonpemilik/nonpembeli. Konten penuh tersedia hanya bagi penjual dan pembeli completed melalui detail/my. Markdown dirender dengan komponen sanitasi yang ada atau sebagai teks, tanpa raw HTML.

`POST /api/marketplace/listings/:id/unlist` hanya penjual; idempoten. `POST /api/internal/marketplace/remove` menerima `{listingId}`, takedown idempoten. Unlisted menghentikan penjualan baru, tetapi pembeli lama tetap dapat memasang. Removed menghentikan penjualan dan pemasangan baru; riwayat tetap terlihat dan skill yang sudah terpasang tidak dihapus dari agent. Tidak ada edit/relist atau penghapusan permanen dalam v1.

`GET /api/marketplace/my` mengembalikan listing dan pembelian pengguna, termasuk status pending/refunded/failed, pesan error aman, serta informasi truncation.

## Pembelian dan pemulihan kegagalan

`POST /api/marketplace/listings/:id/buy` menggunakan saldo bot saja. Tolak beli sendiri, listing nonaktif, dan kepemilikan completed. Periksa link lokal serta balance bot pembeli dan penjual (`linked=true`, `status=active`) sebelum memulai transaksi baru. Pesan untuk link yang belum tersedia mengarahkan ke `Pengaturan → Hubungkan Telegram`; link pending/disabled diberi penjelasan berbeda. Saldo UI bukan otorisasi debit; bot tetap otoritatif.

Urutan yang disimpan:

1. Buat purchase pending, txid, snapshot harga dan kedua Telegram ID; tahap `debit`.
2. Debit buyer dengan `<txid>:buy`, reason `marketplace_buy`.
3. Setelah debit pasti berhasil, persist tahap `sale`, kredit seller penuh dengan `<txid>:sale`, reason `marketplace_sale`.
4. Setelah sale pasti berhasil, ubah pending ke completed dan naikkan sales_count sekali dalam transaksi yang sama.
5. Jika debit ditolak pasti (misalnya insufficient), failed; tidak ada sale/refund.
6. Jika sale ditolak pasti tanpa kredit, persist tahap `refund`; kredit buyer dengan `<txid>:refund`, reason `marketplace_refund`. Refunded hanya setelah refund sukses.

Timeout, koneksi putus, respons malformed, dan HTTP 5xx berarti hasil mungkin sudah diterapkan bot. Ulangi langkah yang sama, jangan langsung refund. Inilah penafsiran aman atas “credit gagal → refund”. Error pasti harus berasal dari respons bisnis bot yang tervalidasi menyatakan tidak terjadi kredit; HTTP 502 sendiri bukan bukti tersebut. Retry refund yang gagal tetap pending dan terlihat sebagai dana belum dikembalikan; tidak ditandai refunded atau failed sehingga utang hilang.

Klik ganda saat pending mengembalikan purchase yang sama; setelah completed ditolak sebagai sudah punya. Worker memulihkan pending setelah restart dengan backoff terbatas per interval, tanpa menghapus kewajiban setelah sejumlah percobaan. Listing yang di-unlist/removed saat transaksi sudah berjalan tidak membatalkan transaksi finansial yang sudah dimulai; hak install mengikuti status takedown saat install.

## Pemasangan skill

`POST /api/marketplace/purchases/:id/install {agentId}` memeriksa purchase completed milik sesi, agent non-human milik pembeli, keanggotaan workspace aktif, dan hak owner workspace sesuai guard edit agent yang ada. Agent user lain atau workspace lain ditolak walaupun ID diketahui. UI menawarkan agent yang memenuhi kondisi ini.

Gunakan `getAgent`/`updateAgent`, schema card, dan `hub.announceAgentUpdated`. Jangan mengubah brain, tools, kapabilitas, credential, atau source. ID skill deterministik berdasarkan listing agar pemasangan ulang tidak menggandakan skill; skill lain tidak ditimpa berdasarkan nama. Pembaruan card serial dalam transaksi/row lock mencegah dua install saling menghapus. Maksimal sepuluh dokumen seperti UI lama; bila penuh, tampilkan error dan minta pengguna menghapus skill yang tidak diperlukan, bukan membuang diam-diam.

Simpan konten listing utuh. Konten terpasang maksimal 20.000 unit karakter sesuai schema, tanpa memotong surrogate pair. Respons mengembalikan `truncated`, panjang asli, dan panjang terpasang. UI preview/konfirmasi/install menyebut bahwa hanya bagian awal yang dipakai bila lebih panjang. Shared prompt yang ada sudah menambahkan `## Skill:`.

## Topup dan callback SETTLED

`POST /api/topup/create {amount_rp, request_id?}` memakai minimum Rp2.000 dan rasio 50 ASTAC/Rp. Field request_id pengguna opsional merupakan perluasan API mesh saja. UI selalu membuat UUID sebelum submit dan menyimpannya untuk retry; server men-scope ID itu terhadap user dan menyimpan request ID bot sendiri sebelum panggilan pertama. Key sama + nominal berbeda menghasilkan 409. Client tanpa key mendapat ID baru untuk setiap intent dan respons menyertakan key untuk retry. Retry 502 memakai ID bot sama.

Simpan QR, expiry, dan invoice setelah respons sukses tervalidasi; jangan menandai settled atau mengkredit hanya dari respons create. Upsert tidak boleh menghapus settlement jika callback tiba sebelum respons create. Gunakan qr_image_url yang dijanjikan kontrak bot untuk gambar QR, hanya dengan URL http(s), dan sediakan tombol salin qr_string. Jika gambar gagal dimuat, tampilkan kegagalan dan tombol coba muat ulang, dengan string tetap dapat disalin. Tidak memakai layanan QR pihak ketiga atau menambah dependency; jangan membuat invoice lain hanya karena gambar gagal dimuat.

`GET /api/topup/:invoiceId/status` hanya pemilik. Pending disegarkan dari bot; expired/failed disimpan tanpa kredit. Hasil bot SETTLED dapat masuk fungsi settlement yang sama setelah validasi invoice, nominal, credited_to, dan settled_at, sehingga GET tidak menjadi jalur kredit tanpa bukti SETTLED. Callback tetap jalur utama. Bot error mempertahankan status lokal dan menandai data belum berhasil diperbarui.

`GET /api/topup` adalah endpoint tambahan minimal untuk riwayat user dengan pagination. `GET /api/wallet` membuat wallet nol bila belum ada, menampilkan saldo mesh, frozen/merge status, status link, dan saldo bot secara terpisah. Saldo bot unavailable ditampilkan sebagai tidak tersedia, bukan nol.

`POST /api/internal/topup/settled` memvalidasi secret, JSON, user, invoice_id, request_id, amount_rp, rasio astac_amount, dan credited_to. Route internal baru memakai 403 `{ok:false,error:'forbidden'}` untuk auth/content-type yang tidak memenuhi kontrak; guard lama tidak diubah. Gunakan pemeriksaan loopback seperti baseline di samping secret. Error validasi non-auth terpisah dan tidak diakui sebagai settlement sukses.

- Invoice lokal ada: user, amount, dan credited_to yang sudah final harus cocok.
- Callback mendahului create response: boleh mencatat invoice dari callback autentik untuk user yang valid. Respons create yang datang kemudian harus cocok dan hanya melengkapi QR metadata.
- `credited_to=mesh`: ledger `topup:<invoice_id>` dan penambahan saldo atomik, sekali, termasuk ketika wallet sedang frozen (lihat merge).
- `credited_to=bot`: catat settled tanpa ledger kredit wallet.
- Replay persis: 200 `{ok:true}`; payload konflik: tolak tanpa mutasi. DB gagal: non-200 agar bot retry. Jangan membalas 200 sebelum commit.

## Merge sekali per pengguna dan race settlement

Hook dipanggil setelah link verify sukses, setelah provision/status link, pada GET wallet, dan lewat `POST /api/wallet/merge`. Respons link/provision lama tidak berubah jika merge gagal. Verifikasi link awal menghasilkan status pending; penolakan bot not_active tidak membatalkan link dan bisa dicoba lagi saat aktif. Wallet nol yang sudah ada tetap ikut merge satu kali.

Urutan normal: simpan snapshot saldo + Telegram ID + `merge-<userId>`, set frozen, commit; panggil merge bot; setelah `ok:true` untuk payload request tetap atau `already_merged` dengan merged_astac sesuai snapshot, tulis ledger `merge:<userId>`, kurangi saldo sebesar snapshot, tandai merged, buka frozen dalam transaksi. Kontrak tidak menjanjikan field jumlah dalam respons ok; jangan mensyaratkan field baru di bot. Tanpa kredit baru selama proses, hasilnya nol. Respons already_merged dengan jumlah mismatch tidak boleh menghapus saldo; simpan error untuk rekonsiliasi.

Kegagalan membuka frozen sesuai brief, tetapi snapshot/request payload tetap tersimpan untuk retry. Jangan mengganti amount pada ID yang hasilnya belum pasti. Operasi merge berikutnya harus menyelesaikan snapshot lama dahulu. Freeze menahan merge lain dan pembuatan topup baru, bukan membuang callback pembayaran yang sah. Dalam kondisi gagal tetapi merge masih belum pasti, topup baru tetap ditolak dengan pesan retry agar saldo tambahan tidak terjebak.

**Batas kontrak yang perlu disetujui owner:** bot hanya mengizinkan satu merge per mesh_user_id, sementara callback dapat terlambat dan tetap menyatakan credited_to=mesh. Tidak ada endpoint kontrak untuk memindahkan sisa baru sesudah merge. Desain tidak dapat menjanjikan mengosongkan seluruh saldo secara aman pada semua urutan callback tanpa perubahan kontrak bot.

Usulan konservatif: jika ada invoice pending yang diketahui atau request create belum selesai, tunda awal merge dan tampilkan alasan. Callback mesh yang tiba selama/sesudah snapshot tetap dikredit sekali dan tidak terhapus oleh merge; hanya snapshot yang dikurangkan. Jika tersisa saldo sesudah merge sukses, tampilkan saldo itu terpisah dan status “Perlu rekonsiliasi operator”; jangan mencoba merge kedua, kredit bot dengan reason palsu, atau menghapus saldo. Kontrak bot tetap utuh. Kasus ini dicatat sebagai batas v1 dan diuji.

Jika user sudah pernah merge lalu unlink dan topup kembali masuk ke mesh, aturan sisa yang sama berlaku; jangan mengklaim merge ulang tersedia. UI menjelaskan batas ini sebelum topup pada akun yang pernah merge tetapi sekarang tidak terhubung aktif.

## UI

Tambahkan dua View dan item sidebar `Marketplace Skill` dan `Topup ASTAC`, menggunakan Plus Jakarta Sans/token yang sudah ada dan ikon Lucide tanpa emoji. Komponen halaman baru tidak menyentuh AgentDetail.

Marketplace: grid judul/penjual/harga/terjual, modal preview deskripsi + sepuluh baris, konfirmasi beli dengan harga dan saldo bot yang diberi waktu pembaruan, hasil pending/completed/refunded/failed, form upload empat field, serta tab Skill Saya (listing dan pembelian, unlist, pilih agent, pasang). Kontrol disable saat request berlangsung disertai error Bahasa Indonesia; backend tetap menjaga idempotensi.

Topup: kartu saldo mesh dan saldo bot terpisah, nominal bebas dan pilihan 2.000/5.000/10.000/25.000, QR/nominal/invoice, countdown expiry berdasarkan expires_at, polling lima detik tanpa request tumpang tindih sampai settled/expired/failed, cleanup saat unmount, riwayat dan tombol merge cadangan. Countdown nol memicu refresh final; bukan bukti pembayaran gagal. Teks tetap: “Saldo masuk setelah pembayaran terkonfirmasi (SETTLED)”. Pending merge dan sisa rekonsiliasi ditampilkan jelas.

## Secret dan logging

Klien perdagangan baru memakai helper pembaca secret/default URL dari `astac-bot.ts`, tanpa menyentuh metode debit token. Semua POST JSON, header x-asta-secret, timeout, validasi respons ketat. Jangan log header, body bot, QR penuh, atau nilai secret; simpan error code yang diizinkan dan request correlation ID. Stub lokal memakai secret sementara yang ditulis langsung ke file/env tanpa dicetak atau di-commit. Tidak membaca file secret VPS dari PC.

## Rencana pembuktian

Setelah desain disetujui, tulis rencana implementasi TDD dengan commit per tahap: schema/client/stub; marketplace/backend/install; wallet/topup/merge; UI; integrasi dan laporan. Instal dependencies hanya di clone terpisah, kemudian catat baseline suite agar kegagalan bawaan dibedakan dari regresi. Tidak menjanjikan angka test sebelum dijalankan.

Stub HTTP bot lokal meniru replay, insufficient, not_linked/not_active, credit reject, merge already_merged, create 502, pending/settled/expired/failed, callback terlambat, dan timeout sesudah efek bot terjadi. Penghitungan test membedakan jumlah HTTP attempts dan jumlah efek saldo; replay dapat membuat beberapa HTTP call tetapi efek finansial hanya sekali.

Test wajib dari brief: harga <100, dokumen >256KB; buy sukses dan sales_count sekali; insufficient tanpa sale; sale reject dengan refund; beli ulang ditolak; install ke agent; create topup replay; callback mesh dua kali satu kredit; callback bot tanpa kredit mesh; merge frozen lalu nol; already_merged tanpa kredit ulang; expired tanpa kredit. Tambahan: request konkuren, restart antar tahap, timeout sesudah sale, refund retry, owner isolation/token agent ditolak, invoice konflik, callback mendahului create, settlement setelah merge, batas integer, truncation, takedown, dan status tidak mundur.

Jalankan suite core/server SQLite/web seluruhnya, build root, dan diff check. Laporkan tests pass/fail/skipped serta file suites persis dari hasil aktual. Flake paket-d F01 boleh rerun terpisah dan harus tetap disebut, bukan menyembunyikan hasil pertama. Verifikasi PostgreSQL 16 bila runtime lokal tersedia; bila tidak tersedia, laporkan migrasi PG belum dieksekusi, bukan menganggap SQLite sebagai bukti PG.

E2E lokal: server built `apps/server/dist/main.js` port 8787, DB/secret sementara, dua user stub-linked aktif; A upload skill 100, B membeli dan memasang ke agent B. Gunakan stub provider OpenAI-compatible yang memeriksa system prompt berisi marker skill dan mengeluarkan respons hanya jika marker hadir. Ini membuktikan jalur UI/API/prompt/respons, bukan kepatuhan model live. Jika provider nyata tersedia dengan otorisasi yang sesuai, hasilnya dilaporkan terpisah. User C tanpa Telegram menerima callback stub settled dan saldo wallet bertambah sekali. Ambil screenshot Marketplace dan Topup tanpa secret.

Sebelum setiap commit, periksa path terlindungi dan restore hanya perubahan tooling lockfile/tsbuildinfo pada clone ini. Tidak ada git add -A. Laporan akhir memuat ringkasan tahap, angka aktual, daftar file berubah, branch, commit terakhir, hasil push, screenshot, dan hal belum terbukti (khususnya pembayaran SETTLED uang nyata sisi bot, deployment, dan integrasi v0.19.0).

## Persetujuan yang diminta

Setujui desain modul+jurnal ini, khususnya (1) timeout sale tetap pending sampai replay memberi hasil pasti, (2) merge menunggu invoice pending yang diketahui dan tidak menghapus saldo baru di luar snapshot, dengan sisa setelah merge ditandai untuk rekonsiliasi, serta (3) removed memblokir install baru tetapi tidak mencabut skill yang sudah terpasang. Setelah persetujuan, lanjutkan rencana TDD dan implementasi sampai branch siap ditinjau sesuai brief.
