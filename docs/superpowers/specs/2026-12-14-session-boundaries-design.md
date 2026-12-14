# Session and reply boundary fixes

Scope: repair reproducible bugs under the user's request to find and fix errors. No new SaaS features, Muse login changes, migrations, deployments, or changes to the concurrent device-agent work.

## Evidence

`apps/server/test/session-boundaries.test.ts` reproduced 11 failures out of 13 scenarios before production edits. A socket authenticated only at connection time could still send after logout and receive events after expiration, reset, token revocation, workspace switch, or membership removal. Hub also accepted reply IDs from another room/workspace or a nonexistent message.

## Approach

Revalidate socket credentials before handling inbound messages and before outbound workspace/user events. Close connections whose authentication disappears or whose workspace/identity changes; reconnect establishes subscriptions in the new workspace. Refresh roles from current authentication rather than retaining old privileges. Idle sockets need not be polled: no application data may pass without revalidation.

An alternative is explicit disconnect calls in every logout/reset/revocation route. Boundary validation is chosen because it also covers expiration and authorization changes from internal callers, without coupling every route to the WebSocket hub. Cost: additional database lookups per delivered event.

Validate reply parent existence and room equality in `Hub.postMessage` before inserting. Return the existing domain 404 error for all invalid parents. This covers HTTP and WebSocket entry points without duplicated route logic. Preserve valid same-room replies and their causation metadata.

## Acceptance

- Valid sockets and same-room replies continue working.
- Revoked/expired credentials cannot send messages or receive events.
- Workspace switches and lost membership cannot retain old subscriptions.
- Invalid reply references create no messages through HTTP or WebSocket.
- Existing tests and core/server/web build are checked; environment limitations are reported explicitly.

## Execution boundaries

Edits stay in this workspace as requested; unrelated changes are preserved. No commits, pushes, or destructive cleanup of another worker's files. Local fixture tests do not use real Muse accounts or production services.

## Additional reproduced Windows CLI defect

The existing Gemini fixture suite had 11 failures on Windows. Native `spawn`
could not launch the extensionless Node/shebang fixture; a separate `.cmd`
fixture also reproduced failed version detection. Use cross-spawn 7.1.2 (already
present transitively, now a declared runtime dependency) to resolve these
executables. Preserve the existing spawn test seam and hide Windows helper windows.

Send prompt content through stdin with a constant headless `-p` instruction.
This avoids Windows command-line length limits and prevents multiline/user
content from reaching cmd.exe argument parsing. Stdin is supported by the
[official Gemini CLI automation documentation](https://geminicli.com/docs/cli/tutorials/automation/).
Test exact preservation of long, multiline prompts with quotes and shell
metacharacters, as well as a Windows cmd shim under a path containing spaces.
No real Google/Muse credentials are involved.

## Screenshot-driven usability and stability fixes

The user supplied MODULE_NOT_FOUND from running `node agent.mjs` in their home
directory, and a public-engine Muse login denial alongside obsolete cookie-import
onboarding. Pairing now asks for the full agent script path and terminal type,
quotes command arguments, marks expired codes, disables expired/invalid copying,
and offers retry after code creation fails. Source installation remains required;
no installer or production deployment is implied.

Muse configuration exposes a session-authenticated boolean using the same
loopback/owner/opt-in/origin/proxy checks as connect. UI disables unavailable
login, explains desktop remote-engine behavior, and replaces obsolete onboarding.
The server's login security boundary is unchanged.

Review additionally reproduced Windows cmd descendants surviving timeout.
Process termination now uses taskkill /T /F for the spawned PID on Windows,
with hidden helper windows, and retains signal termination on other platforms.
