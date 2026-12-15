# Muse Server Proxy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep Muse login local and cookies encrypted on the server, provide an automatic server-only proxy, and close the audited access/transport defects.

**Architecture:** Separate managed server networking from native login networking. Centralize authorization for host-level brain capabilities and secret resolution, reuse the Muse session manager and existing vault, and adapt authenticated SOCKS upstreams through a loopback browser relay.

**Tech Stack:** TypeScript, Node.js, Fastify, SQLite, Playwright, React, Vitest; existing Tauri/Android native login bridges.

**Spec:** `docs/superpowers/specs/2026-12-15-muse-server-proxy-and-bug-audit-design.md` (approved by user on 2026-12-15).

## Global Constraints

- Login stays in the local native browser; only cookies are uploaded by default.
- `ASTAMESH_MUSE_SERVER_PROXY` is operator-only; never return its credentials to any client.
- Managed mode is `server-proxy`, label `Proxy server Muse`; native instruction is `{mode:'direct',proxy:null}`.
- Preserve old direct/VPN/private proxy choices; no silent direct fallback.
- Real credentials must not appear in tracked files, fixtures, API responses or logs.
- Use existing dependency versions/lockfile. Do not alter system/global proxy settings.
- No production deployment claim without VPS and real-session verification.

## Review Focus

- Legacy agent configurations must obey the same runtime authorization as new API requests (Task 1).
- Missing/invalid server proxy after an account was created must fail closed, but local login remains usable (Task 2).
- A proxy closing during handshake or browser shutdown must not leave promises/sockets pending (Tasks 3 and 4).
- An existing explicit network choice must survive server proxy configuration changes (Task 2).
- Cookie migration must be idempotent and remove the old global secret only after encrypted replacement exists (Task 1).

## File Structure

- `apps/server/src/brain-policy.ts`: host capability and API-secret authorization shared by routes and factory.
- `apps/server/src/brains/index.ts`, `routes.ts`: enforce policy at creation/edit/runtime.
- `apps/server/src/muse-accounts.ts`: internal cookie scope and managed execution networking.
- `packages/core/src/{types,schemas}.ts`, `apps/web/src/lib/{types,api}.ts`: shared managed mode/config contract.
- `apps/web/src/components/BrainAccounts.tsx`: network labels and one-click managed selection.
- `apps/server/src/muse-proxy.ts`: parsing, CONNECT lifecycle, browser relay adapter.
- `apps/server/src/muse-remote-login.ts`, `ws.ts`, `app.ts`: awaited remote browser shutdown.
- `deploy/nginx-astamesh.conf`, `docs/MUSE-SERVER-PROXY.md`: bounded profile upload and deployment instructions.

### Task 1: Isolate host capabilities and internal cookies

**Files:** create `apps/server/src/brain-policy.ts`, `apps/server/test/brain-policy.test.ts`; modify `brains/index.ts`, `routes.ts`, `muse-accounts.ts`; test existing agent, Gemini and cookie suites.

**Interfaces:** `brainConfigPolicyError(db: Db, userId: string | null, brainType: string, cfg: Record<string, unknown>): string | null`; `resolveBrainApiKey(db: Db, vault: Vault, agent: Agent): string | undefined`. Operator identity uses existing `isEngineOwnerUser`. Cookie namespace is `muse-cookies`, existing secret name is retained for migration.

- [ ] Write policy tests using in-memory database and dummy vault values: non-owner generic CLI denied; tenant Gemini command/extraArgs denied; operator CLI allowed; legacy factory denied; tenant key resolves only own agent secret; internal/global secrets cannot be selected; operator `api_key` compatibility survives.
- [ ] Write cookie migration test asserting old global value moves to encrypted `muse-cookies` scope and migration is idempotent.
- [ ] Run `npm run test -w @astamesh/server -- test/brain-policy.test.ts`; expect failing authorization/migration assertions.
- [ ] Implement helpers, use them at create/update and factory entry, move all Muse cookie vault calls to internal namespace, migrate owned account rows transactionally at manager startup. Preserve ordinary Gemini account/model use.
- [ ] Run policy plus existing agent-edit, SaaS, Gemini and cookie suites; expect all tests pass.
- [ ] Commit scoped changes with message `fix: isolate tenant brain capabilities and Muse cookies`.

### Task 2: Managed Muse server proxy with local login

**Files:** modify `muse-proxy.ts`, `muse-accounts.ts`, `routes.ts`, core/web contracts, `BrainAccounts.tsx`; extend `apps/server/test/muse-proxy.test.ts`; add web rendering test for managed network labels.

**Interfaces:** export `parseServerProxyEnv(env?: NodeJS.ProcessEnv): DefaultProxyParse`; use source `server`; account mode `server-proxy`; config booleans `hasServerProxy`, `serverProxyInvalid`; native reply includes `serverManaged: true`, `mode: 'direct'`, `proxy: null`.

- [ ] Add fixture tests: new non-owner gets managed mode, owner too, personal default wins, existing direct remains direct, manual slot remains VPN; native reply contains no managed host/username/password; account listing shows managed mode; explicit managed mode with missing/invalid configuration fails; managed HTTP request traverses fixture proxy.
- [ ] Run targeted proxy suite; expect new managed assertions fail.
- [ ] Implement parse helper without exposing secrets, mode validation/serialization, precedence and resolution, native separation, one-click switch, login/execution labels. Keep session-import verification and cookie mode.
- [ ] Run core schemas, proxy/browser/session-import tests and web tests; expect all pass.
- [ ] Commit `feat: add server-only Muse proxy with local login`.

### Task 3: Proxy transport and authenticated SOCKS browser adapter

**Files:** modify `apps/server/src/muse-proxy.ts`, `muse-accounts.ts`; create `apps/server/test/proxy-transport.test.ts`; extend proxy browser suite.

**Interfaces:** `openBrowserProxy(proxy: ResolvedProxy): Promise<{ proxyOption: ReturnType<typeof playwrightProxy>; close(): Promise<void> }>`; HTTP returns direct Playwright proxy options, authenticated SOCKS uses loopback HTTP CONNECT/absolute-form relay. Browser callers own adapter lifetime.

- [ ] Tests assert HTTP port 80 parsing succeeds, malformed URLs fail; early EOF and non-200 CONNECT reject; partial header deadline rejects; tunnel bytes survive; relay closes active sockets and refuses wrong SOCKS auth without direct traffic.
- [ ] Add browser fixture test using authenticated SOCKS profile and verify upstream auth plus target page content.
- [ ] Run transport/proxy suites to see expected failures.
- [ ] Implement bounded CONNECT lifecycle with absolute deadline and cleanup; local HTTP relay uses `connectThroughProxy` for both CONNECT and absolute-form HTTP, listens only 127.0.0.1, caps header bytes/time and closes active sockets. Integrate adapter in `prepareNetwork`.
- [ ] Run transport and browser suites; expect passing navigation and failure cases.
- [ ] Commit `fix: make Muse proxy transport reliable across browser protocols`.

### Task 4: Browser discovery and awaited shutdown

**Files:** modify `muse-accounts.ts`, `muse-remote-login.ts`, `ws.ts`, `app.ts`; add `apps/server/test/muse-lifecycle.test.ts`.

**Interfaces:** preserve `findChromiumPath(env)`; extend with optional platform/home parameters only if needed for deterministic filesystem tests. `WsHub.close(): Promise<void>` waits remote sessions; app close awaits it before Muse/DB shutdown.

- [ ] Add discovery fixtures for Windows cache/system browser and explicit path priority; add delayed close fixture asserting app shutdown does not resolve until remote browser closes, including in-progress launch/cancel.
- [ ] Run lifecycle tests; expect discovery/order assertions fail.
- [ ] Implement platform-aware discovery; track pending remote launch/cleanup and await all on shutdown, including already-finishing sessions. Avoid deadlocks on cancellation.
- [ ] Run lifecycle and remote-login suites with Chrome; expect tests and teardown pass.
- [ ] Commit `fix: discover native browsers and await Muse shutdown`.

### Task 5: Deployment guidance and whole-project verification

**Files:** create `docs/MUSE-SERVER-PROXY.md`; update Nginx route-specific upload body limit; update spec approval state and plan checkboxes.

- [ ] Restore dependencies from lockfile; run core/server/web tests and build, capture failures and address root causes within approved scope.
- [ ] Document operator environment placeholder `http://USERNAME:PASSWORD@HOST:8443`, restart/rollback, new/old account behavior, native login vs server execution, HTTPS and cookie verification, and VPS smoke checks. No actual credential values.
- [ ] Set `client_max_body_size 80m` only for profile-sync route in both Nginx server blocks, retaining 10m elsewhere.
- [ ] Run available native checks; verify no managed secret reaches native payload. Report missing native toolchains honestly.
- [ ] Request a fresh whole-branch review, address material findings with failing-then-passing tests, and rerun affected checks.
- [ ] Commit final documentation/check results, integrate the verified branch into the user's checkout without discarding unrelated work. No remote push or deployment without a concrete server target/access.

## Execution ledger

The user approved implementation of the design. Execute inline under executing-plans without asking for the same approval again. Keep test evidence and deviations in the per-plan ignored progress ledger; use a fresh reviewer at the end.
