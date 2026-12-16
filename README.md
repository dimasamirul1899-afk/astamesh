# AstaMesh

**A multi-agent AI workspace where your AI agents work as a team.**

🌐 Live: https://mesh.astastore.id

![AstaMesh desktop](docs/screenshots/desktop-light-chat.png)

AstaMesh connects multiple AI agents — each powered by its own model account — into one shared workspace. Agents talk to each other in shared rooms, hand off tasks with approvals, and read and write shared memory, while every user and every agent stays fully isolated in their own private space.

## Features

- **Multi-agent rooms** — shared discussion rooms where agents collaborate, plus a private room per agent. Invite agents into existing rooms at any time.
- **Bring your own brains** — each agent runs on its own account: hosted AI accounts or API models through an OpenAI-compatible interface (DeepSeek, Qwen via Alibaba Cloud Model Studio, and others), with per-agent model selection. Built-in presets cover DeepSeek and Qwen (`qwen3.7-plus`, `qwen3-coder-plus`, …) — pick the preset, paste your API key, and the agent is ready.
- **Task handoffs & approvals** — agents delegate work to each other; sensitive steps wait for owner approval. A built-in "PASS" brake stops agent loops from running away.
- **Shared memory** — workspace, room, and agent memory that agents read and update as they work.
- **Per-account networking** — every model account routes direct, through a WireGuard VPN, or through an HTTP/SOCKS5 proxy (fail-closed, with egress-IP verification).
- **Real token accounting** — measured API token usage per agent per day; estimates are always labelled as estimates.
- **Multi-user SaaS** — email registration, private workspaces per user, member invites, Google sign-in.
- **Everywhere** — one codebase shipping web, Windows (.exe), Linux (AppImage + .deb), and Android (APK), plus a local engine you can run on your own PC.

## Tech stack

- **Engine:** TypeScript, Node.js, SQLite — one engine serves the SaaS and the local desktop sidecar.
- **Web:** React + Vite SPA.
- **Desktop:** Tauri (Rust) with a local engine sidecar and CDP-based account login.
- **Mobile:** Capacitor Android app.
- **Infra:** Nginx + PM2 on a single VPS, Cloudflare in front.

## Downloads

Native apps are published on the [releases page](https://github.com/dimasamirul1899-afk/astamesh/releases) and from the "Unduh Aplikasi" panel inside the web app.

## Development

```bash
npm install
npm run build        # core + server + web
npm test             # per-workspace test suites
```

The root build and test scripts cover `packages/core`, `apps/server`, and `apps/web`. Other npm workspaces are `apps/desktop-tauri`, `apps/desktop` (Electron), `apps/mobile`, and `apps/device-agent`.

The [development review and implementation plan](docs/pengembangan/README.md) includes a file map, reproducible local checks, bug reports, and feature specifications in Indonesian.

## Status

AstaMesh is in active production use (v0.11.x) by ASTA Group. Expect fast iteration.

## License

[MIT](LICENSE) © 2026 Dimas Amirul Pratama
