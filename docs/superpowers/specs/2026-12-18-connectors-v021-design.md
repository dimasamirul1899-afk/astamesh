# AstaMesh v0.21.0 Connector — Desain

## Intent

Menambahkan registry connector milik pengguna pada workspace aktif agar pengguna dapat menghubungkan WhatsApp, Telegram Bot, YouTube API key, GitHub PAT, dan Facebook Page token, melihat statusnya, serta menjalankan uji koneksi yang aman. v1 berfokus pada koneksi dan bukti uji; tidak membangun otomasi pesan masuk, agent tool, webhook/polling, posting, atau OAuth penuh.

## Tujuan

- Menyimpan metadata connector di database dan kredensial hanya di Vault.
- Menyediakan registry extensible dalam `apps/server/src/connectors/registry.ts`.
- Menjamin connector hanya terlihat dan dapat dipakai oleh user pembuatnya pada workspace aktif; resource lintas pemilik menghasilkan 404.
- Menyediakan API dan UI berbahasa Indonesia, dengan kunci i18n `id` dan `en` mengikuti pola aplikasi.
- Menguji seluruh kind memakai stub lokal, tanpa panggilan API nyata.
- Menyediakan migrasi PostgreSQL `0008_connectors.sql` dan paritas SQLite.

## Non-goals dan anti-goals

- Tidak menyimpan token/API key plaintext di tabel, respons, atau log.
- Tidak mengubah `muse-otp-login.ts`, file commerce/marketplace/wallet/topup, `astac-free.ts`, atau `tools.ts`.
- Tidak deploy, bump versi, mengubah manifest, atau menjalankan suite PostgreSQL sebagai syarat branch.
- Tidak membangun incoming messages/auto-reply/outreach, Telegram webhook/polling, YouTube OAuth, Facebook posting, atau agent tools.
- WhatsApp hanya pairing/status dan send-test ke nomor pemilik terhubung; tidak ada routing pesan ke agent.

## Pendekatan yang dipilih

Alternatif route-centric akan menaruh seluruh kind di `routes.ts` dan sulit dipelihara. Framework plugin/event penuh berlebihan untuk v1. Pendekatan modular yang dipilih memisahkan registry, persistence/service, adapter eksternal, route, API client, dan view UI. Route hanya memvalidasi request, menerapkan guard, dan memanggil service.

## Batasan teknis

- Clone kerja: `C:\Users\teknos\Documents\ASTA\astamesh-codex`; branch `connectors-v021` dari `origin/main` terbaru.
- Semua outgoing call memiliki timeout keras 10 detik dan memetakan kegagalan menjadi pesan Bahasa Indonesia.
- Vault yang ada menjadi satu-satunya penyimpanan nilai rahasia. Tabel connector hanya menyimpan referensi secret deterministik yang scoped ke connector/user, misalnya `connector:<id>:credentials`; API hanya mengembalikan `hasCredentials`/hasil aman.
- Baileys session disimpan terenkripsi di folder server di luar repo, diinjeksi melalui dependency/config; implementasi test memakai adapter stub.
- Nomor migrasi branch adalah `0008_connectors.sql`; nomor berikutnya saat merge ditangani Muse.
- DB abstraction SQLite di `db.ts` dan migrasi PostgreSQL harus memiliki kolom/constraint yang setara.

## Model data

Tabel `connectors` memiliki `id`, `workspace_id`, `user_id`, `kind`, `label`, `status`, `config` (referensi secret/non-secret metadata saja), `last_error`, `last_checked_at`, `created_at`, dan `updated_at`. `kind` dibatasi pada `whatsapp`, `telegram_bot`, `youtube`, `github`, `facebook_page`; `status` pada `disconnected`, `connecting`, `connected`, `error`. Indeks ownership/workspace dan foreign key mengikuti pola tabel tenant yang ada.

`config` tidak boleh berisi credential value. Contohnya Telegram menyimpan `chatId` non-rahasia dan nama secret; Facebook menyimpan `pageId` dan nama secret; connector lain menyimpan secret reference. Respons daftar/detail menghilangkan semua secret value.

## Registry dan adapter

`registry.ts` mendefinisikan nama, deskripsi, kebutuhan credential, capabilities, serta adapter kind. Adapter menerima dependency HTTP/fetch dengan timeout dan mengembalikan hasil aman `{ connected, summary }` atau error terlokalisasi.

- WhatsApp: lifecycle `start` → QR data-URL PNG → pairing → `connected`; `logout`; `sendTest` hanya nomor pemilik terhubung.
- Telegram: `getMe` saat test; `send-test` memakai token Vault dan `chat_id` yang diberikan user; UI menyatakan pesan masuk belum didukung.
- YouTube: `videos.list?chart=mostPopular&maxResults=1`; UI menyatakan API key, bukan OAuth.
- GitHub: `GET /user`, lalu paling banyak lima repo publik sebagai bukti.
- Facebook Page: `GET /{page-id}?fields=name`; hasil aman hanya nama Page.

## API

Semua endpoint berikut menggunakan guard sesi dan workspace aktif:

- `GET /api/connectors` — connector milik `req.auth.userId` pada workspace aktif, metadata aman.
- `GET /api/connectors/kinds` — definisi registry untuk UI.
- `POST /api/connectors` `{ kind, label, credentials }` — validasi, simpan credential ke Vault, buat metadata, dan jalankan validasi awal sesuai kind non-WhatsApp.
- `DELETE /api/connectors/:id` — ownership check 404; hapus secret dan sesi WhatsApp bila ada.
- `POST /api/connectors/:id/test` — ownership check 404; adapter nyata dengan timeout 10 detik.
- `POST /api/connectors/:id/whatsapp/start` — mulai sesi, mengembalikan QR data URL aman.
- `POST /api/connectors/:id/whatsapp/logout` — logout dan status disconnected.
- `POST /api/connectors/:id/whatsapp/send-test` `{ to, text }` — server memastikan `to` adalah nomor pemilik terhubung.
- `POST /api/connectors/:id/send-test` `{ chatId, text }` — hanya Telegram; tidak tersedia untuk kind lain.

Credential values tidak pernah dikirim kembali. Error eksternal disanitasi; token tidak masuk logger atau error response.

## UI dan i18n

Tambahkan item sidebar `Connector` di bawah `Project/Galeri`, view baru lazy-loaded, kartu registry per kind, status connector, waktu cek, dan aksi Uji/Putuskan/Hapus. Form secret memakai input password dan tidak mengisi ulang nilai. WhatsApp menampilkan QR, countdown, dan polling status. Setiap kartu menampilkan batas v1 secara jujur. Semua copy memakai kunci `id` dan `en`, ikon Lucide-style SVG, serta token desain yang sudah ada.

## Test strategy

- Unit/service: registry, validation, ownership 404, secret reference, sanitasi error/log/response, status transitions, timeout.
- Adapter HTTP: stub lokal untuk sukses/gagal Telegram, YouTube, GitHub, Facebook.
- WhatsApp: stub Baileys untuk QR → pairing → connected → send-test tercatat → logout/disconnected.
- API: dua user/workspace memastikan resource asing tidak bocor.
- Web: render kartu connected, aksi status, form per kind, QR WhatsApp; E2E lokal memakai stub.
- Verifikasi akhir: suite core, server SQLite, web; suite PostgreSQL dilaporkan belum dijalankan untuk Muse.

## File boundaries (rencana tingkat desain)

- Create: `apps/server/src/connectors/registry.ts`, service/store/adapters dan test terkait.
- Modify: `apps/server/src/routes.ts`, `apps/server/src/app.ts`/composition root bila perlu, `apps/server/src/db.ts`, migrasi PG `0008_connectors.sql`, package dependency hanya jika sudah kompatibel.
- Create/modify web: API client, store view type, `ConnectorView`, sidebar/App, i18n resources, dan test web.
- Do not modify: file-file yang dikecualikan dalam brief.

## Yang belum ditentukan oleh builder

Keputusan implementasi yang dikunci untuk branch ini:

- Vault diperluas dengan operasi scope user/workspace yang kompatibel dengan API lama; secret connector tidak dipetakan ke agent.
- Ownership bersifat creator-only: user lain, walaupun anggota workspace yang sama, mendapat 404.
- `chatId` Telegram diminta hanya pada `send-test`, bukan saat create.
- i18n minimal ditambahkan untuk fitur Connector saja (kunci `id` dan `en`); UI lama tidak dimigrasikan.
- Duplicate connector diperbolehkan; `label` wajib trim dan panjang 1–80 karakter.
- Timeout 10 detik mencakup seluruh operasi adapter eksternal; Vault/persistence tetap lokal.
- Baileys belum ditemukan di manifest/lockfile. Karena brief melarang perubahan manifest, WhatsApp memakai boundary adapter dan stub lifecycle pada branch ini; blocker untuk implementasi Baileys nyata dilaporkan ke Muse, tanpa mengklaim koneksi WhatsApp nyata terbukti.

Builder boleh memilih nama file helper dan bentuk interface internal selama keputusan di atas, batas API, ownership, secret handling, timeout, dan non-goals tetap dipenuhi.
