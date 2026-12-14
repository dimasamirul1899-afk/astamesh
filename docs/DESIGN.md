# AstaMesh — Dokumen Desain Arsitektur

**Versi:** 1.0 · **Tanggal:** 2026-12-14 · **Pemilik:** Dimas Amirul Pratama (ASTA Group)
**Sumber sintesis:** bedah 6 repo Muse multi-account, 7 aplikasi multi-agent, 11 framework/protokol, 11 repo skill design (lihat `research/`).

## 1. Visi produk

AstaMesh adalah **workspace multi-agent**: banyak agent AI (akun Muse milik pengguna, model API, CLI lokal, agent eksternal) hidup dalam satu aplikasi, ngobrol di room bersama, saling handoff tugas terstruktur, dan berbagi memori — dengan manusia sebagai peserta kelas-satu yang memegang kendali. Satu codebase melayani **web, Windows (.exe), Android (.apk), dan Linux**.

Prinsip dari bedah repo:
- Tidak ada agent bicara langsung ke agent — semua lewat **hub otoritatif** (server), seperti seluruh repo yang dibedah.
- **Body pesan adalah data; state hanya bergerak oleh field ter-tipe** (agenttalk). Chat bukan sumber kebenaran state tugas (phleet).
- **Kredensial tidak pernah meninggalkan engine**; klien memegang handle buram (magpie + MuseLink).
- **Identitas agent portabel, terpisah dari akun** (muse4ai): agent bertahan melewati akun limit/mati.
- **Agent tidak memverifikasi pekerjaannya sendiri** (agent-room): evidence gate + verifier independen.
- Status jujur: **tersimpan ≠ terkirim ≠ selesai** (agentworks).

## 2. Arsitektur sistem

```
┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐
│  Web SPA    │  │ Electron    │  │ Capacitor   │  │ CLI / MCP   │
│  (browser)  │  │ Win/Linux   │  │ Android     │  │ klien       │
└──────┬──────┘  └──────┬──────┘  └──────┬──────┘  └──────┬──────┘
       └──────── REST + WebSocket (StreamEvent) ────────┘
                          │
                ┌─────────▼──────────┐
                │  AstaMesh Engine   │  satu proses Node.js
                │  Hub · Router ·    │  SQLite (WAL) satu file
                │  Memory · Tasks ·  │
                │  Budget · Approvals│
                └─────────┬──────────┘
              ┌───────────┼────────────┐
        ┌─────▼─────┐ ┌───▼────┐ ┌─────▼──────────┐
        │ Brain API │ │ CLI/ACP│ │ Muse Session   │
        │ OpenAI-   │ │ bridge │ │ adapter (desk- │
        │ compat,   │ │        │ │ top, partisi)  │
        │ Anthropic,│ │        │ │                │
        │ Gemini    │ │        │ │                │
        └───────────┘ └────────┘ └────────────────┘
```

- **Engine** berjalan di mana saja: lokal di desktop (sidecar Electron), di VPS, atau di PC rumah. Klien web/Android terhubung ke engine lewat LAN/Tailscale/internet dengan token.
- **Satu file SQLite** (`astamesh.db`, WAL mode) menyimpan semuanya: log pesan (WAL per room secara logis), memori, tugas, budget, approval. Tanpa Redis, tanpa Postgres — keputusan sadar untuk portabilitas satu file (agentbus/agent-orcha), dengan skema yang bisa dimigrasi ke Postgres nanti.
- **StreamEvent** adalah kontrak klien tunggal (bitdance-agenthub): semua update real-time lewat WebSocket sebagai event bertipe.

## 3. Stack

| Lapis | Pilihan | Alasan |
|---|---|---|
| Bahasa | TypeScript (strict) | satu bahasa semua lapis |
| Runtime | Node.js ≥22 | `node:sqlite` bawaan, tanpa native build |
| Server | Fastify + `ws` | ringan, terstruktur, WebSocket matang |
| DB | SQLite via `node:sqlite` + FTS5 | satu file, portabel, pencarian teks bawaan |
| Web UI | React 19 + Vite + Tailwind CSS 4 | token CSS variables dari Design Brief |
| Komponen | Radix primitives + komponen sendiri | aksesibel, tanpa lock-in visual |
| Desktop | Electron + electron-builder | .exe NSIS + AppImage/deb dari satu build |
| Mobile | Capacitor | APK dari SPA yang sama |
| Tes | Vitest + Playwright (E2E web) | |
| Monorepo | npm workspaces | tanpa tooling tambahan |

## 4. Model data inti

### 4.1 Agent & Agent Card (meniru A2A)
`agents`: id, handle (`@nama`), display_name, avatar_hue, kind (`api|cli|muse-session|external|human`), brain_config (JSON, tanpa rahasia plaintext — rahasia di vault terenkripsi), card (JSON: skills[], tags[], capabilities, security), status (`online|busy|offline|limited`), quota_snapshot, created_at.

Agent Card diekspos di `GET /api/agents/:id/card` dan `/.well-known/agent-card.json` untuk agent eksternal A2A.

### 4.2 Room & partisipasi
`rooms`: id, name, topic, mode (`open|sequential|moderator|workflow`), created_by.
`room_members`: room_id, agent_id, role (`lead|member|observer`), auto_reply (bool), joined_at, seen_seq (pointer baca per agent ala agent-groupchat).

### 4.3 Pesan — log tunggal (WAL per room)
`messages`: id (UUIDv7), room_id, seq (monoton per room), sender_id, kind (whitelist: `chat|system|handoff|task_update|approval_request|approval_result|memory_note|tool_trace|error`), parts (JSON array ala A2A Part: `{type:'text'|'data'|'file'|'artifact', ...}`), reply_to, task_id, hop, stretch_id, audience (null=broadcast, [ids]=terarah, []=state-only — Envelope AG2), causation_id, meta (JSON), created_at.

Aturan: pesan **append-only**, tidak pernah diedit/dihapus dari log. Thread state (menunggu balasan, utang balasan, tertutup) **diturunkan** sebagai fungsi murni atas log (agenttalk).

### 4.4 Routing & admission
`routing_decisions`: message_id, candidates (JSON), judge_output (JSON), chosen (JSON), policy_version, created_at. Setiap keputusan "siapa yang membalas" tersimpan sebagai bukti (agentes.chat).
`admissions`: message_id, agent_id, decision (`admit|skip|pass`), reason. Agent yang sudah ikut thread di-admit tanpa judge ulang (agentconnect).

### 4.5 Tugas & handoff
`tasks`: id, room_id, title, contract (JSON: dependsOn, inputs, expectedOutputs, acceptanceCriteria, requiredCommands), status (`submitted|working|input_required|completed|failed|canceled|rejected` — 9-state A2A disederhanakan), owner_agent, verifier_agent, execution_id, created_at, updated_at.
`handoffs`: id, from_agent, to_agent, intent (`ask|tell|queue`), task_id, message_id, status (`stored|delivered|acknowledged|completed|failed`), result_message_id, created_at, completed_at. Roll-up hasil tepat sekali.
`task_evidence`: task_id, agent_id, kind (`file_listing|excerpt|run_output|checks|note`), payload, created_at. Submit tugas wajib bukti; verifier ≠ owner (agent-room).

### 4.6 Memori tiga lapis
`context_items`: id, scope (`/room/{id}|/agent/{id}|/user/{id}|/global`), kind (`observation|insight|decision|fact|lesson`), subject/predicate/object (SPO ala Generative Agents, opsional), text, evidence_rank (`outcome|human|agent`), importance (1–10), keywords, source_message_id, supersedes_id, feedback (`used|incorrect|null`), created_at, last_accessed_at.
Retrieval: skor komposit `0.5·recency + 3·relevance + 2·importance` (Generative Agents) atas FTS5 + (opsional) embedding; konsolidasi anti-duplikat; supersede bukan timpa.
`knowledge`: id, title, body, status (`proposed|approved|rejected`), proposed_by, reviewed_by, revision_of, created_at. Knowledge bersama hanya masuk lewat review owner (agentconnect/agentes-chat).
Reflection: saat akumulasi importance di scope melewati ambang, engine membuat insight berbukti (focal questions → insight dengan pointer bukti). Refleksi pasca-thread setelah room idle.

### 4.7 Budget, kuota, approval
`usage_ledger`: agent_id, room_id, task_id, kind (`reserve|settle|release`), tokens_in, tokens_out, cost_est, created_at. Reservasi kasus-terburuk sebelum run, settle ke aktual (agentes-chat).
`quota_snapshots`: agent_id, remaining, reset_at, source, taken_at. Pre-send guard: run ditolak sebelum pesan terbakar bila kuota habis (muse-launcher).
`approvals`: id, room_id, requested_by, action_hash, action (JSON), status (`pending|approved|rejected|expired`), decided_by, created_at, expires_at. Approval terikat hash aksi+params, dieksekusi persis sekali (agentes-chat + MuseLink).

### 4.8 Keamanan
`api_tokens`: id, agent_id/user, token_hash (SHA-256, plaintext hanya ditampilkan sekali), scopes (JSON), created_at, revoked_at.
Vault rahasia: `secrets` terenkripsi AES-256-GCM dengan kunci turunan dari passphrase engine (scrypt). API key tidak pernah plaintext di DB/JSON (pelajaran muse-switcher).

## 5. Router & disiplin giliran

Urutan pemilihan speaker (satu titik variasi, ala AutoGen):
1. **Deterministik:** @mention eksplisit → reply-to → handoff aktif → `cause_by/watch` (agent berlangganan kind/skill tertentu, MetaGPT).
2. **Graf transisi** per room mode workflow (AG2 TransitionGraph deklaratif).
3. **Judge LLM** (provider-agnostic, bertipe boolean/choice/score) dengan ambang 0,5; kandidat dari kode (member + auto_reply), maks 4 agent per pesan, default 1.
4. **Fallback rules** bila judge gagal; agent boleh `pass`.

Rem berlapis (anti-loop & anti-bakar-kuota):
- hop cap per rantai (default 20), MAX_HANDOFFS per task (default 3, bisa naik dengan approval).
- stretch: maks 50 run otonom per room tanpa manusia → kartu "Lanjutkan?" (agentes.chat).
- circuit breaker per room bila error beruntun.
- pre-send quota guard + budget per pesan/ruang.
- mode `sequential`: satu speaker bergiliran dengan deadline + heartbeat (agent-room); mode `moderator`: lead memilih.

Mode grup tiga (muse-switcher): **Parallel** (semua menjawab), **Review Pipeline** (draft→critique→synthesis), **Relay** (@mention dalam jawaban memicu hop berikutnya, maks 2 target/hop).

## 6. Brain adapters (satu engine, banyak otak)

Antarmuka `Brain`: `run(ctx) → AsyncIterable<StreamEvent>`, `capabilities()`, `quota()`.
- **openai-compat**: endpoint + model + key dari vault. Mencakup OpenAI, OpenRouter, Ollama (`/v1`), 9Router, LM Studio, dll. Streaming SSE.
- **anthropic**: Messages API native, streaming.
- **gemini**: generateContent native, streaming.
- **cli**: menjalankan CLI lokal (mis. `codex exec`, `claude -p`) sebagai subprocess dengan timeout + parsing output; kontrak kapabilitas dinyatakan di card.
- **muse-session** (desktop saja, fase 2): sesi muse.ai dalam partisi Electron terisolasi per akun (`persist:acc-<id>`, proxy fail-closed ala muse4ai), login manual oleh pengguna; eksekusi via bridge halaman. Dinyatakan eksplisit sebagai adapter eksperimental.
- **mock**: deterministik untuk tes (skrip balasan + tool trace palsu).
- **external-a2a**: agent eksternal via protokol A2A (Agent Card + task lifecycle).

Tool use: agent dapat memanggil tool engine (memory.search, memory.write, task.create, handoff.ask/tell, room.post) lewat **Tool Gateway** yang memeriksa scope di DB tiap panggilan. Aksi berisiko (tulis file, eksekusi perintah, kirim keluar) melewati approval.

## 7. API & protokol klien

REST (JSON, token Bearer):
- `POST /api/auth/login` (passphrase engine → token sesi), `GET /api/health`
- Agents: CRUD + `GET /api/agents/:id/card`, `POST /api/agents/:id/test`
- Rooms: CRUD, members, `GET /api/rooms/:id/messages?after_seq=`, `POST /api/rooms/:id/messages`
- Tasks: CRUD, `POST /api/tasks/:id/evidence`, `POST /api/tasks/:id/verify`
- Memory: `GET /api/memory/search?q=&scope=`, `POST /api/memory`, knowledge propose/review
- Approvals: `GET /api/approvals`, `POST /api/approvals/:id/decide`
- Usage: `GET /api/usage/summary`

WebSocket `/ws`: klien subscribe room; server mendorong StreamEvent: `message.created`, `message.delta` (streaming token), `agent.status`, `task.updated`, `approval.requested`, `memory.written`, `routing.decided`, `presence`. Klien mengirim `room.subscribe`, `room.typing` (manusia), `message.send` (alternatif REST).

## 8. Klien

### Web SPA (dipakai juga Electron & Capacitor)
Mengikuti Design Brief (`research/bedah-design-skills.md`): workspace Command 3 kolom — sidebar rooms+agents (264px), chat tengah, panel kanan agent/tugas/memori (320–360px); ⌘K command palette; task board; memory browser; settings (agents, vault, budget). Kontrak chat AI ui-craft: pixel pertama <400ms, caret streaming, tool trace inline, Retry/Regenerate/Continue terpisah, jejak aktivitas agent 2px. Dark/light dari token semantik. Mobile: tab bar ≤5, panel jadi bottom sheet.

### Electron (Windows .exe + Linux) — digantikan Tauri, lihat §14
Main process menjalankan engine sebagai sidecar (proses Node terpisah) pada port lokal acak + token; renderer = SPA. Menu bar penuh, shortcut standar, tray opsional. Build: electron-builder (NSIS untuk Windows di pc-build; AppImage + deb untuk Linux). Tetap dipertahankan berdampingan sampai shell Tauri terverifikasi penuh.

### Capacitor (Android .apk)
SPA yang sama; layar koneksi pertama: alamat engine + token (disimpan di secure storage). Notifikasi approval via polling/WS. Build Gradle di pc-build (JDK 17 + Android SDK 34).

## 9. Keamanan

- Engine bind `127.0.0.1` secara default; akses LAN/internet hanya bila diaktifkan + token wajib.
- Token per klien/agent, hash-only, scope irisan (MuseLink). Revoke instan.
- Vault AES-256-GCM; passphrase tidak disimpan.
- Approval out-of-band untuk aksi berisiko: kartu pratinjau konsekuensi, PIN opsional, shrink-only (approval hanya bisa mempersempit, tidak memperluas).
- Permission 5 level per agent ditegakkan runtime (talk-only → full) ala agent-groupchat; kemampuan yang tak bisa ditegakkan ditampilkan grey-out, bukan disembunyikan.
- Held actions berbasis provenance: konten dari agent/tool tidak pernah menjadi instruksi sistem (taint, HydraOps).
- Hapus agent = hapus partisi sesi + rahasia terkait (pelajaran muse-desk).

## 10. Urutan bangun

1. **Core + server**: skema DB, hub, router deterministik, brain openai-compat+mock, tasks/handoff, memory FTS, budget, approvals, REST+WS, tes unit+integrasi.
2. **Web UI**: shell 3 kolom, chat streaming, agents, tasks, memory, settings; verifikasi E2E Playwright + cek visual.
3. **Brain tambahan**: anthropic, gemini, cli; judge LLM; reflection.
4. **Desktop**: Electron shell + sidecar; build Linux (AppImage/deb), build Windows .exe di pc-build; verifikasi instalasi.
5. **Android**: Capacitor + layar koneksi; build APK di pc-build; uji di emulator MuMu.
6. **Rilis**: repo GitHub (MIT), halaman unduhan, README + panduan.

Fase 2 (setelah rilis awal): adapter muse-session, A2A eksternal penuh, embedding semantik, relay mobile E2EE, Race/Split worktree.

## 11. Lisensi & atribusi

Kode AstaMesh ditulis clean-room. Pola dari repo MIT/Apache diadopsi dengan atribusi di `NOTICE.md`. Repo AGPL (agentes-chat, bitdance-agenthub): hanya pola yang ditiru, tidak ada kode disalin. AstaMesh dirilis MIT.

## 12. SaaS multi-user (v0.2.0, 2026-12-14)

AstaMesh menjadi SaaS: siapa pun bisa mendaftar dengan emailnya sendiri dan mendapat workspace pribadi. Domain publik: **https://mesh.astastore.id** (astamesh.astastore.id tetap alias).

- **Akun & sesi:** `users` (email unik lowercase, password scrypt), `sessions` (token `ams_…` 32 byte, tersimpan SHA-256, kedaluwarsa 30 hari, `active_workspace_id`). Rate limit login/register 10 gagal/15 menit per IP+email.
- **Verifikasi email & reset kata sandi:** `users.email_verified_at` (user lama ter-backfill sekali saat migrasi; akun belum terverifikasi tetap bisa memakai aplikasi, UI menampilkan banner + kirim ulang maks 3 email/jam). `email_tokens` menyimpan hash SHA-256 token acak 32 byte (verify 48 jam, reset 1 jam; token baru membatalkan yang lama; sekali pakai). Reset mencabut semua sesi. Forgot selalu membalas 200 agar tidak membocorkan pendaftaran. Mailer (`mailer.ts`, nodemailer): semua email dicatat di `mail_outbox`; SMTP aktif bila `ASTAMESH_SMTP_HOST` diset (port/secure/user/pass + `ASTAMESH_MAIL_FROM`, `ASTAMESH_PUBLIC_URL` untuk tautan), tanpa SMTP mode outbox + tautan di log; kegagalan kirim dicatat di `outbox.error`, tidak menggagalkan request.
- **Turnstile:** form daftar/masuk/lupa kata sandi dilindungi Cloudflare Turnstile bila `ASTAMESH_TURNSTILE_SECRET` + `ASTAMESH_TURNSTILE_SITE_KEY` diset. SPA mengambil site key dari `GET /api/auth/config` (secret tidak pernah dikirim); server memverifikasi via siteverify (timeout 5 dtk, fail-closed 400). Tanpa secret verifikasi dilewati (dev/sidecar); login passphrase legacy tidak memerlukan Turnstile.
- **Workspace (tenant):** `workspaces` + `workspace_members` (owner/member). Semua entitas (agents, rooms, tasks, handoffs, memory, knowledge, approvals, usage, quota, api_tokens) membawa `workspace_id`; handle agent unik per workspace. Setiap user punya agent `kind='human'` di tiap workspace tempat ia member.
- **Scoping:** semua route dan event WS terikat workspace aktif sesi; akses lintas workspace membalas 404. Scope memori `/global` berarti global di dalam workspace. Handoff lintas workspace ditolak. Approval hanya diputuskan owner workspace.
- **Bootstrap & migrasi:** DB lama diadopsi ke workspace "ASTA" milik owner (`ASTAMESH_OWNER_EMAIL`, default dimasamirul1899@gmail.com; password = passphrase engine lama). Login `{passphrase}` lama tetap bekerja sebagai sesi owner. Workspace baru (register/buat baru) di-seed trio mock Planner/Builder/Reviewer + room "Ruang Uji".
- **API auth:** `POST /api/auth/register|login|logout`, `GET|PATCH /api/auth/me`, `POST /api/auth/switch-workspace|change-password`, `GET /api/auth/config`, `POST /api/auth/verify|resend-verification|forgot|reset`, `POST /api/workspaces`, `PATCH /api/workspaces/:id`, `GET|POST /api/workspaces/:id/members` (owner; undang user terdaftar via email). Payload auth menyertakan `user.emailVerified`.
- **Login Google (OAuth 2.0 + PKCE, env-gated):** aktif bila `ASTAMESH_GOOGLE_CLIENT_ID`, `ASTAMESH_GOOGLE_CLIENT_SECRET`, dan `ASTAMESH_PUBLIC_URL` terisi; tanpa env lengkap tombol tidak tampil dan `GET /api/auth/config` membalas `googleLogin:false`. Redirect URI yang harus didaftarkan di Google Cloud Console persis `<ASTAMESH_PUBLIC_URL>/api/auth/google/callback` (mis. `https://mesh.astastore.id/api/auth/google/callback`). Alur: `GET /api/auth/google/start` (state anti-CSRF server-side TTL 10 menit + PKCE S256) → callback menukar code, mengambil userinfo, mensyaratkan `email_verified`. User dicari via `users.google_sub` (unik, nullable), lalu email (ditautkan + ditandai terverifikasi), atau dibuat baru (workspace pribadi + "Ruang Kerja", kata sandi acak tak terpakai). Sesi `ams_…` dikembalikan lewat fragment `#token=…` (tidak tercatat di log server), SPA menyimpannya lalu membersihkan URL; kegagalan redirect `?auth_error=google` dengan pesan generik. Client secret tidak pernah dikirim ke client/log.
- **Belum:** hapus member, billing/kuota berbayar, ganti email.

## 13. Perangkat & Remote (2026-12-14)

Akun user tersinkron antar perangkat: perangkat (PC/HP) yang terhubung ke akun bisa di-remote dari klien mana pun yang login ke akun yang sama, selama perangkat menyala.

- **Arsitektur relay (seperti Tailscale):** device agent di perangkat menghubung **keluar** ke engine lewat WebSocket `GET /ws/device` (auth device token via header `Authorization: Bearer` atau `?token=`). Engine tidak pernah membuka koneksi masuk ke perangkat, jadi tidak perlu port forwarding/IP publik dan bekerja di belakang NAT. Engine meneruskan perintah ke perangkat lewat koneksi WS yang sudah terbuka; output mengalir balik sebagai event.
- **Registri & pairing:** tabel `devices` (user_id, name, platform, token_hash SHA-256, capabilities_json, auto_approve, last_seen_at, revoked_at) + `device_pairings` (kode 8 karakter tanpa karakter ambigu, hash-only, berlaku 10 menit, sekali pakai). Alur: sesi user `POST /api/devices/pairing` → kode; device agent `POST /api/devices/pair {code,name,platform}` (tanpa sesi, rate-limit per IP) → device + token `amd_…` ditampilkan sekali. `GET /api/devices` (status online dari koneksi WS aktif), `PATCH /api/devices/:id` (nama/autoApprove), `DELETE /api/devices/:id` (cabut: token mati + WS diputus seketika).
- **Kanal perangkat:** perangkat mengirim `hello {platform, capabilities}` + `heartbeat` tiap 20 detik; engine mengirim `exec {requestId, command, cwd?, timeoutMs}` dan `cancel {requestId}`; perangkat membalas `exec_output {requestId, stream, data}` + `exec_done {requestId, exitCode, error?}`. Output dibatasi 200 KB per request (kelebihan ditandai `truncated`), timeout default 120 detik maks 600 detik (engine menegakkan timeout + mengirim cancel). Kehadiran disiarkan ke sesi pemilik sebagai event WS user `device.presence`; output sebagai `device.exec.output`; perubahan status sebagai `device.exec.updated` (hanya ke sesi user pemilik, tidak lintas user/workspace).
- **Exec & audit:** `POST /api/devices/:id/exec` (sesi pemilik, perangkat harus online kecuali antre persetujuan), `GET .../exec` riwayat, `GET .../exec/:requestId`, `POST .../approve|reject|cancel`. Setiap eksekusi tercatat di `device_exec_log` (command, cwd, status, exit_code, output terpotong 200 KB, waktu mulai/selesai) — audit penuh siapa menjalankan apa di perangkat mana.
- **Persetujuan:** perintah destruktif (pola: `rm -rf` root/home, `format`, `mkfs`, `dd of=/dev/`, `shutdown`/`reboot`, `del /s`, `Remove-Item -Recurse` root, tulis langsung ke disk) **selalu** berhenti di `pending_approval` dan hanya jalan setelah pemilik menyetujui di UI; tolak = tidak dijalankan. Setting per perangkat `autoApprove` (default true): bila dimatikan, semua perintah menunggu persetujuan. Deteksi pola adalah pagar pengaman, bukan sandbox — perintah berjalan dengan hak user yang menjalankan agent.
- **Device agent (`apps/device-agent`):** program Node kecil (`agent.mjs`, dependensi hanya `ws`): pairing pertama `--engine <url> --pair <kode>`, token disimpan di `~/.astamesh-device.json` (0600) dan tidak pernah dicetak; daemon WS dengan heartbeat, eksekusi via shell platform (`cmd.exe`/`/bin/sh`), streaming output, hormati cancel+timeout, reconnect backoff 1→30 detik, berhenti sendiri bila dicabut (close 4003). README memuat cara startup Windows (Task Scheduler) + Linux (systemd user).
- **Batasan:** remote **perintah/agent**, bukan streaming layar — tidak ada tangkapan layar, mouse, atau keyboard. Perangkat offline tidak bisa menerima perintah baru (kecuali antre persetujuan destruktif). Satu koneksi aktif per perangkat (koneksi baru menggantikan yang lama).

## 14. Desktop Tauri 2 / Rust (v0.6.0, 2026-12-14)

Shell desktop ditulis ulang dari Electron ke **Tauri 2 (Rust)** di `apps/desktop-tauri`, berdampingan dengan `apps/desktop` (Electron) sampai Tauri terverifikasi sebagai pengganti penuh. Android tidak berubah (Capacitor).

- **Alasan:** installer Electron ~111 MB karena membundel Chromium + Node; Tauri memakai webview sistem (WebView2 di Windows, WebKitGTK di Linux) sehingga shell Rust hanya beberapa MB. Sisa ukuran installer Tauri praktis adalah sidecar engine (runtime Node terpin ±120 MB belum terkompresi + dist server) — hanya terasa di mode engine lokal; shell-nya sendiri jauh lebih ramping dan jejak RAM-nya kecil.
- **UI:** build `apps/web` yang sama (`frontendDist` → `apps/web/dist`, `beforeBuildCommand` menjalankan build web dengan `VITE_ENGINE_URL=https://mesh.astastore.id`). Web mengenali shell Tauri (`__TAURI_INTERNALS__`) seperti shell native: engine bawaan mesh, kolom alamat engine tampil, URL engine lokal tidak dimigrasi ke origin webview.
- **Mode engine (tray: "Engine lokal"):** default **jarak jauh** `https://mesh.astastore.id`. Mode **lokal** menjalankan engine sebagai sidecar Tauri (`externalBin` `astamesh-node`: Node v24.11.1 terpin + `server/dist` + prod `node_modules` + `@astamesh/core`, disiapkan `scripts/prepare-sidecar.mjs`): Rust memilih port bebas, menyuntikkan `PORT`, `ASTAMESH_DB` (app data dir), `ASTAMESH_PASSPHRASE` (berkas 0600 di app data dir), `ASTAMESH_WEB_DIST`, lalu health-check `GET /api/health` maks 30 detik. URL engine disuntikkan ke webview via initialization script ke `localStorage` `astamesh.connection` (token sesi dipertahankan). Bila sidecar gagal sehat, aplikasi **jatuh ke engine jarak jauh** dengan dialog jujur. Pilihan mode persisten di `settings.json` (app config dir); sidecar dimatikan saat aplikasi keluar.
- **Shell:** jendela utama 1440×900 (min 900×600), single-instance (klik kedua memfokuskan jendela), tray icon (Buka AstaMesh / Engine lokal / Keluar; tutup jendela = sembunyi ke tray), tautan eksternal dibuka di browser sistem, navigasi OAuth Google diizinkan di jendela dan token callback (`#token=ams_…` di origin mesh) diambil alih shell lalu disuntikkan ke UI bundel. Perintah Tauri `get_engine_info`/`set_engine_mode_command` diekspos untuk UI masa depan.
- **Build:** Windows NSIS di pc-build (Rust stable MSVC + WebView2 `downloadBootstrapper` agar installer kecil); Linux AppImage + deb (butuh `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev` saat build; deb mendeklarasikan dependensi runtime-nya).
- **Streaming layar (catatan jujur):** Electron punya `desktopCapturer`; **Tauri/WebView2 tidak punya padanannya** (`getDisplayMedia` di WebView2 terbatas/tidak andal untuk capture desktop penuh). Fitur streaming layar (§ rencana `docs/SCREEN-STREAMING-PLAN.md`) di shell Tauri akan membutuhkan plugin/native Rust untuk capture (DXGI di Windows, PipeWire/X11 di Linux) — ini pekerjaan lanjutan yang direncanakan, bukan penghalang rilis shell ini. Jalur WebRTC + signaling lewat engine tidak berubah.

## 15. Unduhan aplikasi dari dashboard (2026-12-14)

Engine menyajikan installer aplikasi (Windows/Linux/Android) langsung dari dashboard web, tanpa bergantung halaman rilis eksternal.

- **Sumber data:** direktori `<dbDir>/downloads/` (di VPS: `/srv/astamesh/data/downloads/`, bisa ditimpa env `ASTAMESH_DOWNLOADS_DIR`) berisi file artefak + `manifest.json`:

  ```json
  {
    "version": "0.7.0",
    "files": [
      { "platform": "windows", "label": "Windows", "file": "AstaMesh-0.7.0-tauri-setup.exe" },
      { "platform": "linux-appimage", "label": "Linux", "file": "AstaMesh-0.7.0-tauri-x86_64.AppImage" },
      { "platform": "linux-deb", "label": "Linux (.deb)", "file": "AstaMesh-0.7.0-tauri-amd64.deb" },
      { "platform": "android", "label": "Android", "file": "AstaMesh-0.7.0-debug.apk" }
    ]
  }
  ```

  Platform yang dikenal: `windows`, `linux-appimage`, `linux-deb`, `android`. Kolom `size` opsional — engine selalu melaporkan ukuran nyata dari filesystem dan melewati entri yang file-nya tidak ada.
- **Endpoint:** `GET /api/downloads` (publik, tanpa auth; manifest hilang/rusak → `{ "version": null, "files": [] }`) dan `GET /downloads/:file` yang **hanya** menyajikan nama file persis dari manifest (whitelist; selain itu 404, traversal ditolak), dengan `Content-Disposition: attachment` dan dukungan Range (206) untuk unduhan yang bisa dilanjutkan. Manifest dibaca ulang per permintaan — rilis baru tampil tanpa restart engine.
- **UI:** bagian "Unduh Aplikasi" di sidebar web (di atas footer pengguna; mode rail ikon menjadi ikon saja) dan tautan ringkas di bawah form layar masuk. Keduanya hilang bila manifest kosong. Linux menonjolkan AppImage, .deb sebagai tautan sekunder.
- **Cara mengunggah artefak (parent/operator):** salin file rilis + `manifest.json` ke direktori unduhan VPS, contoh:

  ```bash
  ssh vps-produksi 'mkdir -p /srv/astamesh/data/downloads'
  tar --no-same-owner -czf /tmp/astamesh-downloads.tar.gz -C release-artifacts \
    AstaMesh-0.7.0-tauri-setup.exe AstaMesh-0.7.0-tauri-x86_64.AppImage \
    AstaMesh-0.7.0-tauri-amd64.deb AstaMesh-0.7.0-debug.apk manifest.json
  ssh vps-produksi 'cat > /tmp/astamesh-downloads.tar.gz' < /tmp/astamesh-downloads.tar.gz
  ssh vps-produksi 'tar -xzf /tmp/astamesh-downloads.tar.gz -C /srv/astamesh/data/downloads && curl -s http://127.0.0.1:8787/api/downloads'
  ```

  Tidak perlu restart pm2. Hapus file rilis lama dari direktori yang sama agar tidak menumpuk.
