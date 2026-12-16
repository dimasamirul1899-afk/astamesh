# Peta berkas dan titik perubahan

[Ringkasan](README.md) · [Implementasi](rencana-implementasi.md) · [Bug](spesifikasi-bug.md) · [Fitur](spesifikasi-fitur.md)

Cakupan Git `17e7275` sebelum dokumen ini ditambahkan adalah **305 berkas**. Indeks memuat **205 berkas teks** dan **100 berkas biner**. Jumlah baris dihitung setelah membuang baris kosong di ujung. Lockfile, hasil generator, dokumen dan tes masuk inventaris. Angka itu tidak mengukur ukuran kode aplikasi yang ditulis tim.

Pembacaan otomatis menggunakan pohon sintaks TypeScript untuk deklarasi, impor, pemanggilan fungsi dan skenario tes pada TS, TSX, MJS dan CJS. Indeks bahasa lain menggunakan deklarasi dan pemeriksaan teks. Ulasan alur menggunakan hubungan pemanggil, kontrak, penyimpanan dan bukti uji. Kolom simbol memilih titik masuk yang relevan. Klik nama simbol untuk menuju baris pada acuan. Nomor baris dapat bergeser setelah perubahan.

## Jalur cepat per pekerjaan

| Pekerjaan | Urutan penelusuran |
| --- | --- |
| B01–B02 | [Dialog](../../apps/web/src/components/AgentsView.tsx#L662) → [route](../../apps/server/src/routes.ts#L765) → [cascade](../../apps/server/src/store.ts#L199) → [Hub](../../apps/server/src/hub.ts#L177) → [penerima](../../apps/server/src/ws.ts#L189) |
| B03–B04 dan F02 | [Sumber](../../apps/web/src/components/ChatView.tsx#L71) → [body](../../packages/core/src/schemas.ts#L145) → [handoff](../../apps/server/src/hub.ts#L655) → [approval](../../apps/server/src/approvals.ts#L98) → [eksekusi](../../apps/server/src/hub.ts#L710) |
| B05–B08 | [Composer](../../apps/web/src/components/Composer.tsx#L41) → [store](../../apps/web/src/lib/store.tsx#L416) → [HTTP](../../apps/web/src/lib/api.ts#L833) → [pesan tersimpan](../../apps/server/src/store.ts#L388) → [stream](../../apps/server/src/hub.ts#L494) → [event UI](../../apps/web/src/lib/store.tsx#L169) |
| B09 dan F01 | [Detail](../../apps/web/src/components/TaskBoard.tsx#L62) → [pemetaan](../../apps/web/src/lib/api.ts#L471) → [REST](../../apps/server/src/routes.ts#L1422) → [aturan](../../apps/server/src/tasks.ts#L89) → [jalur tool](../../apps/server/src/tools.ts#L244) |
| B10 | [Filter](../../apps/web/src/components/MemoryBrowser.tsx#L25) → [klien](../../apps/web/src/lib/api.ts#L890) → [pencarian](../../apps/server/src/memory.ts#L85) → [skor](../../packages/core/src/memory-score.ts#L22) |
| B11 dan F03 | [Adapter](../../apps/server/src/brains/muse-session.ts#L136) → [akun](../../apps/server/src/muse-accounts.ts#L1773) dan [agen](../../apps/server/src/hub.ts#L549) → [agregasi](../../apps/server/src/agent-usage.ts#L107) → [tampilan](../../apps/web/src/lib/api.ts#L928) |

## Peta internal modul besar

| Berkas | Rentang dan tanggung jawab |
| --- | --- |
| [routes.ts](../../apps/server/src/routes.ts#L180) | 180–255 autentikasi dan pendaftaran modul lain, 256–549 akun dan workspace, 550–849 kartu, pengelolaan agen dan penyimpanan rahasia, 850–1186 Muse dan proxy, 1187–1219 Gemini CLI, 1220–1313 perangkat, 1314–1421 ruang dan pesan, 1422–1501 tugas dan handoff, 1502–1576 memori dan knowledge, 1577–1609 keputusan serta penggunaan. |
| [muse-accounts.ts](../../apps/server/src/muse-accounts.ts#L90) | 90–276 kesalahan dan normalisasi cookie, 277–412 antrean, stabilitas dan selector, 413–482 opsi manajer serta tipe sesi, 483–585 pencarian browser, 586–840 akun dan vault, 841–1111 jalur jaringan, 1112–1347 siklus browser, 1348–1670 login dan impor, 1671–1832 verifikasi dan statistik, 1833–2032 interaksi halaman serta penutupan. |
| [db.ts](../../apps/server/src/db.ts#L84) | 40–83 koneksi dan transaksi, 84–478 skema, 479–717 migrasi dan bootstrap, 718–922 mapper. Pastikan query dan mapper ikut berubah saat menambah field. |
| [api.ts](../../apps/web/src/lib/api.ts#L281) | 19–247 koneksi, autentikasi dan unduhan, 248–367 antarmuka, 368–585 pemetaan, 586–715 HTTP dan WS, 716–846 identitas dan pesan, 847–937 tugas, memori dan pemakaian, 938–1034 agen dan Stop, 1035–1290 akun model, 1291–1341 perangkat dan factory. |
| [BrainAccounts.tsx](../../apps/web/src/components/BrainAccounts.tsx#L22) | 22–369 login wizard, 370–685 daftar akun Muse, 686–792 status, impor, pemakaian dan VPN, 793–1112 profil serta mode jaringan, 1113–1268 Gemini CLI. |
| [store.tsx](../../apps/web/src/lib/store.tsx#L98) | 98–168 state dan ringkasan, 169–299 event, 301–389 pemuatan dan identitas, 391–459 ruang dan antrean, 460–534 penyegaran objek serta context provider. |

## Indeks berkas teks

### Akar repositori

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`.gitignore`](../../.gitignore) | 23 | — | Mengecualikan data lokal, hasil kompilasi, paket native dan rilis. Cache TypeScript web masih dilacak. |
| [`LICENSE`](../../LICENSE) | 21 | — | Ketentuan MIT untuk distribusi kode aplikasi. |
| [`NOTICE.md`](../../NOTICE.md) | 19 | — | Atribusi pustaka dan rujukan rancangan. Periksa saat menambah dependensi distribusi. |
| [`README.md`](../../README.md) | 50 | — | Gambaran publik, platform, tautan dan skrip. Pada commit acuan, daftar ringkas belum memuat Electron dan device agent. |
| [`package-lock.json`](../../package-lock.json) | 14001 | — | Versi terkunci untuk npm ci dan tautan workspace. Membantu membedakan instalasi lokal yang tertinggal dari kesalahan kode. |
| [`package.json`](../../package.json) | 20 | — | Build dan tes berantai core → server → web. Kegagalan server menghentikan tes web. |
| [`tsconfig.base.json`](../../tsconfig.base.json) | 13 | — | TypeScript strict, ES2022 dan NodeNext, deklarasi serta source map untuk paket Node. |

### packages/core

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`package.json`](../../packages/core/package.json) | 27 | — | Ekspor ESM dan tipe menuju dist. Build core dahulu sebelum server. |
| [`tsconfig.json`](../../packages/core/tsconfig.json) | 1 | — | Batas src ke dist dengan tipe Node. |
| [`src/index.ts`](../../packages/core/src/index.ts) | 7 | — | Menyatukan ekspor tipe, event, brain, routing, skor, validasi dan ID. |
| [`src/types.ts`](../../packages/core/src/types.ts) | 530 | [`Room`](../../packages/core/src/types.ts#L79), [`Task`](../../packages/core/src/types.ts#L169), [`Approval`](../../packages/core/src/types.ts#L266) | Kontrak data persisten dan identitas. Ubah pemetaan DB dan web bersamaan untuk B01, F01 dan F02. |
| [`src/events.ts`](../../packages/core/src/events.ts) | 72 | [`TokenUsage`](../../packages/core/src/events.ts#L14), [`StreamEvent`](../../packages/core/src/events.ts#L27) | Kontrak WS dan event internal brain. Pisahkan tipe, penerima dan event terminal B02, B06, F02. |
| [`src/brain.ts`](../../packages/core/src/brain.ts) | 49 | [`BrainContext`](../../packages/core/src/brain.ts#L19), [`Brain`](../../packages/core/src/brain.ts#L42) | Adapter menerima pemicu, riwayat, memori, tool dan sinyal pembatalan. Kontrak yang sama dipakai untuk adapter mock. |
| [`src/ids.ts`](../../packages/core/src/ids.ts) | 23 | [`uuidv7`](../../packages/core/src/ids.ts#L4), [`nowIso`](../../packages/core/src/ids.ts#L21) | Pembuatan ID dan waktu ISO. Urutan percakapan tetap bergantung pada seq. |
| [`src/memory-score.ts`](../../packages/core/src/memory-score.ts) | 42 | [`recencyScore`](../../packages/core/src/memory-score.ts#L15), [`scoreMemoryItem`](../../packages/core/src/memory-score.ts#L22), [`bm25ToRelevance`](../../packages/core/src/memory-score.ts#L31) | Menggabungkan kebaruan, relevansi dan kepentingan setelah pemilihan kandidat. B10 berlaku sebelum pemeringkatan. |
| [`src/router.ts`](../../packages/core/src/router.ts) | 147 | [`parseMentions`](../../packages/core/src/router.ts#L42), [`selectSpeakers`](../../packages/core/src/router.ts#L53) | Seleksi berdasarkan mention, balasan, handoff, watch, thread dan auto-reply. Bedakan kandidat dari balasan nyata. |
| [`src/schemas.ts`](../../packages/core/src/schemas.ts) | 365 | [`postMessageSchema`](../../packages/core/src/schemas.ts#L37), [`createTaskSchema`](../../packages/core/src/schemas.ts#L127), [`createHandoffSchema`](../../packages/core/src/schemas.ts#L145) | Validasi Zod masukan chat, room, tugas, akun, proxy dan perangkat. Perluasan ID klien dan sumber di B08 serta F02. |
| [`test/memory-score.test.ts`](../../packages/core/test/memory-score.test.ts) | 46 | [Skenario](../../packages/core/test/memory-score.test.ts#L6) | Peluruhan waktu, normalisasi peringkat dan kata kunci. Pertahankan saat memperbaiki pencarian. |
| [`test/router.test.ts`](../../packages/core/test/router.test.ts) | 118 | [Skenario](../../packages/core/test/router.test.ts#L33) | Mention tunggal atau jamak, urutan kandidat, batas dan mode routing. Perlu pelengkap uji integrasi Hub. |
| [`test/schemas.test.ts`](../../packages/core/test/schemas.test.ts) | 47 | [Skenario](../../packages/core/test/schemas.test.ts#L4) | Validasi bagian pesan, isi pesan, jaringan Muse dan agen. Tambahkan kasus kontrak baru dan payload lama. |

### apps/server

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`package.json`](../../apps/server/package.json) | 35 | — | Dependensi runtime engine dan skrip dev, seed, start, tes dan pemeriksaan tipe. |
| [`tsconfig.json`](../../apps/server/tsconfig.json) | 1 | — | Hanya src masuk build server. Tes diperiksa melalui Vitest. |
| [`vitest.config.ts`](../../apps/server/vitest.config.ts) | 21 | — | Alias core langsung ke sumber dan pengecualian node:sqlite. Batas waktu tes dan hook 30 detik. |

### apps/server/src

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`main.ts`](../../apps/server/src/main.ts) | 28 | [`built`](../../apps/server/src/main.ts#L18), [`shutdown`](../../apps/server/src/main.ts#L23) | Entri proses, direktori data, port 8787 dan penutupan dengan sinyal. Bedakan lingkungan dev dan sidecar. |
| [`app.ts`](../../apps/server/src/app.ts) | 197 | [`registerStatic`](../../apps/server/src/app.ts#L28), [`buildApp`](../../apps/server/src/app.ts#L92) | Menyusun Fastify, parser, berkas web, vault, manajer akun, Hub, perangkat, route dan urutan penutupan. |
| [`routes.ts`](../../apps/server/src/routes.ts) | 1609 | [`registerRoutes`](../../apps/server/src/routes.ts#L180), [`authPayload`](../../apps/server/src/routes.ts#L235), [`scopeInWs`](../../apps/server/src/routes.ts#L1502) | Pintu HTTP untuk autentikasi, workspace, agen, akun, perangkat, ruang, chat, tugas dan approval. Lihat peta rute di bawah. |
| [`db.ts`](../../apps/server/src/db.ts) | 922 | [`openDb`](../../apps/server/src/db.ts#L40), [`tx`](../../apps/server/src/db.ts#L72), [`migrate`](../../apps/server/src/db.ts#L687) | Skema, migrasi lama, indeks dan mapper SQLite. Lokasi perubahan aditif B01, B08, F01 dan F02. |
| [`seed.ts`](../../apps/server/src/seed.ts) | 26 | [`human`](../../apps/server/src/seed.ts#L18), [`workspaceId`](../../apps/server/src/seed.ts#L19) | Menyiapkan workspace awal dan Ruang Kerja, tanpa agen contoh. Gunakan fixture memori untuk reproduksi. |
| [`users.ts`](../../apps/server/src/users.ts) | 370 | [`ensureHumanAgent`](../../apps/server/src/users.ts#L217), [`sessionInfo`](../../apps/server/src/users.ts#L315), [`seedWorkspace`](../../apps/server/src/users.ts#L340) | Keanggotaan, agen manusia per workspace, sesi dan pesan sambutan. Sumber aktor F01. |
| [`auth.ts`](../../apps/server/src/auth.ts) | 168 | [`authenticate`](../../apps/server/src/auth.ts#L53), [`revokeToken`](../../apps/server/src/auth.ts#L109), [`requestLimited`](../../apps/server/src/auth.ts#L156) | Membaca autentikasi sesi atau agen, membedakan pemilik dan membatasi permintaan dalam proses. |
| [`passwords.ts`](../../apps/server/src/passwords.ts) | 31 | [`hashPassword`](../../apps/server/src/passwords.ts#L10), [`verifyPassword`](../../apps/server/src/passwords.ts#L16) | Pembentukan dan pemeriksaan hash kata sandi. Pisahkan dari kunci vault. |
| [`email-tokens.ts`](../../apps/server/src/email-tokens.ts) | 72 | [`createEmailToken`](../../apps/server/src/email-tokens.ts#L23), [`consumeEmailToken`](../../apps/server/src/email-tokens.ts#L47) | Token verifikasi dan reset sekali pakai, masa berlaku, penggantian token lama dan hitungan permintaan. |
| [`mailer.ts`](../../apps/server/src/mailer.ts) | 160 | [`createMailer`](../../apps/server/src/mailer.ts#L44), [`deliverViaRelay`](../../apps/server/src/mailer.ts#L72), [`deliver`](../../apps/server/src/mailer.ts#L88) | Template verifikasi dan reset, transport relay atau SMTP serta penanganan pengiriman lokal. |
| [`google-auth.ts`](../../apps/server/src/google-auth.ts) | 133 | [`startAuthorization`](../../apps/server/src/google-auth.ts#L59), [`consumeState`](../../apps/server/src/google-auth.ts#L79), [`exchangeCode`](../../apps/server/src/google-auth.ts#L88) | Alur OAuth Google dengan state sementara di memori proses. Pergantian proses berpengaruh pada login aktif. |
| [`turnstile.ts`](../../apps/server/src/turnstile.ts) | 52 | [`createTurnstile`](../../apps/server/src/turnstile.ts#L22), [`verify`](../../apps/server/src/turnstile.ts#L32) | Konfigurasi opsional dan pemeriksaan tantangan dengan batas waktu. |
| [`vault.ts`](../../apps/server/src/vault.ts) | 102 | [`open`](../../apps/server/src/vault.ts#L17), [`encrypt`](../../apps/server/src/vault.ts#L49), [`getSecret`](../../apps/server/src/vault.ts#L76) | Derivasi kunci dengan scrypt, verifikasi dan penyimpanan rahasia terenkripsi AES-GCM. |
| [`brain-policy.ts`](../../apps/server/src/brain-policy.ts) | 130 | [`brainConfigPolicyError`](../../apps/server/src/brain-policy.ts#L51), [`resolveBrainApiKey`](../../apps/server/src/brain-policy.ts#L91), [`geminiCliRuntimeConfig`](../../apps/server/src/brain-policy.ts#L117) | Kebijakan kemampuan host, pemilihan rahasia dan opsi Gemini CLI yang boleh diteruskan. |
| [`store.ts`](../../apps/server/src/store.ts) | 486 | [`deleteAgentCascade`](../../apps/server/src/store.ts#L199), [`insertMessage`](../../apps/server/src/store.ts#L388), [`listMessages`](../../apps/server/src/store.ts#L423) | Persistensi agen, ruang, anggota, pesan dan routing. Pusat B01, B05 dan B08. |
| [`hub.ts`](../../apps/server/src/hub.ts) | 766 | [`processMessage`](../../apps/server/src/hub.ts#L255), [`runAgent`](../../apps/server/src/hub.ts#L408), [`executeApproval`](../../apps/server/src/hub.ts#L710) | Antrean per ruang, rem percakapan, adapter, streaming, kuota dan tindak lanjut persetujuan. B03, B04, B06 dan B11. |
| [`ws.ts`](../../apps/server/src/ws.ts) | 244 | [`refreshAuth`](../../apps/server/src/ws.ts#L104), [`eventWorkspace`](../../apps/server/src/ws.ts#L189), [`broadcast`](../../apps/server/src/ws.ts#L204) | Upgrade WS biasa, perangkat dan login Muse. Pemeriksaan ulang sesi dan penyaringan penerima B02 serta F02. |
| [`tools.ts`](../../apps/server/src/tools.ts) | 304 | [`execute`](../../apps/server/src/tools.ts#L139), [`memoryWrite`](../../apps/server/src/tools.ts#L202), [`taskCreate`](../../apps/server/src/tools.ts#L244) | Penyaringan tool berdasar izin, pencarian memori, pembuatan tugas dan handoff. Bandingkan penerbitan event dengan REST. |
| [`approvals.ts`](../../apps/server/src/approvals.ts) | 128 | [`requestApproval`](../../apps/server/src/approvals.ts#L42), [`decideApproval`](../../apps/server/src/approvals.ts#L98), [`markExecuted`](../../apps/server/src/approvals.ts#L112) | Hash aksi dan deduplikasi permintaan, keputusan serta penanda eksekusi. B03 dan B04. |
| [`tasks.ts`](../../apps/server/src/tasks.ts) | 256 | [`startTask`](../../apps/server/src/tasks.ts#L89), [`verifyTask`](../../apps/server/src/tasks.ts#L145), [`completeHandoff`](../../apps/server/src/tasks.ts#L240) | Transisi status, bukti dan penyelesaian handoff tunggal. B09, F01 dan F02. |
| [`memory.ts`](../../apps/server/src/memory.ts) | 281 | [`searchMemory`](../../apps/server/src/memory.ts#L85), [`memoryScopesFor`](../../apps/server/src/memory.ts#L172), [`buildBrainMemory`](../../apps/server/src/memory.ts#L207) | Pencarian FTS, penggantian memori, lingkup konteks privat dan knowledge. Lindungi isolasi saat mengerjakan B01 dan B10. |
| [`budget.ts`](../../apps/server/src/budget.ts) | 113 | [`reserve`](../../apps/server/src/budget.ts#L17), [`settle`](../../apps/server/src/budget.ts#L33), [`quotaExhausted`](../../apps/server/src/budget.ts#L86) | Reservasi, pelepasan, hitungan terselesaikan dan snapshot kuota. Tidak setara dengan histori tagihan. |
| [`agent-usage.ts`](../../apps/server/src/agent-usage.ts) | 172 | [`jakartaToday`](../../apps/server/src/agent-usage.ts#L17), [`recordAgentUsage`](../../apps/server/src/agent-usage.ts#L66), [`agentUsageToday`](../../apps/server/src/agent-usage.ts#L107) | Memisahkan token terukur dari estimasi dan membaca data harian. Titik koreksi B11 dan F03. |
| [`devices.ts`](../../apps/server/src/devices.ts) | 593 | [`claimPairing`](../../apps/server/src/devices.ts#L165), [`onDeviceConnect`](../../apps/server/src/devices.ts#L353), [`dispatch`](../../apps/server/src/devices.ts#L549) | Pemasangan perangkat, koneksi aktif, perintah, status dan tenggat. Output dibatasi 200 KiB. |
| [`downloads.ts`](../../apps/server/src/downloads.ts) | 143 | [`readDownloads`](../../apps/server/src/downloads.ts#L49), [`parseRange`](../../apps/server/src/downloads.ts#L85), [`registerDownloadRoutes`](../../apps/server/src/downloads.ts#L103) | Manifest aplikasi, validasi berkas dan dukungan permintaan rentang unduhan. |
| [`screen-share.ts`](../../apps/server/src/screen-share.ts) | 176 | [`create`](../../apps/server/src/screen-share.ts#L61), [`shareIceServers`](../../apps/server/src/screen-share.ts#L121), [`registerScreenShareRoutes`](../../apps/server/src/screen-share.ts#L137) | Signaling per sesi dan identitas dengan flag, izin host, batas pesan dan kredensial relay sementara. |
| [`gemini-accounts.ts`](../../apps/server/src/gemini-accounts.ts) | 175 | [`createAccount`](../../apps/server/src/gemini-accounts.ts#L64), [`homeDirForAccount`](../../apps/server/src/gemini-accounts.ts#L115), [`adoptLegacySession`](../../apps/server/src/gemini-accounts.ts#L141) | Pemetaan pengguna ke direktori sesi, status dan adopsi sesi lama. |
| [`gemini-cli.ts`](../../apps/server/src/gemini-cli.ts) | 565 | [`GeminiStreamParser`](../../apps/server/src/gemini-cli.ts#L158), [`stopProcess`](../../apps/server/src/gemini-cli.ts#L381), [`doRun`](../../apps/server/src/gemini-cli.ts#L453) | Parser stream, perintah CLI, antrean per HOME, batas waktu, pembatalan dan penutupan proses Windows. |
| [`muse-accounts.ts`](../../apps/server/src/muse-accounts.ts) | 2032 | [`prepareNetwork`](../../apps/server/src/muse-accounts.ts#L1014), [`send`](../../apps/server/src/muse-accounts.ts#L1773), [`closeAll`](../../apps/server/src/muse-accounts.ts#L2020) | Orkestrasi profil, cookie, login, kanal jaringan, antrean, interaksi halaman dan pencatatan akun B11. Lihat peta internal. |
| [`muse-manual-browser.ts`](../../apps/server/src/muse-manual-browser.ts) | 174 | [`isMuseLocalOrigin`](../../apps/server/src/muse-manual-browser.ts#L18), [`open`](../../apps/server/src/muse-manual-browser.ts#L60), [`closeAll`](../../apps/server/src/muse-manual-browser.ts#L167) | Syarat login lokal dan siklus proses browser khusus profil manual. |
| [`muse-profile-archive.ts`](../../apps/server/src/muse-profile-archive.ts) | 162 | [`parseTar`](../../apps/server/src/muse-profile-archive.ts#L39), [`safeRelativePath`](../../apps/server/src/muse-profile-archive.ts#L80), [`extractProfileArchive`](../../apps/server/src/muse-profile-archive.ts#L115) | Pembacaan arsip profil, validasi jalur, batas ekstraksi dan pengabaian berkas kunci browser. |
| [`muse-proxy.ts`](../../apps/server/src/muse-proxy.ts) | 572 | [`ProxyProfiles`](../../apps/server/src/muse-proxy.ts#L174), [`connectThroughProxy`](../../apps/server/src/muse-proxy.ts#L406), [`openBrowserProxy`](../../apps/server/src/muse-proxy.ts#L430) | Konfigurasi profil pribadi dan proxy server. Menyiapkan transport browser serta pemeriksaan rute. |
| [`muse-remote-login.ts`](../../apps/server/src/muse-remote-login.ts) | 402 | [`start`](../../apps/server/src/muse-remote-login.ts#L101), [`attachInner`](../../apps/server/src/muse-remote-login.ts#L131), [`closeAll`](../../apps/server/src/muse-remote-login.ts#L394) | Pembatasan sesi login jarak jauh, penayangan frame, masukan dan pengakhiran sesi browser. |
| [`muse-vpn.ts`](../../apps/server/src/muse-vpn.ts) | 200 | [`parseVpnProfile`](../../apps/server/src/muse-vpn.ts#L19), [`open`](../../apps/server/src/muse-vpn.ts#L91), [`close`](../../apps/server/src/muse-vpn.ts#L127) | Pembacaan konfigurasi WireGuard, penggunaan bersama klien dan penutupan rute per akun. |

### apps/server/src/brains

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`index.ts`](../../apps/server/src/brains/index.ts) | 111 | [`UnavailableBrain`](../../apps/server/src/brains/index.ts#L25), [`createBrain`](../../apps/server/src/brains/index.ts#L38) | Factory tujuh adapter dan respons tidak tersedia untuk A2A eksternal. Kebijakan diperiksa juga saat runtime. |
| [`shared.ts`](../../apps/server/src/brains/shared.ts) | 152 | [`historyToChat`](../../apps/server/src/brains/shared.ts#L36), [`buildToolNameMap`](../../apps/server/src/brains/shared.ts#L69), [`sseJson`](../../apps/server/src/brains/shared.ts#L126) | Penerjemahan riwayat, nama tool penyedia dan parsing stream. F02 perlu kutipan yang bisa dibaca sebagai teks. |
| [`anthropic.ts`](../../apps/server/src/brains/anthropic.ts) | 193 | [`AnthropicBrain`](../../apps/server/src/brains/anthropic.ts#L26), [`run`](../../apps/server/src/brains/anthropic.ts#L38) | Pemrosesan blok stream, pemanggilan tool dan hitungan token per iterasi Anthropic. |
| [`openai-compat.ts`](../../apps/server/src/brains/openai-compat.ts) | 238 | [`chatCompletionsUrl`](../../apps/server/src/brains/openai-compat.ts#L32), [`run`](../../apps/server/src/brains/openai-compat.ts#L81) | Penyesuaian endpoint kompatibel, tool call bertahap, statistik provider dan estimasi cadangan. |
| [`gemini.ts`](../../apps/server/src/brains/gemini.ts) | 147 | [`GeminiBrain`](../../apps/server/src/brains/gemini.ts#L17), [`run`](../../apps/server/src/brains/gemini.ts#L29) | Adapter API Gemini, deklarasi fungsi, respons fungsi dan usageMetadata. |
| [`gemini-cli.ts`](../../apps/server/src/brains/gemini-cli.ts) | 161 | [`buildGeminiCliPrompt`](../../apps/server/src/brains/gemini-cli.ts#L37), [`resolveHomeDir`](../../apps/server/src/brains/gemini-cli.ts#L76), [`run`](../../apps/server/src/brains/gemini-cli.ts#L90) | Mengubah konteks menjadi prompt, memilih akun, meneruskan sinyal dan memetakan hasil CLI ke event brain. |
| [`cli.ts`](../../apps/server/src/brains/cli.ts) | 122 | [`CliBrain`](../../apps/server/src/brains/cli.ts#L23), [`run`](../../apps/server/src/brains/cli.ts#L35) | Eksekusi CLI umum, masukan, output, timeout dan pembatalan. Bedakan dari Gemini CLI khusus. |
| [`muse-session.ts`](../../apps/server/src/brains/muse-session.ts) | 190 | [`buildMusePrompt`](../../apps/server/src/brains/muse-session.ts#L37), [`run`](../../apps/server/src/brains/muse-session.ts#L83) | Validasi cepat akun, prompt Muse, PASS dan estimasi token. Adapter melaporkan tools false. |
| [`mock.ts`](../../apps/server/src/brains/mock.ts) | 102 | [`MockBrain`](../../apps/server/src/brains/mock.ts#L29), [`run`](../../apps/server/src/brains/mock.ts#L41) | Skrip deterministik, chunk, jeda dan pemanggilan tool. Dipakai untuk uji reproduksi tanpa model eksternal. |

### apps/server/test

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`agent-usage.test.ts`](../../apps/server/test/agent-usage.test.ts) | 213 | [Skenario](../../apps/server/test/agent-usage.test.ts#L154) | Token, estimasi dan agregat harian. Tambah dua agen pada akun Muse yang sama untuk B11. |
| [`agents-delete.test.ts`](../../apps/server/test/agents-delete.test.ts) | 369 | [Skenario](../../apps/server/test/agents-delete.test.ts#L279) | Cascade pesan dan task privat, memori FTS serta kelangsungan ruang bersama. Tambah perubahan komposisi anggota B01. |
| [`agents-edit.test.ts`](../../apps/server/test/agents-edit.test.ts) | 296 | [Skenario](../../apps/server/test/agents-edit.test.ts#L192) | Pengubahan konfigurasi, handle, nama ruang terkait dan kepemilikan. |
| [`brain-policy.test.ts`](../../apps/server/test/brain-policy.test.ts) | 390 | [Skenario](../../apps/server/test/brain-policy.test.ts#L157) | Kebijakan create, edit, factory runtime, rahasia dan migrasi cookie internal. |
| [`devices.test.ts`](../../apps/server/test/devices.test.ts) | 261 | [Skenario](../../apps/server/test/devices.test.ts#L100) | Pairing, relay, aturan persetujuan dan status perintah. |
| [`downloads.test.ts`](../../apps/server/test/downloads.test.ts) | 130 | [Skenario](../../apps/server/test/downloads.test.ts#L32) | Penyajian manifest, unduhan dan respons rentang untuk media distribusi. |
| [`email.test.ts`](../../apps/server/test/email.test.ts) | 405 | [Skenario](../../apps/server/test/email.test.ts#L71) | Verifikasi, reset, Turnstile dan relay email dengan lingkungan uji. |
| [`fixtures/gemini-fixture.mjs`](../../apps/server/test/fixtures/gemini-fixture.mjs) | 134 | — | Pengganti proses Gemini untuk data stream, login, kegagalan dan pengujian batas waktu. |
| [`gemini-cli.test.ts`](../../apps/server/test/gemini-cli.test.ts) | 636 | [Skenario](../../apps/server/test/gemini-cli.test.ts#L39) | Parser, proses Windows, HOME terpisah, adopsi akun dan balasan CLI. Catatan timeout pada verifikasi. |
| [`google-auth.test.ts`](../../apps/server/test/google-auth.test.ts) | 151 | [Skenario](../../apps/server/test/google-auth.test.ts#L67) | Login Google dengan konfigurasi uji dan perilaku saat dinonaktifkan. |
| [`integration.test.ts`](../../apps/server/test/integration.test.ts) | 294 | [Skenario](../../apps/server/test/integration.test.ts#L99) | Percakapan WS, roll-up ask, verifikasi tugas, memori, approval dan kuota. Pertahankan kasus delegasi lama. |
| [`memory-isolation.test.ts`](../../apps/server/test/memory-isolation.test.ts) | 190 | [Skenario](../../apps/server/test/memory-isolation.test.ts#L73) | Konteks satu agen dan pemisahan memori ruang. Tes wajib untuk B01 serta B10. |
| [`muse-accounts.test.ts`](../../apps/server/test/muse-accounts.test.ts) | 451 | [Skenario](../../apps/server/test/muse-accounts.test.ts#L77) | Lingkup akun, VPN slot, statistik akun dan migrasi. |
| [`muse-lifecycle.test.ts`](../../apps/server/test/muse-lifecycle.test.ts) | 367 | [Skenario](../../apps/server/test/muse-lifecycle.test.ts#L36) | Pencarian browser dan penutupan proses bersama WebSocket login. |
| [`muse-manual-browser.test.ts`](../../apps/server/test/muse-manual-browser.test.ts) | 148 | [Skenario](../../apps/server/test/muse-manual-browser.test.ts#L15) | Login manual lokal dan pemisahan direktori profil browser. |
| [`muse-proxy.test.ts`](../../apps/server/test/muse-proxy.test.ts) | 728 | [Skenario](../../apps/server/test/muse-proxy.test.ts#L288) | Profil, konfigurasi default dan server, kegagalan jalur serta integrasi browser. |
| [`muse-remote-login.test.ts`](../../apps/server/test/muse-remote-login.test.ts) | 337 | [Skenario](../../apps/server/test/muse-remote-login.test.ts#L219) | Sesi login, frame, input, batas konkurensi dan pembebasan slot. |
| [`muse-session-import.test.ts`](../../apps/server/test/muse-session-import.test.ts) | 365 | [Skenario](../../apps/server/test/muse-session-import.test.ts#L259) | Impor sesi native, sinkronisasi profil dan kondisi penolakan. |
| [`muse-session.test.ts`](../../apps/server/test/muse-session.test.ts) | 519 | [Skenario](../../apps/server/test/muse-session.test.ts#L24) | Parsing cookie, antrean, deteksi hasil stabil dan adapter sesi dengan halaman uji. |
| [`muse-vpn.test.ts`](../../apps/server/test/muse-vpn.test.ts) | 124 | [Skenario](../../apps/server/test/muse-vpn.test.ts#L20) | Kontrak konfigurasi WireGuard per slot dan perilaku input tidak valid. |
| [`openai-compat.test.ts`](../../apps/server/test/openai-compat.test.ts) | 287 | [Skenario](../../apps/server/test/openai-compat.test.ts#L157) | Normalisasi URL, nama tool serta aliran respons tiruan kompatibel DeepSeek dan Qwen. |
| [`pass-brake.test.ts`](../../apps/server/test/pass-brake.test.ts) | 182 | [Skenario](../../apps/server/test/pass-brake.test.ts#L85) | Penghentian PASS dan batas giliran. Jalankan kembali setelah modifikasi Stop. |
| [`proxy-transport.test.ts`](../../apps/server/test/proxy-transport.test.ts) | 389 | [Skenario](../../apps/server/test/proxy-transport.test.ts#L49) | Port, koneksi proxy, relay lokal dan umur koneksi pada beberapa protokol. |
| [`room-members.test.ts`](../../apps/server/test/room-members.test.ts) | 127 | [Skenario](../../apps/server/test/room-members.test.ts#L73) | Undangan ke ruang yang sudah ada. Tambahkan pelepasan penanda pribadi pada B01. |
| [`saas.test.ts`](../../apps/server/test/saas.test.ts) | 645 | [Skenario](../../apps/server/test/saas.test.ts#L119) | Auth pengguna, isolasi workspace, undangan, perpindahan dan migrasi satu pengguna. |
| [`screen-share.test.ts`](../../apps/server/test/screen-share.test.ts) | 89 | [Skenario](../../apps/server/test/screen-share.test.ts#L10) | Persetujuan layar dan kontrak HTTP untuk sesi lihat saja. |
| [`session-boundaries.test.ts`](../../apps/server/test/session-boundaries.test.ts) | 163 | [Skenario](../../apps/server/test/session-boundaries.test.ts#L56) | Otorisasi WS selama koneksi dan batas induk balasan. Lokasi regresi penerima B02. |
| [`unit.test.ts`](../../apps/server/test/unit.test.ts) | 91 | [Skenario](../../apps/server/test/unit.test.ts#L14) | Peringkat memori, supersede, bukti dan verifikasi independen. |

### apps/web

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`README.md`](../../apps/web/README.md) | 40 | — | Petunjuk awal SPA. Selaraskan penjelasan Stop, mock, login dan CORS dengan klien sekarang. |
| [`index.html`](../../apps/web/index.html) | 17 | — | Dokumen bahasa Indonesia, viewport, metadata tema, manifest dan entri modul. |
| [`package.json`](../../apps/web/package.json) | 41 | — | React 19, Vite, Tailwind, Markdown, komponen dan Vitest web versi terpisah. |
| [`tsconfig.json`](../../apps/web/tsconfig.json) | 1 | — | TypeScript untuk bundler, JSX, noEmit dan pemeriksaan variabel tidak terpakai. |
| [`tsconfig.tsbuildinfo`](../../apps/web/tsconfig.tsbuildinfo) | 1 | — | Cache kompilasi yang dilacak. Dapat berubah oleh tsc -b. Pisahkan perubahannya dari pekerjaan produk. |
| [`vite.config.ts`](../../apps/web/vite.config.ts) | 17 | [`engineTarget`](../../apps/web/vite.config.ts#L7), [`proxy`](../../apps/web/vite.config.ts#L8) | Proxy pengembangan API dan WebSocket ke engine. |
| [`vitest.config.ts`](../../apps/web/vitest.config.ts) | 8 | — | Tes TS dan TSX memakai lingkungan Node. Pemeriksaan DOM interaktif perlu browser terpisah. |
| [`public/manifest.webmanifest`](../../apps/web/public/manifest.webmanifest) | 1 | — | Nama aplikasi, ikon, warna, start URL dan mode standalone. |
| [`src/main.tsx`](../../apps/web/src/main.tsx) | 18 | — | Memasang React StrictMode, font lokal dan CSS global. |
| [`src/App.tsx`](../../apps/web/src/App.tsx) | 186 | [`takeAuthLink`](../../apps/web/src/App.tsx#L25), [`Shell`](../../apps/web/src/App.tsx#L77), [`App`](../../apps/web/src/App.tsx#L178) | Akar sesi, verifikasi tautan, pergantian tampilan, drawer, banner offline dan toast. |
| [`src/index.css`](../../apps/web/src/index.css) | 543 | — | Token tema terang dan gelap, grid tugas, panel, gulir dan aturan pengurangan gerak. |
| [`src/vite-env.d.ts`](../../apps/web/src/vite-env.d.ts) | 1 | — | Referensi tipe klien Vite untuk build. |

### apps/web/src/lib

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`api-presets.ts`](../../apps/web/src/lib/api-presets.ts) | 78 | [`API_PRESETS`](../../apps/web/src/lib/api-presets.ts#L23), [`presetValues`](../../apps/web/src/lib/api-presets.ts#L43), [`detectPreset`](../../apps/web/src/lib/api-presets.ts#L72) | Nilai awal endpoint dan model DeepSeek, Qwen, OpenAI serta mode manual. |
| [`api.ts`](../../apps/web/src/lib/api.ts) | 1341 | [`mapMessage`](../../apps/web/src/lib/api.ts#L432), [`connectWs`](../../apps/web/src/lib/api.ts#L608), [`listMessages`](../../apps/web/src/lib/api.ts#L833) | Konfigurasi koneksi, autentikasi, pemetaan DTO, pengiriman HTTP dan dispatch WS. Lihat peta internal. |
| [`format.ts`](../../apps/web/src/lib/format.ts) | 51 | [`fmtRelative`](../../apps/web/src/lib/format.ts#L6), [`fmtNumber`](../../apps/web/src/lib/format.ts#L16), [`fmtCountdown`](../../apps/web/src/lib/format.ts#L41) | Format waktu, angka, ukuran dan hitung mundur. B04 harus menerima waktu kosong pada lapisan pemanggil. |
| [`message-labels.ts`](../../apps/web/src/lib/message-labels.ts) | 28 | [`isSystemMessage`](../../apps/web/src/lib/message-labels.ts#L7), [`actorDisplayLabel`](../../apps/web/src/lib/message-labels.ts#L17), [`actorHandleLabel`](../../apps/web/src/lib/message-labels.ts#L24) | Label sistem dan aktor yang sudah terhapus. F01 perlu membedakan data pemeriksa kosong. |
| [`native-login.ts`](../../apps/web/src/lib/native-login.ts) | 134 | [`detectNativeApp`](../../apps/web/src/lib/native-login.ts#L44), [`nativeLoginCookies`](../../apps/web/src/lib/native-login.ts#L90), [`nativeProfileSync`](../../apps/web/src/lib/native-login.ts#L130) | Menentukan bridge Tauri atau Capacitor, normalisasi cookie, pembatalan dan sinkronisasi profil. |
| [`store.tsx`](../../apps/web/src/lib/store.tsx) | 534 | [`mergeTraceMessages`](../../apps/web/src/lib/store.tsx#L84), [`StoreProvider`](../../apps/web/src/lib/store.tsx#L98) | State React lintas layar, event, sesi, loading, pergantian workspace, antrean dan data perangkat. B05–B10. |
| [`types.ts`](../../apps/web/src/lib/types.ts) | 346 | [`Message`](../../apps/web/src/lib/types.ts#L101), [`Task`](../../apps/web/src/lib/types.ts#L139), [`StreamEvent`](../../apps/web/src/lib/types.ts#L192) | Bentuk data klien berbeda dari DTO server. Perlu pengujian mapper untuk setiap field dan event baru. |

### apps/web/src/components

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`AgentsView.tsx`](../../apps/web/src/components/AgentsView.tsx) | 800 | [`AddAgentWizard`](../../apps/web/src/components/AgentsView.tsx#L31), [`EditAgentForm`](../../apps/web/src/components/AgentsView.tsx#L411), [`AgentsView`](../../apps/web/src/components/AgentsView.tsx#L682) | Wizard penyedia, penyimpanan, pengubahan dan penghapusan agen. Pembukaan ruang pribadi harus memakai penanda eksplisit B01. |
| [`ApprovalCard.tsx`](../../apps/web/src/components/ApprovalCard.tsx) | 76 | [`ApprovalCard`](../../apps/web/src/components/ApprovalCard.tsx#L9) | Isi permintaan, masa berlaku dan keputusan owner. B04 perlu label izin dan tanggal yang akurat. |
| [`BrainAccounts.tsx`](../../apps/web/src/components/BrainAccounts.tsx) | 1268 | [`MuseLoginFlow`](../../apps/web/src/components/BrainAccounts.tsx#L22), [`MuseNetworkSection`](../../apps/web/src/components/BrainAccounts.tsx#L997), [`GeminiCliSection`](../../apps/web/src/components/BrainAccounts.tsx#L1113) | Akun Muse, login lokal atau native, konfigurasi VPN dan proxy serta status Gemini. Tempat melihat statistik akun tersendiri. |
| [`ChatView.tsx`](../../apps/web/src/components/ChatView.tsx) | 140 | [`ChatView`](../../apps/web/src/components/ChatView.tsx#L12) | Riwayat ruang, pengelompokan PASS, persetujuan, gulir dan titik masuk handoff. B05, B07 dan F02. |
| [`CommandPalette.tsx`](../../apps/web/src/components/CommandPalette.tsx) | 118 | [`CommandPalette`](../../apps/web/src/components/CommandPalette.tsx#L14) | Navigasi Ctrl atau Cmd + K, pemilihan ruang dan akses cepat tugas. |
| [`Composer.tsx`](../../apps/web/src/components/Composer.tsx) | 133 | [`Composer`](../../apps/web/src/components/Composer.tsx#L6) | Draf, saran mention, aksi kirim dan Stop. B06–B08. Lampiran masih berupa pemberitahuan. |
| [`ConnectScreen.tsx`](../../apps/web/src/components/ConnectScreen.tsx) | 381 | [`useAuthConfig`](../../apps/web/src/components/ConnectScreen.tsx#L21), [`ConnectScreen`](../../apps/web/src/components/ConnectScreen.tsx#L58), [`AuthLinkScreen`](../../apps/web/src/components/ConnectScreen.tsx#L268) | Login, daftar, pemulihan dan tautan verifikasi. Konfigurasi mengikuti alamat engine. |
| [`CreateRoomDialog.tsx`](../../apps/web/src/components/CreateRoomDialog.tsx) | 143 | [`CreateRoomDialog`](../../apps/web/src/components/CreateRoomDialog.tsx#L7) | Pemilihan anggota dan preset Diskusi Muse. Pembuatan ruang biasa harus tetap aman jika hanya satu agen. |
| [`DevicesView.tsx`](../../apps/web/src/components/DevicesView.tsx) | 402 | [`PairingPanel`](../../apps/web/src/components/DevicesView.tsx#L49), [`ExecCard`](../../apps/web/src/components/DevicesView.tsx#L157), [`DevicePanel`](../../apps/web/src/components/DevicesView.tsx#L236) | Pairing, pilihan perangkat, riwayat, keluaran dan tindakan pada perintah. Panel layar terpisah. |
| [`DownloadButtons.tsx`](../../apps/web/src/components/DownloadButtons.tsx) | 188 | [`useDownloads`](../../apps/web/src/components/DownloadButtons.tsx#L7), [`detectPlatform`](../../apps/web/src/components/DownloadButtons.tsx#L39), [`SidebarDownloads`](../../apps/web/src/components/DownloadButtons.tsx#L75) | Memilih unduhan sesuai platform pada sidebar dan layar koneksi. |
| [`Markdown.tsx`](../../apps/web/src/components/Markdown.tsx) | 197 | [`remarkUnderline`](../../apps/web/src/components/Markdown.tsx#L26), [`rehypeMentions`](../../apps/web/src/components/Markdown.tsx#L47), [`MarkdownText`](../../apps/web/src/components/Markdown.tsx#L185) | Rendering teks, sanitasi HTML, mention, tautan dan blok kode. Pakai kembali untuk pratinjau yang aman. |
| [`MemoryBrowser.tsx`](../../apps/web/src/components/MemoryBrowser.tsx) | 160 | [`SCOPES`](../../apps/web/src/components/MemoryBrowser.tsx#L8), [`MemoryBrowser`](../../apps/web/src/components/MemoryBrowser.tsx#L18) | Kata kunci, kategori, proposal knowledge dan review. B10 perlu hasil kosong yang benar. |
| [`MessageItem.tsx`](../../apps/web/src/components/MessageItem.tsx) | 313 | [`TaskUpdateCard`](../../apps/web/src/components/MessageItem.tsx#L64), [`isPassMessage`](../../apps/web/src/components/MessageItem.tsx#L105), [`MessageItem`](../../apps/web/src/components/MessageItem.tsx#L125) | Pesan sistem, label aktor, trace, PASS, kartu tugas dan handoff. F01 serta F02. |
| [`RemoteLoginModal.tsx`](../../apps/web/src/components/RemoteLoginModal.tsx) | 236 | [`RemoteLoginModal`](../../apps/web/src/components/RemoteLoginModal.tsx#L20) | Presentasi frame login Muse serta pengiriman input ke sesi jarak jauh. |
| [`RightPanel.tsx`](../../apps/web/src/components/RightPanel.tsx) | 344 | [`RoomSettings`](../../apps/web/src/components/RightPanel.tsx#L19), [`AgentTab`](../../apps/web/src/components/RightPanel.tsx#L70), [`RightPanel`](../../apps/web/src/components/RightPanel.tsx#L292) | Pengaturan batas, anggota, aksi agen, tugas dan konteks. Perbaiki Jeda dan Handoff B12. |
| [`ScreenSharePanel.tsx`](../../apps/web/src/components/ScreenSharePanel.tsx) | 277 | [`peerFor`](../../apps/web/src/components/ScreenSharePanel.tsx#L106), [`poll`](../../apps/web/src/components/ScreenSharePanel.tsx#L150), [`capture`](../../apps/web/src/components/ScreenSharePanel.tsx#L201) | WebRTC, polling signaling, izin capture dan penghentian track. Gunakan smoke video sintetis. |
| [`SettingsView.tsx`](../../apps/web/src/components/SettingsView.tsx) | 305 | [`ProfileSection`](../../apps/web/src/components/SettingsView.tsx#L12), [`WorkspaceSection`](../../apps/web/src/components/SettingsView.tsx#L100), [`SettingsView`](../../apps/web/src/components/SettingsView.tsx#L195) | Profil, anggota, nama ruang kerja, preferensi tema, engine dan akun. Kandidat penempatan laporan F03. |
| [`Sidebar.tsx`](../../apps/web/src/components/Sidebar.tsx) | 371 | [`CreateWorkspaceDialog`](../../apps/web/src/components/Sidebar.tsx#L12), [`WorkspaceSwitcher`](../../apps/web/src/components/Sidebar.tsx#L64), [`Sidebar`](../../apps/web/src/components/Sidebar.tsx#L156) | Drawer seluler, rail desktop, ruang aktif, status, jumlah tugas dan approval. |
| [`TaskBoard.tsx`](../../apps/web/src/components/TaskBoard.tsx) | 347 | [`TaskDetail`](../../apps/web/src/components/TaskBoard.tsx#L62), [`CreateTaskDialog`](../../apps/web/src/components/TaskBoard.tsx#L210), [`TaskBoard`](../../apps/web/src/components/TaskBoard.tsx#L295) | Papan, pembuatan, bukti dan verifikasi. Lokasi utama penyambungan seluruh transisi F01. |
| [`Topbar.tsx`](../../apps/web/src/components/Topbar.tsx) | 102 | [`Topbar`](../../apps/web/src/components/Topbar.tsx#L9) | Identitas ruang dan mode, pembuka navigasi serta panel. |
| [`Turnstile.tsx`](../../apps/web/src/components/Turnstile.tsx) | 97 | [`loadTurnstileScript`](../../apps/web/src/components/Turnstile.tsx#L27), [`TurnstileWidget`](../../apps/web/src/components/Turnstile.tsx#L52) | Siklus pemuatan widget tantangan, token dan reset formulir. |
| [`ui.tsx`](../../apps/web/src/components/ui.tsx) | 232 | [`Button`](../../apps/web/src/components/ui.tsx#L60), [`Avatar`](../../apps/web/src/components/ui.tsx#L97), [`ErrorState`](../../apps/web/src/components/ui.tsx#L187) | Komponen bersama, warna agen, chip, aksesibilitas tombol, keadaan kosong dan galat. |

### apps/web/test

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`api-presets.test.ts`](../../apps/web/test/api-presets.test.ts) | 58 | [Skenario](../../apps/web/test/api-presets.test.ts#L4) | Preset formulir, model, deteksi endpoint dan petunjuk. |
| [`markdown.test.tsx`](../../apps/web/test/markdown.test.tsx) | 111 | [Skenario](../../apps/web/test/markdown.test.tsx#L9) | Hasil render Markdown dan sanitasi konten. |
| [`message-labels.test.ts`](../../apps/web/test/message-labels.test.ts) | 30 | [Skenario](../../apps/web/test/message-labels.test.ts#L8) | Identitas pengirim pesan dan label saat agen hilang. |
| [`muse-network-labels.test.tsx`](../../apps/web/test/muse-network-labels.test.tsx) | 49 | [Skenario](../../apps/web/test/muse-network-labels.test.tsx#L15) | Kejelasan label jalur jaringan Muse pada UI. |

### apps/desktop-tauri

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`package.json`](../../apps/desktop-tauri/package.json) | 24 | — | Perintah Tauri, dev web, build web dengan alamat engine dan persiapan sidecar. |
| [`scripts/prepare-sidecar.mjs`](../../apps/desktop-tauri/scripts/prepare-sidecar.mjs) | 69 | [`NODE_VERSION`](../../apps/desktop-tauri/scripts/prepare-sidecar.mjs#L53) | Menyalin dist, memasang dependensi produksi, memilih binding WireShade dan mengemas Node v24.11.1. |
| [`src-tauri/Cargo.lock`](../../apps/desktop-tauri/src-tauri/Cargo.lock) | 5076 | — | Resolusi crate terkunci untuk shell dan perangkat native. |
| [`src-tauri/Cargo.toml`](../../apps/desktop-tauri/src-tauri/Cargo.toml) | 33 | — | Crate, plugin, konfigurasi profil release dan library desktop. |
| [`src-tauri/build.rs`](../../apps/desktop-tauri/src-tauri/build.rs) | 3 | [`main`](../../apps/desktop-tauri/src-tauri/build.rs#L1) | Integrasi tauri-build ke proses Cargo. |
| [`src-tauri/capabilities/default.json`](../../apps/desktop-tauri/src-tauri/capabilities/default.json) | 1 | — | Kemampuan jendela utama core dan dialog. |
| [`src-tauri/tauri.conf.json`](../../apps/desktop-tauri/src-tauri/tauri.conf.json) | 1 | — | Kebijakan konten, sumber web, berkas sidecar dan target NSIS, AppImage serta deb. |
| [`src-tauri/src/main.rs`](../../apps/desktop-tauri/src-tauri/src/main.rs) | 6 | [`main`](../../apps/desktop-tauri/src-tauri/src/main.rs#L4) | Memanggil library desktop. |
| [`src-tauri/src/lib.rs`](../../apps/desktop-tauri/src-tauri/src/lib.rs) | 492 | [`start_local_engine`](../../apps/desktop-tauri/src-tauri/src/lib.rs#L162), [`build_main_window`](../../apps/desktop-tauri/src-tauri/src/lib.rs#L274), [`run`](../../apps/desktop-tauri/src-tauri/src/lib.rs#L431) | Lifecycle engine lokal, pengaturan remote, tray, navigasi jendela dan single instance. |
| [`src-tauri/src/muse_login.rs`](../../apps/desktop-tauri/src-tauri/src/muse_login.rs) | 813 | [`login_via_system_browser`](../../apps/desktop-tauri/src-tauri/src/muse_login.rs#L411), [`muse_login_cookies`](../../apps/desktop-tauri/src-tauri/src/muse_login.rs#L625), [`muse_profile_sync`](../../apps/desktop-tauri/src-tauri/src/muse_login.rs#L715) | Alur akun native, browser sistem, fallback webview, pembatalan dan pengiriman profil. |
| [`src-tauri/src/proxy_relay.rs`](../../apps/desktop-tauri/src-tauri/src/proxy_relay.rs) | 815 | [`start`](../../apps/desktop-tauri/src-tauri/src/proxy_relay.rs#L65), [`handle_client`](../../apps/desktop-tauri/src-tauri/src/proxy_relay.rs#L445), [`tests`](../../apps/desktop-tauri/src-tauri/src/proxy_relay.rs#L493) | Relay browser lokal dan tes koneksi tiruan. Lima tes modul lulus. |

### apps/desktop

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`.gitignore`](../../apps/desktop/.gitignore) | 2 | — | Hasil kemasan Electron dan sidecar lokal. |
| [`build/icon.svg`](../../apps/desktop/build/icon.svg) | 13 | — | Sumber ikon vektor untuk distribusi lama. |
| [`main.cjs`](../../apps/desktop/main.cjs) | 126 | [`freePort`](../../apps/desktop/main.cjs#L13), [`startServer`](../../apps/desktop/main.cjs#L48), [`createWindow`](../../apps/desktop/main.cjs#L78) | Menjalankan Node terpisah pada loopback, menyajikan SPA dan mengakhiri proses. |
| [`package.json`](../../apps/desktop/package.json) | 80 | — | Konfigurasi Electron Builder dan target distribusi lama Windows serta Linux. |
| [`preload.cjs`](../../apps/desktop/preload.cjs) | 3 | — | Bridge minimal untuk informasi platform. |
| [`scripts/prepare-sidecar.mjs`](../../apps/desktop/scripts/prepare-sidecar.mjs) | 48 | [`NODE_VERSION`](../../apps/desktop/scripts/prepare-sidecar.mjs#L32) | Menyalin dependensi, core, engine dan runtime Node 24 untuk Electron. |
| [`sidecar-package.json`](../../apps/desktop/sidecar-package.json) | 1 | — | Manifest statis lama versi 0.1.0. Skrip persiapan membuat manifest dari paket server. |

### apps/device-agent

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`README.md`](../../apps/device-agent/README.md) | 91 | — | Petunjuk menjalankan agen, pairing, penyimpanan konfigurasi dan perintah jarak jauh. |
| [`agent.mjs`](../../apps/device-agent/agent.mjs) | 273 | [`pair`](../../apps/device-agent/agent.mjs#L66), [`connect`](../../apps/device-agent/agent.mjs#L116), [`runExec`](../../apps/device-agent/agent.mjs#L190) | CLI Node, pairing, WS keluar, heartbeat, pengiriman potongan keluaran dan pembatalan proses. |
| [`package.json`](../../apps/device-agent/package.json) | 20 | — | Bin dan perintah start device agent. Meminta Node minimal 18, sedangkan engine root meminta minimal 22. |

### apps/mobile

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`package.json`](../../apps/mobile/package.json) | 19 | — | Build web ke www, sinkronisasi Capacitor dan perakitan APK debug. |
| [`capacitor.config.ts`](../../apps/mobile/capacitor.config.ts) | 13 | [`config`](../../apps/mobile/capacitor.config.ts#L3) | Identitas aplikasi, warna awal, webDir dan aturan mixed content. |

### apps/mobile/android

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`.gitignore`](../../apps/mobile/android/.gitignore) | 101 | — | Pengecualian keluaran Android dan berkas lokal. |
| [`app/.gitignore`](../../apps/mobile/android/app/.gitignore) | 2 | — | Hasil build modul aplikasi. |
| [`build.gradle`](../../apps/mobile/android/build.gradle) | 29 | — | Plugin Android 8.7.2 dan repositori dependensi. |
| [`capacitor.settings.gradle`](../../apps/mobile/android/capacitor.settings.gradle) | 3 | — | Rujukan hasil generator ke modul Capacitor di node_modules. |
| [`gradle.properties`](../../apps/mobile/android/gradle.properties) | 22 | — | Pengaturan JVM dan AndroidX untuk build. |
| [`gradle/wrapper/gradle-wrapper.properties`](../../apps/mobile/android/gradle/wrapper/gradle-wrapper.properties) | 7 | — | Distribusi Gradle terkunci 8.11.1. |
| [`gradlew`](../../apps/mobile/android/gradlew) | 252 | — | Peluncur wrapper pada sistem POSIX. |
| [`gradlew.bat`](../../apps/mobile/android/gradlew.bat) | 94 | — | Peluncur wrapper Windows yang dipanggil skrip build:apk. |
| [`settings.gradle`](../../apps/mobile/android/settings.gradle) | 5 | — | Menautkan app, plugin Cordova hasil sync dan pengaturan Capacitor. |
| [`variables.gradle`](../../apps/mobile/android/variables.gradle) | 16 | — | SDK 23 minimum dan target 35, versi WebKit, AndroidX serta JUnit. |
| [`app/build.gradle`](../../apps/mobile/android/app/build.gradle) | 55 | — | Application ID, versi 0.11.1 kode 12, dependensi serta runner tes instrumentasi B13. |
| [`app/capacitor.build.gradle`](../../apps/mobile/android/app/capacitor.build.gradle) | 19 | — | Hasil generator meminta Java 21 dan variabel Cordova dari sync. |
| [`app/proguard-rules.pro`](../../apps/mobile/android/app/proguard-rules.pro) | 21 | — | Aturan ProGuard aplikasi. Konfigurasi release saat ini menonaktifkan minifikasi. |
| [`app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java`](../../apps/mobile/android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java) | 26 | [`useAppContext`](../../apps/mobile/android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java#L20) | Asersi ID aplikasi contoh yang perlu diganti pada B13. |
| [`app/src/test/java/com/getcapacitor/myapp/ExampleUnitTest.java`](../../apps/mobile/android/app/src/test/java/com/getcapacitor/myapp/ExampleUnitTest.java) | 18 | [`addition_isCorrect`](../../apps/mobile/android/app/src/test/java/com/getcapacitor/myapp/ExampleUnitTest.java#L15) | Contoh aritmetika bawaan template tanpa cakupan fitur. |
| [`app/src/test/java/id/astastore/astamesh/ProxyRulesTest.java`](../../apps/mobile/android/app/src/test/java/id/astastore/astamesh/ProxyRulesTest.java) | 75 | [`aturanProxyTanpaKredensial`](../../apps/mobile/android/app/src/test/java/id/astastore/astamesh/ProxyRulesTest.java#L21), [`authHanyaUntukHostProxy`](../../apps/mobile/android/app/src/test/java/id/astastore/astamesh/ProxyRulesTest.java#L65) | Unit test parsing aturan, kredensial, validasi dan host yang sesuai. |

### apps/mobile/android/app/src/main

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`AndroidManifest.xml`](../../apps/mobile/android/app/src/main/AndroidManifest.xml) | 41 | — | Aktivitas peluncur, izin internet dan FileProvider. |
| [`java/id/astastore/astamesh/MainActivity.java`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/MainActivity.java) | 13 | [`onCreate`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/MainActivity.java#L9) | Registrasi plugin Muse sebelum inisialisasi BridgeActivity. |
| [`java/id/astastore/astamesh/MuseLoginPlugin.java`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/MuseLoginPlugin.java) | 270 | [`login`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/MuseLoginPlugin.java#L72), [`showLogin`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/MuseLoginPlugin.java#L148), [`cleanup`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/MuseLoginPlugin.java#L252) | Dialog WebView, proxy, pembacaan status sesi, pembatalan dan pemulihan konfigurasi. |
| [`java/id/astastore/astamesh/ProxyRules.java`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/ProxyRules.java) | 78 | [`rule`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/ProxyRules.java#L28), [`shouldAnswerAuth`](../../apps/mobile/android/app/src/main/java/id/astastore/astamesh/ProxyRules.java#L74) | Membentuk aturan proxy, membaca konfigurasi native dan membatasi respons autentikasi ke host terkait. |
| [`res/drawable-v24/ic_launcher_foreground.xml`](../../apps/mobile/android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml) | 34 | — | Vektor lapisan depan ikon Android. |
| [`res/drawable/ic_launcher_background.xml`](../../apps/mobile/android/app/src/main/res/drawable/ic_launcher_background.xml) | 170 | — | Vektor latar ikon. |
| [`res/layout/activity_main.xml`](../../apps/mobile/android/app/src/main/res/layout/activity_main.xml) | 12 | — | Definisi layout dan WebView bawaan. |
| [`res/mipmap-anydpi-v26/ic_launcher.xml`](../../apps/mobile/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml) | 5 | — | Komposisi ikon adaptif standar. |
| [`res/mipmap-anydpi-v26/ic_launcher_round.xml`](../../apps/mobile/android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml) | 5 | — | Komposisi ikon adaptif bundar. |
| [`res/values/ic_launcher_background.xml`](../../apps/mobile/android/app/src/main/res/values/ic_launcher_background.xml) | 4 | — | Nilai warna latar ikon. |
| [`res/values/strings.xml`](../../apps/mobile/android/app/src/main/res/values/strings.xml) | 7 | — | Nama aplikasi, paket dan skema URL. |
| [`res/values/styles.xml`](../../apps/mobile/android/app/src/main/res/values/styles.xml) | 22 | — | Tema, mode tanpa action bar dan peluncuran splash. |
| [`res/xml/file_paths.xml`](../../apps/mobile/android/app/src/main/res/xml/file_paths.xml) | 5 | — | Deklarasi lokasi untuk FileProvider. |

### deploy

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`nginx-astamesh.conf`](../../deploy/nginx-astamesh.conf) | 73 | — | Contoh HTTP dan HTTPS menuju tunnel engine, dukungan upgrade WS, batas body umum 10m dan profile-sync 80m. |

### tools

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`resend-relay.py`](../../tools/resend-relay.py) | 61 | [`resend_send`](../../tools/resend-relay.py#L19), [`do_POST`](../../tools/resend-relay.py#L40) | Relay email di loopback, mengimpor dynamic_credentials dari lingkungan eksternal. |
| [`smoke-screen-share.mjs`](../../tools/smoke-screen-share.mjs) | 88 | — | Smoke Chrome dengan dua sesi pengguna yang sama dan video dari canvas. |

### docs

| Berkas | Baris | Simbol utama | Peran dan hubungan |
| --- | ---: | --- | --- |
| [`DESIGN.md`](../../docs/DESIGN.md) | 250 | — | Visi dan riwayat arsitektur. Bandingkan rencana lama dengan implementasi saat ini. |
| [`MUSE-BRAIN-DESIGN.md`](../../docs/MUSE-BRAIN-DESIGN.md) | 32 | — | Desain interaksi adapter sesi melalui browser dan batas tool. |
| [`MUSE-MANUAL-LOGIN.md`](../../docs/MUSE-MANUAL-LOGIN.md) | 75 | — | Login manual lokal, VPN slot dan statistik akun. |
| [`MUSE-SERVER-PROXY.md`](../../docs/MUSE-SERVER-PROXY.md) | 154 | — | Panduan operator untuk proxy server, verifikasi dan rollback. |
| [`PROJECT-DESCRIPTION-STITCH.md`](../../docs/PROJECT-DESCRIPTION-STITCH.md) | 157 | — | Brief desain interaksi. Beberapa alur masih berupa target produk. |
| [`SCREEN-SHARING-MVP.md`](../../docs/SCREEN-SHARING-MVP.md) | 43 | — | Perilaku layar lihat saja dan verifikasi staging yang tersedia. |
| [`SCREEN-STREAMING-PLAN.md`](../../docs/SCREEN-STREAMING-PLAN.md) | 276 | — | Riset awal codec, capture, platform dan tahapan yang lebih luas dari MVP. |
| [`superpowers/plans/2026-12-14-session-boundaries.md`](../../docs/superpowers/plans/2026-12-14-session-boundaries.md) | 67 | — | Rencana dan catatan verifikasi sesi, reply serta proses Gemini pada Windows. |
| [`superpowers/plans/2026-12-15-muse-server-proxy.md`](../../docs/superpowers/plans/2026-12-15-muse-server-proxy.md) | 105 | — | Pekerjaan proxy server, transport, browser dan penutupan yang telah dicatat. |
| [`superpowers/specs/2026-12-14-session-boundaries-design.md`](../../docs/superpowers/specs/2026-12-14-session-boundaries-design.md) | 61 | — | Persyaratan validasi ulang autentikasi WS dan batas balasan. |
| [`superpowers/specs/2026-12-15-muse-server-proxy-and-bug-audit-design.md`](../../docs/superpowers/specs/2026-12-15-muse-server-proxy-and-bug-audit-design.md) | 230 | — | Keputusan terdahulu mengenai akses, login lokal dan jaringan akun. |

## Aset dan komponen biner

Nama dan jenis berkas berikut diinventarisasi. Tangkapan layar merupakan referensi historis. Tidak ada penilaian visual seluruh variasi ikon atau analisis bytecode JAR.

<details>
<summary>apps/desktop-tauri/src-tauri/icons/ (17)</summary>

- [128x128.png](../../apps/desktop-tauri/src-tauri/icons/128x128.png)
- [128x128@2x.png](../../apps/desktop-tauri/src-tauri/icons/128x128@2x.png)
- [32x32.png](../../apps/desktop-tauri/src-tauri/icons/32x32.png)
- [64x64.png](../../apps/desktop-tauri/src-tauri/icons/64x64.png)
- [Square107x107Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square107x107Logo.png)
- [Square142x142Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square142x142Logo.png)
- [Square150x150Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square150x150Logo.png)
- [Square284x284Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square284x284Logo.png)
- [Square30x30Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square30x30Logo.png)
- [Square310x310Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square310x310Logo.png)
- [Square44x44Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square44x44Logo.png)
- [Square71x71Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square71x71Logo.png)
- [Square89x89Logo.png](../../apps/desktop-tauri/src-tauri/icons/Square89x89Logo.png)
- [StoreLogo.png](../../apps/desktop-tauri/src-tauri/icons/StoreLogo.png)
- [icon.icns](../../apps/desktop-tauri/src-tauri/icons/icon.icns)
- [icon.ico](../../apps/desktop-tauri/src-tauri/icons/icon.ico)
- [icon.png](../../apps/desktop-tauri/src-tauri/icons/icon.png)

</details>

<details>
<summary>apps/desktop/build/ (2)</summary>

- [icon.ico](../../apps/desktop/build/icon.ico)
- [icon.png](../../apps/desktop/build/icon.png)

</details>

<details>
<summary>apps/mobile/android/app/src/main/res/ (26)</summary>

- [drawable-land-hdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-land-hdpi/splash.png)
- [drawable-land-mdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-land-mdpi/splash.png)
- [drawable-land-xhdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-land-xhdpi/splash.png)
- [drawable-land-xxhdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-land-xxhdpi/splash.png)
- [drawable-land-xxxhdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-land-xxxhdpi/splash.png)
- [drawable-port-hdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-port-hdpi/splash.png)
- [drawable-port-mdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-port-mdpi/splash.png)
- [drawable-port-xhdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-port-xhdpi/splash.png)
- [drawable-port-xxhdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-port-xxhdpi/splash.png)
- [drawable-port-xxxhdpi/splash.png](../../apps/mobile/android/app/src/main/res/drawable-port-xxxhdpi/splash.png)
- [drawable/splash.png](../../apps/mobile/android/app/src/main/res/drawable/splash.png)
- [mipmap-hdpi/ic_launcher.png](../../apps/mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher.png)
- [mipmap-hdpi/ic_launcher_foreground.png](../../apps/mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher_foreground.png)
- [mipmap-hdpi/ic_launcher_round.png](../../apps/mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher_round.png)
- [mipmap-mdpi/ic_launcher.png](../../apps/mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher.png)
- [mipmap-mdpi/ic_launcher_foreground.png](../../apps/mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher_foreground.png)
- [mipmap-mdpi/ic_launcher_round.png](../../apps/mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher_round.png)
- [mipmap-xhdpi/ic_launcher.png](../../apps/mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher.png)
- [mipmap-xhdpi/ic_launcher_foreground.png](../../apps/mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher_foreground.png)
- [mipmap-xhdpi/ic_launcher_round.png](../../apps/mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher_round.png)
- [mipmap-xxhdpi/ic_launcher.png](../../apps/mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png)
- [mipmap-xxhdpi/ic_launcher_foreground.png](../../apps/mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher_foreground.png)
- [mipmap-xxhdpi/ic_launcher_round.png](../../apps/mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher_round.png)
- [mipmap-xxxhdpi/ic_launcher.png](../../apps/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png)
- [mipmap-xxxhdpi/ic_launcher_foreground.png](../../apps/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png)
- [mipmap-xxxhdpi/ic_launcher_round.png](../../apps/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png)

</details>

<details>
<summary>apps/mobile/android/gradle/wrapper/ (1)</summary>

- [gradle-wrapper.jar](../../apps/mobile/android/gradle/wrapper/gradle-wrapper.jar)

</details>

<details>
<summary>apps/web/public/ (5)</summary>

- [apple-touch-icon.png](../../apps/web/public/apple-touch-icon.png)
- [favicon-32.png](../../apps/web/public/favicon-32.png)
- [icon-192.png](../../apps/web/public/icon-192.png)
- [icon-512.png](../../apps/web/public/icon-512.png)
- [logo-mark.png](../../apps/web/public/logo-mark.png)

</details>

<details>
<summary>docs/screenshots/ (49)</summary>

- [agents-onboarding-gemini-multi.png](../../docs/screenshots/agents-onboarding-gemini-multi.png)
- [desktop-dark-chat.png](../../docs/screenshots/desktop-dark-chat.png)
- [desktop-light-agents.png](../../docs/screenshots/desktop-light-agents.png)
- [desktop-light-chat.png](../../docs/screenshots/desktop-light-chat.png)
- [desktop-light-memory.png](../../docs/screenshots/desktop-light-memory.png)
- [desktop-light-palette.png](../../docs/screenshots/desktop-light-palette.png)
- [desktop-light-streaming.png](../../docs/screenshots/desktop-light-streaming.png)
- [desktop-light-task-detail.png](../../docs/screenshots/desktop-light-task-detail.png)
- [desktop-light-tasks.png](../../docs/screenshots/desktop-light-tasks.png)
- [gemini-cli-form-agent.png](../../docs/screenshots/gemini-cli-form-agent.png)
- [gemini-cli-pengaturan.png](../../docs/screenshots/gemini-cli-pengaturan.png)
- [glass-agents-light.png](../../docs/screenshots/glass-agents-light.png)
- [glass-chat-dark.png](../../docs/screenshots/glass-chat-dark.png)
- [glass-chat-light.png](../../docs/screenshots/glass-chat-light.png)
- [glass-daftar-light.png](../../docs/screenshots/glass-daftar-light.png)
- [glass-masuk-light.png](../../docs/screenshots/glass-masuk-light.png)
- [glass-memory-light.png](../../docs/screenshots/glass-memory-light.png)
- [glass-mobile-light.png](../../docs/screenshots/glass-mobile-light.png)
- [glass-settings-light.png](../../docs/screenshots/glass-settings-light.png)
- [glass-tasks-light.png](../../docs/screenshots/glass-tasks-light.png)
- [mobile-dark-chat.png](../../docs/screenshots/mobile-dark-chat.png)
- [mobile-light-chat.png](../../docs/screenshots/mobile-light-chat.png)
- [mobile-light-tasks.png](../../docs/screenshots/mobile-light-tasks.png)
- [preset-diskusi-muse.png](../../docs/screenshots/preset-diskusi-muse.png)
- [real-chat.png](../../docs/screenshots/real-chat.png)
- [real-connect.png](../../docs/screenshots/real-connect.png)
- [real-reply.png](../../docs/screenshots/real-reply.png)
- [real-streaming.png](../../docs/screenshots/real-streaming.png)
- [real-tasks.png](../../docs/screenshots/real-tasks.png)
- [resp-agents-1440.png](../../docs/screenshots/resp-agents-1440.png)
- [resp-auth-1440.png](../../docs/screenshots/resp-auth-1440.png)
- [resp-chat-1024-panel.png](../../docs/screenshots/resp-chat-1024-panel.png)
- [resp-chat-1024.png](../../docs/screenshots/resp-chat-1024.png)
- [resp-chat-1440-rail.png](../../docs/screenshots/resp-chat-1440-rail.png)
- [resp-chat-1440.png](../../docs/screenshots/resp-chat-1440.png)
- [resp-chat-1920.png](../../docs/screenshots/resp-chat-1920.png)
- [resp-chat-390.png](../../docs/screenshots/resp-chat-390.png)
- [resp-chat-768.png](../../docs/screenshots/resp-chat-768.png)
- [resp-dark-1440.png](../../docs/screenshots/resp-dark-1440.png)
- [resp-memory-1440.png](../../docs/screenshots/resp-memory-1440.png)
- [resp-settings-1440.png](../../docs/screenshots/resp-settings-1440.png)
- [resp-tasks-1440.png](../../docs/screenshots/resp-tasks-1440.png)
- [stitch-auth-light.png](../../docs/screenshots/stitch-auth-light.png)
- [stitch-chat-dark.png](../../docs/screenshots/stitch-chat-dark.png)
- [stitch-chat-light.png](../../docs/screenshots/stitch-chat-light.png)
- [stitch-engine-light.png](../../docs/screenshots/stitch-engine-light.png)
- [stitch-mobile-light.png](../../docs/screenshots/stitch-mobile-light.png)
- [stitch-settings-dark.png](../../docs/screenshots/stitch-settings-dark.png)
- [stitch-tasks-dark.png](../../docs/screenshots/stitch-tasks-dark.png)

</details>
