---
section: added
---

- **Remote agents with scoped tokens.** An external agent (Claude Code, Codex, a ChatGPT-style MCP client) can use CodeDen's status and act on your inbox through a network path you control - no relay or app from CodeDen. Each labelled token is hashed at rest, shown once, revocable, tracks its last use, and carries `read` (projects, sessions, PR status, inbox) or `control` (also approve or reject approvals, answer questions, message sessions). Control actions go through the same inbox rail as your own and are audited with the token's label; tokens can never mint other tokens, and approvals for secrets stay with you. Off by default; other devices need an explicit allowance, and CodeDen does not terminate TLS (use your VPN or an HTTPS proxy). See `docs/remote-agents.md`.
