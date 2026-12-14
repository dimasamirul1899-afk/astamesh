# Session Boundaries Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans task by task, with test-driven-development and verification-before-completion.

**Goal:** Stop stale WebSocket authorization and invalid cross-room reply chains.
**Architecture:** Reuse `authenticate` at socket boundaries and `DomainError` in central message intake.
**Tech Stack:** TypeScript, Fastify, ws, SQLite, Vitest.
**Spec:** `docs/superpowers/specs/2026-12-14-session-boundaries-design.md`

## Global Constraints

No Muse behavior changes, new features, migrations, deployments, or edits to concurrent device-agent work. Preserve unrelated working-tree changes. Use local fixtures only.

## Review Focus

- Outbound device events need the same session validation as workspace broadcasts.
- Changed workspace must drop old subscriptions instead of silently reusing them.
- Role changes must not preserve owner privileges.
- API-token revocation must work as well as user-session revocation.
- HTTP and WebSocket must reject invalid parents before writing any message.

## Task 1: Socket authorization

Files: modify `apps/server/src/ws.ts`; tests in `apps/server/test/session-boundaries.test.ts`.
Interface: retain public `broadcast` and `sendToUser`; add private current-auth check returning boolean.

- [x] Reproduce stale authorization using real SQLite and WebSocket connections (7 failing scenarios).
- [x] Revalidate before inbound handling, outbound broadcasts, and user-targeted delivery; close stale identity/workspace connections and refresh current roles.
- [x] Run `npm.cmd run test -w @astamesh/server -- test/session-boundaries.test.ts` and verify socket scenarios pass.

## Task 2: Reply parents

Files: modify `apps/server/src/hub.ts`; use the same regression test file.
Interface: `Hub.postMessage` rejects nonexistent or other-room parent with `DomainError(..., 404)` before insertion.

- [x] Reproduce invalid reply storage (4 failing scenarios) and valid same-room behavior.
- [x] Implement parent validation in central intake.
- [x] Verify all regression scenarios pass.
- [x] Run full tests and core/server/web build, inspect failures, and review diff.

## Execution record

- Initial regression run: 11 failed, 2 passed. Production files unchanged at that point.
- Dependencies installed from lockfile with lifecycle scripts disabled; sandbox networking and esbuild access initially blocked execution, then tests ran outside sandbox.
- Ruling: execute the explicitly requested bug fixes here without a new approval cycle; no branch changes/commits because another AI has active changes in this checkout.
- Pre-flight: both tasks meet at Hub message intake; authorization precedes parent validation, with no shared schema or migration changes.
- Reviewer identified an empty reply ID bypass; two added HTTP/WS tests reproduced it before changing the parent guard. Role downgrade and subscribed workspace switching are also covered.

## Task 3: Windows Gemini process launching

Files: `apps/server/src/gemini-cli.ts`, `apps/server/package.json`, `package-lock.json`, `NOTICE.md`, `apps/server/test/gemini-cli.test.ts`, and its local fixture.

- [x] Reproduce existing fixture failures plus Windows cmd shim and multiline stdin regressions before production edits.
- [x] Use cross-spawn with the existing spawn seam and hidden Windows helpers; pass prompt through stdin rather than argv.
- [x] Run Gemini fixture suite, the full test suite, and production build.
- Ruling: expand the fix scope because the full suite exposed a reproducible Windows process-launch bug, not merely a missing test prerequisite. Missing Playwright browser is addressed only by setting the test process's ASTAMESH_CHROMIUM_PATH to installed Chrome.

## Final verification and screenshot follow-up

- User requested further stability/usability improvements with screenshots. Implemented full-path pairing instructions, terminal selection, expired-code handling and retry; corrected Muse onboarding and capability-gated login UI. Server availability tests cover local opt-in, foreign origin, and forwarded requests.
- Read-only review found empty reply IDs and Windows cmd descendants surviving timeout. Both reproduced before fixes; regression checks now pass. Reviewer stopped on quota before a second complete verdict; remaining changes were self-reviewed.
- `npm.cmd test` with `ASTAMESH_CHROMIUM_PATH=C:/Program Files/Google/Chrome/Application/chrome.exe`: 23 core + 165 server tests pass (188 total).
- `npm.cmd run build`: core/server/web pass. Vite reports a non-fatal JS chunk-size warning (~523 kB).
- `git diff --check`: pass. No deployment, installer build, real-provider login, or manual UI end-to-end check performed.
- Existing `apps/device-agent/agent.mjs` changes preserved. No commits or branch changes.
- Automated policy rejected cleanup command; `.npm-cache/` and generated `apps/web/tsconfig.tsbuildinfo` remain.
- Deferred pre-existing review observation: API-token membership fallback differs from user-session membership behavior; requires a separate authorization-contract review.
