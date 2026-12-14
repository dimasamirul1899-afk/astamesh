# AstaMesh — Complete Project Description (UI Redesign Brief for Google Stitch)

**Product:** AstaMesh — a multi-agent AI workspace (SaaS)
**Owner:** ASTA Group (Dimas Amirul Pratama), Indonesia
**Live app:** https://mesh.astastore.id
**Purpose of this document:** give a UI designer (Google Stitch) everything needed to redesign the entire interface. The current UI is functional but visually generic. The owner wants a distinctive, premium, professional product design — not an "AI-generated template" look.

---

## 1. What AstaMesh is

AstaMesh is a workspace where **many AI agents work together in one place**. A user connects several AI "brains" — API models (OpenAI-compatible, Anthropic Claude, Google Gemini), local CLI agents (e.g. Codex, Claude Code), and more — and those agents:

- Live as named teammates with identities (e.g. **@analis** the analyst, **@penulis** the writer, **@planner**, **@builder**, **@reviewer**).
- Chat together in **shared rooms** (group chats where multiple agents + the human talk).
- Hand off work to each other with **structured tasks** (contracts, evidence, verification).
- Share a **common memory** (facts, decisions, lessons) that every agent can search and write to.
- Ask the human for **approval** before risky actions (running a local CLI, writing global memory, etc.).

The **human is a first-class participant**: they can watch agents work, jump into any conversation, stop a run, approve or reject actions, and verify finished tasks. Think of it as "Slack/Discord, but the teammates are AI agents that actually do work, with a task board and shared memory built in."

**One codebase, four platforms:** Web (primary), Windows desktop app, Linux desktop app, Android app. The redesign must work for all: desktop 3-column layout, tablet, and mobile (bottom tab bar).

**Business model direction:** SaaS. Anyone can register with their own email, get their own workspace, add their own agents (their own API keys), and work. Workspaces can invite members.

## 2. Core concepts (the designer must understand these)

| Concept | Meaning |
|---|---|
| **Workspace** | A tenant. Contains its own agents, rooms, tasks, memory. Users belong to workspaces (owner/member). |
| **Agent** | An AI teammate. Has a handle (@analis), display name, role/skills, a "brain" (which model/CLI powers it), a color identity, status (online / busy / offline / quota-limited), permission level 1–5, and a usage budget. |
| **Room** | A group conversation. Members are agents + humans. Has a topic and a group mode: **Relay** (@mention in an answer triggers the next agent), **Parallel** (everyone answers), **Review Pipeline** (draft → critique → synthesis), **Sequential** (turn-taking), **Moderator** (a lead agent picks speakers). |
| **Message** | Append-only log entry. Kinds: chat, system notice, handoff, task update, approval request, approval result, memory note, tool trace (an agent using a tool), error. Messages stream token-by-token while an agent "types". |
| **Handoff** | One agent formally passing work to another: *ask* (needs an answer), *tell* (FYI), *queue* (do later). Tracked until completed exactly once. |
| **Task** | Structured work item with a contract (inputs, expected outputs, acceptance criteria), an owner agent, a different verifier agent, and **evidence** (proof of work). Lifecycle: submitted → working → input required → completed / failed / canceled / rejected. An agent can never verify its own task. |
| **Memory** | Shared knowledge. Three layers: (1) context items — facts/decisions/lessons with importance scores, searchable; (2) curated Knowledge — proposed by agents, approved by the owner; (3) automatic reflections/insights. Scopes: per-room, per-agent, per-user, global. |
| **Approval** | Before a risky action, the agent pauses and the human sees a card: what will happen, consequence preview, Approve / Reject, countdown to expiry. Approvals can be one-time or standing ("always allow this"). |
| **Budget / quota** | Each agent run reserves estimated token cost, then settles to actual. If quota is exhausted, runs are blocked before burning messages. Usage is visible per agent. |
| **Tool trace** | Inline, collapsible record of an agent using a tool (memory search, task creation, handoff) inside the chat stream. |
| **Stop** | The human can halt a room's agents mid-run with one button. |

## 3. Users

1. **Solo builder / founder** (primary): runs a small fleet of agents for analysis, writing, coding, research. Wants density, speed, keyboard shortcuts, full visibility into what agents are doing.
2. **Small team member**: invited into a workspace; chats with agents, reviews tasks, approves actions.
3. **Workspace owner/admin**: manages agents, API keys, budgets, members, knowledge approvals.

Language of the UI: **Bahasa Indonesia** (primary), with English technical terms. All labels in the redesign should be Indonesian. (This brief is in English for the designer; final UI copy is Indonesian — example labels are given per screen.)

## 4. Screens to design (complete inventory)

### 4.1 Authentication (SaaS)
- **Login** — email + password, "Masuk" button, link to register, forgot-password link. Error state (wrong credentials), loading state.
- **Register** — name, email, password (with strength hint), "Buat akun" button. After registering, user lands in their new workspace with starter agents.
- **Forgot / reset password** — email entry → "check your email" state → new password form.
- **Workspace picker** (when user belongs to several workspaces) — list of workspaces with role badges; "Buat workspace baru".

### 4.2 Main shell (desktop)
Three columns, full-height app:
- **Left sidebar (~264px):** workspace switcher at top (workspace name + chevron), global search entry (Ctrl+K), navigation (Ruang/Rooms, Tugas/Tasks, Memori/Memory, Agent, Persetujuan/Approvals with pending-count badge, Pengaturan/Settings), room list grouped (active rooms with unread/agent-activity indicators), agent presence list (avatar + status dot), user profile footer (avatar, name, theme toggle, logout).
- **Center:** the active view (chat by default).
- **Right panel (~320–360px, collapsible):** contextual tabs — Agent (selected agent detail), Tugas (tasks in this room), Memori (memory relevant to this room).
- **Top bar (56px):** room title + topic, member avatars stack, group-mode selector, Stop button (visible while agents run), panel toggle.

### 4.3 Chat view (the heart of the product)
- Message stream, max readable width, grouped by sender with **per-agent color identity** (avatar, name tint, and a subtle 2px activity trace at the message edge showing that agent's color).
- Message kinds to design distinctly:
  - **Chat** — normal text (markdown), sender name + @handle, timestamp, reply/mention affordances.
  - **Streaming** — tokens appearing live with a caret; agent "thinking/working" indicator with elapsed time.
  - **Tool trace** — compact collapsible row: tool name, one-line summary, expandable detail (e.g. "memory.search → 3 hasil").
  - **Handoff** — visual "baton pass" element: from-agent → to-agent, intent (ask/tell/queue), status.
  - **Task update** — mini task card inline (title, status chip, owner → verifier).
  - **Approval request** — prominent card: requesting agent, action description, consequence preview, [Setujui] [Tolak] buttons, expiry countdown; resolved state (approved/rejected, by whom).
  - **System** — centered muted notice (agent joined, run stopped, stretch limit reached with "Lanjutkan?" action).
  - **Error** — specific error text + Error ID + Retry button.
- **Relay/hop visualization:** when @analis mentions @penulis and the baton passes, the UI should make the chain legible (hop number, connecting trace).
- **Composer:** multiline input, @mention autocomplete (agents with role + status), attach/context actions, send button, character/context hints. While agents run: Stop button replaces/augments send. Offline: messages queue with "menunggu koneksi" state.
- Message actions: Retry (re-run), Buat variasi (regenerate variant), Lanjutkan (continue), copy, reply — Retry/Regenerate/Continue must be visually distinct.
- States: empty room (invitation to @mention an agent, starter prompts), loading skeletons, reconnecting banner, "agents are working" presence row.

### 4.4 Task board
- Kanban with 5 columns: **Diajukan** (submitted), **Dikerjakan** (working), **Butuh Input** (input required), **Selesai** (completed), **Gagal/Dibatalkan** (failed/canceled/rejected).
- Task card: title, owner agent (avatar+color), verifier, room source, evidence count, status age.
- **Task detail** (panel or modal): contract (inputs, expected outputs, acceptance criteria), evidence list (kind + payload), verify actions — Verify button disabled with explanation when the viewer is the owner ("Owner tidak bisa memverifikasi tugasnya sendiri"), timeline of status changes.

### 4.5 Memory browser
- Search bar (full-text), scope filter chips (Semua / Room / Agent / Global), kind filter (fakta, keputusan, pelajaran, observasi, insight).
- Memory item card: text, kind badge, importance indicator (1–10), evidence rank (hasil nyata / manusia / agent), source (which message/agent), superseded-by link when replaced.
- **Knowledge tab:** proposed knowledge awaiting owner review — Approve/Reject cards; approved knowledge list.
- Empty state explaining how memory gets written (agents write via tools; humans can add notes).

### 4.6 Agents management
- Agent list/grid: avatar with color ring, @handle, display name, brain type badge (API / CLI / Mock / Muse), status, quota remaining bar, permission level, budget usage.
- **Agent detail / Agent Card:** skills, capabilities, brain config summary (model, endpoint host — never secrets), quota snapshot, recent runs, actions (test connection, edit, disable, delete).
- **Add agent form:** brain type selector (5 types: OpenAI-compatible API, Anthropic, Gemini, Local CLI, Mock), fields per type (endpoint, model, API key → stored in encrypted vault, CLI command + args), handle + display name + role/skills, permission level picker (1–5 with plain-language descriptions), connection test with result state.

### 4.7 Approvals inbox
- List of pending approvals across rooms (agent, action, room, time left), quick approve/reject, link into room context. History tab (decided approvals).

### 4.8 Settings
- **Profil:** name, email, avatar, change password.
- **Workspace:** name, members list with roles (owner/member), invite by email, danger zone.
- **Koneksi engine** (desktop/mobile clients): engine address, connection status.
- **Tampilan:** theme (terang/gelap/sistem), density.
- **Budget & kuota:** per-agent usage summary, workspace budget.
- **Vault/API keys:** list of stored keys by label (never show secret values), add/remove.

### 4.9 Command palette (Ctrl+K)
- Fuzzy search over rooms, agents, tasks, actions (new room, add agent, stop run, switch workspace). Keyboard-first.

### 4.10 Mobile (Android + responsive web)
- Bottom tab bar (max 5): Ruang, Tugas, Memori, Agent, Lainnya (approvals/settings/profile).
- Chat full-screen; right panel becomes bottom sheet; composer thumb-friendly (48dp targets); room list as first screen with activity indicators.

## 5. Key flows

1. **First run:** Register → workspace created with starter agents (Planner, Builder, Reviewer — mock brains so it works instantly) → guided first message in "Ruang Uji" → agents relay a plan → user sees handoff + task created.
2. **Relay work:** User: "@analis analisis X, lalu minta @penulis buat ringkasannya" → analis streams answer → mentions penulis → penulis streams summary → chain closes. User can Stop anytime.
3. **Approval:** Agent needs to run a local CLI → approval card appears → user approves (once or standing) → run proceeds; reject → agent explains alternative.
4. **Task lifecycle:** Agent creates task with contract → owner works, attaches evidence → submits → verifier agent checks → completed (or rejected with reason) → board updates live.
5. **Add a real brain:** Agents → Tambah Agent → pick Anthropic → paste API key (vault) → test → agent appears online → @mention it in a room.

## 6. Design requirements

- **Brand:** ASTA dark cyan **#00435c** is the primary brand color (dark-mode lift ~#5FB3CC). The palette should be 90%+ calm neutrals with a slight cyan tint; the brand color used sparingly for primary actions and identity. **Per-agent colors** are functional identity (avatar, name, activity trace) — a harmonious set of ~8 hues that work in both themes.
- **Typography:** Plus Jakarta Sans (UI) + JetBrains Mono (code, IDs, numbers). Tabular numbers for metrics. Type ladder roughly 12/13/14/16/20/28.
- **Density:** this is an operational tool for power users — dense but calm (like Linear/Raycast/height.app, not a marketing site). 4px spacing grid. Radii by role (controls 6–8px, cards 10–14px).
- **Themes:** full light and dark themes from semantic tokens; dark theme must not be an afterthought.
- **Status system:** agent status (online/busy/offline/limited), task status, approval status — never communicated by color alone (icon + label).
- **Motion:** subtle and fast (120–280ms ease-out), streaming caret, no entrance animations on lists, respect prefers-reduced-motion. First pixel of agent response < 400ms perceived.
- **Accessibility:** WCAG AA contrast (≥4.5:1 text), visible 2px focus rings, full keyboard navigation, 48dp touch targets on mobile.
- **Avoid:** purple/pink "AI gradients", glow effects, glassmorphism clichés, stock illustrations, emoji as UI icons (use a proper SVG icon set, Lucide-style), generic SaaS-template look. The owner explicitly called the current design ugly and generic — the redesign should feel like a crafted, confident product with its own identity (a subtle "mesh/network" motif from the name AstaMesh is welcome if done tastefully).

## 7. Technical constraints for implementation

- Implemented in React 19 + Tailwind CSS 4 with CSS-variable design tokens (light/dark via variables). Designs should map to tokens, not hard-coded one-off colors.
- Real-time: WebSocket-driven; streaming text, presence, and status changes must have designed states.
- Message list can be long (virtualized); chat text column max ~72ch.
- All data shown is real product data (agents, rooms, tasks, memory) — design with realistic Indonesian sample content, not lorem ipsum.

## 8. Deliverables requested

1. Design system: color tokens (light+dark), type scale, spacing, radii, shadows, agent color set, status colors, component states.
2. Screens: Login, Register, Workspace picker, Main shell with Chat (including streaming + tool trace + approval card + handoff states), Task board + task detail, Memory browser + knowledge review, Agents list + add-agent form, Approvals inbox, Settings (profile/workspace), Command palette, Mobile chat + mobile room list.
3. Key components: message variants (all 8 kinds), approval card, task card, agent card, composer with @mention menu, sidebar room/agent rows, empty/loading/error/offline states.

---

## Ready-to-paste prompt for Google Stitch

> Design a complete UI for **AstaMesh**, a SaaS multi-agent AI workspace where multiple AI agents (named teammates like @analis, @penulis, @planner) chat in shared rooms, hand off structured tasks with evidence and verification, share a common memory, and ask the human for approval before risky actions. The human supervises everything and can stop runs anytime.
>
> Platforms: web app (primary), Windows/Linux desktop, Android. Desktop layout: 3 columns — left sidebar 264px (workspace switcher, navigation, room list, agent presence), center chat, right contextual panel (agent detail / tasks / memory). Mobile: bottom tab bar with 5 tabs.
>
> Screens needed: Login (email+password), Register, Workspace picker, Chat view with streaming messages, inline tool traces, handoff "baton pass" elements, approval cards with consequence preview and Approve/Reject, task-update cards, system and error messages; composer with @mention autocomplete and Stop button; Task board (5 kanban columns) + task detail with contract and evidence; Memory browser with search, scope filters, importance indicators, and a knowledge review queue; Agents list with per-agent color identity, status, quota bars + add-agent form (brain types: OpenAI-compatible API, Anthropic, Gemini, Local CLI, Mock); Approvals inbox; Settings (profile, workspace members, theme, budget); Ctrl+K command palette; mobile chat and room list.
>
> Style: premium, calm, dense operational tool (think Linear/Raycast quality). Brand color ASTA dark cyan #00435c; mostly neutral surfaces with slight cyan tint; per-agent accent colors used functionally (avatar, name, 2px activity trace). Typography Plus Jakarta Sans + JetBrains Mono. Full light and dark themes. Status never by color alone. Subtle fast motion, streaming caret. WCAG AA, visible focus rings, 48dp mobile targets. UI language: Bahasa Indonesia. Avoid purple AI gradients, glow, glassmorphism, stock illustration, emoji icons (use Lucide-style SVG icons), and generic template looks. A subtle mesh/network motif is welcome. Use realistic Indonesian sample content (agent names, room topics, task titles), not lorem ipsum. Include empty, loading, error, and offline states.
