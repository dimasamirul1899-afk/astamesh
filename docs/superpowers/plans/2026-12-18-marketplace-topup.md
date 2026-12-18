# Marketplace Skill dan Topup ASTAC Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Marketplace skill lintas pengguna dan topup QRIS dengan pembukuan ASTAC yang aman terhadap replay/restart.

**Architecture:** Modul commerce baru memakai Db async yang ada, jurnal transaksi persisten, dan worker retry ber-lease. Marketplace memakai saldo bot; wallet mesh hanya menerima SETTLED dan merge satu kali. UI memakai View/ApiClient dan token gaya yang ada.

**Tech Stack:** TypeScript, Fastify 5, node:sqlite, PostgreSQL 16, React 19, Vitest, Playwright untuk bukti lokal.

**Spec:** `docs/superpowers/specs/2026-12-18-marketplace-topup-design.md` (disetujui owner).

## Global Constraints

- Kerja hanya di `C:\Users\TEKNOS\Documents\ASTA\astamesh-codex`, branch `marketplace-v020` dari v0.18.1.
- Jangan ubah `apps/server/src/tools.ts`, `apps/server/src/brains/astac-free.ts`, atau `apps/web/src/components/AgentDetail.tsx`.
- Jangan mengubah kontrak bot atau debit token Model A; fee platform 0%.
- Migrasi PostgreSQL `0006_marketplace_topup.sql`; tidak ada 0005 placeholder.
- Tidak merge/deploy/bump versi. Commit Bahasa Indonesia dengan path eksplisit, pulihkan package-lock.json dan apps/web/tsconfig.tsbuildinfo sebelum commit.
- UI Bahasa Indonesia, Plus Jakarta Sans/token existing, Lucide tanpa emoji. Tidak ada dependency baru.
- Secret dibaca dari file/env pola astac-bot, tidak dicetak/di-commit.

## Review Focus

- Timeout setelah efek bot: ulang ID yang sama, jangan refund sale yang mungkin sukses (Task 2).
- Callback mendahului create response atau datang setelah expired: SETTLED tidak mundur dan kredit sekali (Task 3).
- Dua worker/dua klik: lease + constraint database mencegah dua efek dan dua sales_count (Tasks 1–3).
- Merge satu kali dengan settlement terlambat: hanya kurangi snapshot, tampilkan sisa rekonsiliasi (Task 3).
- Instalasi lintas pemilik, dokumen Unicode dan UI polling unmount: otorisasi benar, truncation jujur, cleanup (Tasks 2,4).

## Task 1: Skema, klien bot commerce, dan stub kontrak

**Files:** Create `apps/server/src/commerce-bot.ts`, `apps/server/src/commerce-schema.ts`, `apps/server/migrations/pg/0006_marketplace_topup.sql`, `apps/server/test/fixtures/commerce-bot.ts`, `apps/server/test/commerce-foundation.test.ts`; modify `apps/server/src/db.ts` untuk memanggil migrasi SQLite saja.

**Interfaces:** Export `CommerceBot` constructor `(opts: AstacBotOptions = {})`; methods `debitAstac({tg,request_id,amount_astac,ref?})`, `credit({tg,request_id,amount_astac,reason,ref?})`, `merge({tg,mesh_user_id,request_id,amount_astac})`, `createTopup({mesh_user_id,amount_rp,request_id})`, `topupStatus(invoiceId)`. Typed responses follow bot JSON snake_case. `CommerceBotError` has `code`, `retryable`, `status`; ambiguous transport/malformed/5xx is retryable, known business rejection is definitive. Export shared `CommerceError(status, code, message)` for user errors and `safeAmount(value,min)` validation if useful. Export `migrateCommerce(db: Db): Promise<void>` for SQLite.

Persist tables and metadata exactly described in approved spec, with defaults allowing later services to insert minimally. Define schema field names in exported interfaces or report for subsequent tasks. Purchases stage `debit|sale|refund|done`; wallets merge_status `none|pending|merged|error`; topup requests status `pending|completed|failed`. Store monetary sums in safe JS integer range, SQL CHECKs, FK, unique ref/txid and pending+completed purchase partial index. Lease fields support CAS across workers; no generic framework beyond needed helpers.

Stub export `startCommerceBotStub()` returns `{baseUrl, secretFile, state, close}`; random temporary secret file never printed. State provides per-tg balances/active flag, call/effect counters, replay maps, deterministic credit rejection, one-shot transport failure after effect, create 502, invoice settlement control, merged amounts. Contract URLs/headers exact as brief. Stub close removes only its own temporary files and closes sockets.

- [ ] RED: foundation tests assert all tables/checks/indexes and duplicate completed purchase rejection; bot debit replay `balance_after` identical, amount100 effect once; insufficient no mutation; create502 retry same ID; merge repeated ID and already_merged semantics. Run `npx vitest run test/commerce-foundation.test.ts` in apps/server; record expected missing module/schema failure.
- [ ] Implement schema/client/stub with no existing token client modifications. Test malformed/5xx classified ambiguous and business errors retained, invalid success amount not accepted.
- [ ] GREEN: focused tests, core build then server typecheck; record exact counts.
- [ ] Commit explicit files: `feat: siapkan skema dan kontrak transaksi ASTAC`.

## Task 2: Marketplace backend dan pemasangan skill

**Files:** Create `apps/server/src/marketplace.ts`, `apps/server/src/marketplace-routes.ts`, `apps/server/test/marketplace.test.ts`; modify `apps/server/src/app.ts`, `apps/server/src/routes.ts` for integration only. Foundation files may be amended if test demonstrates a necessary correction.

**Interfaces:** `MarketplaceService(db: Db, astac: AstacService, opts?: AstacServiceOptions)` constructs CommerceBot with opts; `start():void`, `stop():Promise<void>`, `retryOnce():Promise<void>`, `createListing(userId,input)`, `listListings(userId, pagination?)`, `getListing(userId,id)`, `my(userId)`, `buy(userId,id)`, `unlist(userId,id)`, `remove(id)`, `install(userId,workspaceId,purchaseId,agentId)` async. `registerMarketplaceRoutes(app,{marketplace,sessionOnly,ownerOnly,internalGuard,hub})`; adapt guard types to Fastify without any. app/BuiltApp exposes marketplace and shares astac options, close awaits worker shutdown before db close. Route response objects use snake_case database fields; return `{listings}`, `{listing}`, `{purchase}`, `{listings,purchases}`, `{agent,truncated,original_length,installed_length}` as relevant.

- [ ] RED: actual HTTP stub + buildApp integration tests: price99, >262144 UTF8 bytes, filename non-md, missing session; purchase success100 buyer -100 seller+100 sales_count1; insufficient sale0; definite sale rejection refund once; concurrent buys share pending, completed duplicate409; timeout after sale effect replay no refund; restart at pending resumes snapshot; install includes content and refuses чужой agent; truncation20k, unlist/removal behavior. Run focused test and capture failures before code.
- [ ] Implement JSON upload validated with Zod and byte count, preview10 lines without full content leakage, global active catalog with capped pagination, seller actions/internal takedown. Internal new endpoints guard at onRequest validates loopback/secret and JSON and returns exact403 forbidden; reuse helper across later wallet routes, keep old internalOnly unchanged.
- [ ] Implement persist-before-call debit→sale/refund state machine, CAS leases with token-guarded writes, retryable pending, immutable tg/price, unique ownership. Do not refund timeout/5xx. sales_count increment in same transaction as one completed transition. No network in DB tx. Safe shutdown drains worker.
- [ ] Implement purchase ownership + active workspace owner + own non-human agent guards; deterministic skill ID, max10 docs, truncate20k without broken surrogate, update only skills in existing card and announce via hub. Existing shared prompt handles injection.
- [ ] GREEN focused tests and server typecheck; commit `feat: tambahkan marketplace dan pemasangan skill`.

## Task 3: Wallet, topup, callback, dan merge

**Files:** Create `apps/server/src/wallet.ts`, `apps/server/src/wallet-routes.ts`, `apps/server/test/wallet.test.ts`; modify `app.ts`/`routes.ts` integration and necessary schema/stub fixes.

**Interfaces:** `WalletService(db:Db, astac:AstacService, opts?:AstacServiceOptions)`; `start():void`, `stop():Promise<void>`, `retryOnce():Promise<void>`, `getWallet(userId)`, `createTopup(userId,{amount_rp,request_id?})`, `topupStatus(userId,invoiceId)`, `listTopups(userId,pagination?)`, `settle(payload)`, `merge(userId)` async. `registerWalletRoutes(app,{wallet,sessionOnly,internalGuard})`. Expose wallet on BuiltApp, register in existing routes after guards. Response `{wallet: {balance_astac,frozen,merge_status,merge_error_code,...}, link: {status,...}, bot_balance: number|null, bot_balance_checked_at}`; topup create/status `{invoice: snake_case fields including qr_string,qr_image_url,expires_at,request_id}`, history `{invoices}`; merge returns wallet/status. Document final exported response types for UI.

- [ ] RED tests using real stub: create replay same key/same amount; mismatch409; min1999 rejected; 502 retry ID stable; duplicate mesh settlement delta once, bot zero wallet credit; callback before create response preserves settled; conflicting callback rejects; expired no credit; invalid safe integer rejects; status ownership isolation.
- [ ] Implement persistent create journal, scoped client idempotency key, immutable payload, worker retry, per-user wallet row locking order shared by create/merge/settle to serialize races. Never credit create response. Validate status SETTLED and reuse settlement transaction; pending polling errors keep status. Enforce monotonic final settlement and ledger unique ref.
- [ ] RED merge tests: frozen observed during request then zero; zero wallet merges; already_merged matching snapshot zero without second credit; rejection unfreezes; timeout retry snapshot stable; pending invoice defers; delayed mesh callback preserves post-snapshot remainder; two service instances; unlink/relink preserves one-time merged state; malformed/mismatched already_merged does not erase balance.
- [ ] Implement snapshot subtraction and ledger atomically, stable merge-userId and tg; block create while pending unresolved merge, defer initial merge while known invoice/request pending. Hook after successful link verify/provision/status preserving their existing response/errors; best-effort merge errors recorded without affecting Model A. Worker retries when link becomes active. Wallet GET shows stale/unavailable balance honestly and reconciliation remainder.
- [ ] GREEN focused wallet/marketplace/foundation and server typecheck; commit `feat: tambahkan topup QRIS dan penggabungan wallet`.

## Task 4: Halaman Marketplace Skill dan Topup ASTAC

**Files:** Create `apps/web/src/components/MarketplaceView.tsx`, `TopupView.tsx`, `apps/web/test/marketplace.test.tsx`, `topup.test.tsx`; modify `apps/web/src/lib/api.ts`, `types.ts`, `store.tsx`, `apps/web/src/App.tsx`, `components/Sidebar.tsx`. Add focused helper files for polling/upload mapping only if needed; do not touch AgentDetail.

**Interfaces:** ApiClient methods mirror Task2/3 routes; exported UI domain types accurately map snake_case responses. View union extends `'marketplace'|'topup'`. Components use useStore/client and existing UI primitives/Lucide, no new packages.

- [ ] RED tests pin upload min100 and262144 bytes, preview body omission, confirm price+bot balance, install truncation message; topup presets2000/5000/10000/25000, request ID stable across retry, polling5s cleanup/terminal stop, safe QR URL, unavailable balance not0, merge residual message. Use existing web test patterns; assert behavior rather than source-text snapshots.
- [ ] Build catalog+preview+confirmation, seller form, Skill Saya list/purchases/install agent picker; Indonesian errors and pending/refund states, reload transaction state until terminal, all requests catch errors.
- [ ] Build separate mesh/bot balances, amount input/presets, QR image plus copy string+reload image, countdown, serial5s status polling until terminal, topup history, manual merge, required SETTLED text, blocked merge/pending/reconciliation messages. Keep page usable on mobile and keyboard.
- [ ] GREEN web suite + build/typecheck; restore tsbuildinfo. Commit `feat: tampilkan marketplace skill dan topup ASTAC`.

## Task 5: Pembuktian E2E, regresi, dan laporan

**Files:** Create `apps/server/test/marketplace-e2e.test.ts` and reusable local harness under `apps/server/scripts/marketplace-demo.ts` if needed; evidence `docs/superpowers/reports/2026-12-18-marketplace-topup.md` and screenshots in adjacent assets directory. Only edit unrelated baseline test/config files when a reproduced environment defect prevents requested checks and record exact rationale.

**Interfaces:** Built server main.js port8787, temporary ASTAMESH_DB/PASSPHRASE/secret, stub bot; local provider asserts actual system prompt includes marker before responding. No secrets or tokens in report/screenshots.

- [ ] Add/run E2E: A/B registered and stub-linked; A uploads100; B buys, installs own agent, message traverses real provider brain to local SSE stub that checks skill prompt; C unlinked topup SETTLED receives100000 once. Test assertion must prove prompt marker, reply, owner boundaries and balances, not merely scripted mock reply.
- [ ] Run core, server SQLite, web suites with exact counts; root build and git diff check. Preserve first failure results and focused F01 rerun evidence if applicable. Run PG16 check if runtime available; otherwise clearly mark unverified.
- [ ] Start built server8787 against temporary data, browser check pages, save Marketplace+Topup screenshots. Verify no overflow/main actions, then stop only owned processes.
- [ ] Whole-branch independent review; fix material findings with tests. Restore lockfile/tsbuildinfo, check forbidden file diff empty, commit explicit paths and push `origin marketplace-v020`.
- [ ] Report stages, tests counts, changed files, last commit and push, screenshot links, money-real SETTLED/model-live/PG/deployment limitations truthfully. No message to Malika; owner forwards report.

## Pelaksanaan

Owner telah menyetujui desain dan secara eksplisit meminta lanjut rencana TDD **dan implementasi**. Tidak ada gerbang persetujuan tambahan. Metode: subagent-driven berurutan dengan review tiap task dan review seluruh branch; controller menjalankan baseline, integrasi, serta verifikasi akhir. Ledger lokal menyimpan RED/GREEN, keputusan, commit, dan hasil review.
