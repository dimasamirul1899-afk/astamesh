# Connector v0.21 Review Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Correct only the six connector review findings on `connectors-v021`, preserving excluded files and unrelated baseline failures.

**Architecture:** Keep registry validation, persistence, adapters, routes, and web client/view boundaries intact. Inject one WhatsApp adapter through the app composition root and make the service authoritative for scoped status and Vault cleanup. Add focused regression tests before each production change.

**Tech Stack:** TypeScript, Vitest, Fastify, existing SQLite/Vault, React/Vite.

**Spec:** `docs/superpowers/specs/2026-12-18-connectors-v021-design.md`

## Global Constraints

- Do not modify manifests/lockfiles, `apps/device-agent/agent.mjs`, `apps/web/tsconfig.tsbuildinfo`, or unrelated baseline-failure files.
- Do not add real external calls; use injected HTTP and WhatsApp stubs.
- Keep WhatsApp session directory outside the repository.
- Commit only explicit connector paths with an Indonesian commit message.

## Review Focus

- Shared WhatsApp identity and persisted transitions: service/routes use the same adapter and update DB status.
- Delete cleanup: connector deletion removes its scoped Vault secret.
- Kind guards: WhatsApp actions reject non-WhatsApp records and Telegram send-test is wired end-to-end.
- Credential contracts: each registry kind rejects unknown keys and missing required fields, including WhatsApp owner-number fields and Facebook `pageId` + `token`.
- HTTP observability: timeout/abort is distinguishable from upstream HTTP failure in testable adapter errors.
- UI contract: Telegram send-test client/action exists; Facebook and WhatsApp forms reflect registry fields.

### Task 1: Service and adapter contract fixes

**Files:** `apps/server/src/connectors/types.ts`, `registry.ts`, `store.ts`, `service.ts`, `adapters/http.ts`, `adapters/whatsapp.ts`, focused Task 3 tests.

- [ ] Add failing tests for strict credential schemas, delete cleanup, status transitions, WhatsApp kind guards, and timeout-vs-HTTP error classes.
- [ ] Run focused server tests and confirm expected failures.
- [ ] Implement minimal validation, Vault deletion, status updates, and typed HTTP error distinction.
- [ ] Run focused tests and `git diff --check`.
- [ ] Commit explicit connector server paths with an Indonesian message.

### Task 2: App composition and route wiring

**Files:** `apps/server/src/app.ts`, `apps/server/src/routes.ts`, focused Task 4 tests.

- [ ] Add failing tests proving one WhatsApp instance is shared, actions enforce `kind=whatsapp`, Telegram send-test reaches the adapter, and WhatsApp status is persisted.
- [ ] Run tests red.
- [ ] Inject one adapter instance, delegate WhatsApp operations to service, wire Telegram send-test, and preserve external session directory behavior.
- [ ] Run focused server tests/typecheck where available.
- [ ] Commit explicit server route/app/test paths with an Indonesian message.

### Task 3: Web connector contract

**Files:** `apps/web/src/lib/api.ts`, `apps/web/src/components/ConnectorView.tsx`, connector i18n/store only if required, web connector tests.

- [ ] Add failing tests for Telegram send-test API/UI action, Facebook `pageId` plus token fields, and required WhatsApp owner-number fields.
- [ ] Run focused web tests red.
- [ ] Implement typed client methods and minimal UI changes using existing connector patterns and i18n.
- [ ] Run focused web tests and typecheck.
- [ ] Commit explicit connector web paths with an Indonesian message.

### Task 4: Final verification

- [ ] Re-read spec/plan and inspect diff for excluded paths and non-connector changes.
- [ ] Run focused server/web tests, server/web typechecks where available, and `git diff --check`.
- [ ] Run broader requested suites where available; report pre-existing failures separately.
- [ ] Commit only if final connector changes remain, using an Indonesian message.

