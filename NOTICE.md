# NOTICE

AstaMesh is clean-room code written for ASTA Group. Architectural patterns were
informed by study of open-source projects, including: muse4ai (MIT),
muse-switcher (MIT), muse-desk, muse-launcher (MIT), MuseLink (MIT),
magpie-muse-web (MIT), agentes.chat (AGPL — patterns only, no code copied),
agentconnect, agent-room (MIT), agentbus (Apache-2.0), agenttalk (MIT),
agentworks (MIT), bitdance-agenthub (AGPL — patterns only, no code copied),
A2A (Apache-2.0), Generative Agents (Apache-2.0), MetaGPT (MIT),
AutoGen (MIT), AG2 (Apache-2.0), CrewAI (MIT), openclaw-multi-agent-kit (MIT),
phleet (MIT), HydraOps (Apache-2.0), agent-orcha (MIT), agent-groupchat (MIT).
Design guidance: ui-ux-pro-max, ui-craft, tasteful-ui, apple-design skills.

Gemini CLI process launching uses cross-spawn (MIT), including Windows npm shim
and executable resolution. User prompts are passed through standard input.

Muse browser networking uses WireShade (MIT) for userspace WireGuard and
socks (MIT) for connectivity checks. See docs/MUSE-MANUAL-LOGIN.md for
the comparison of multi-account clients and networking approaches.
