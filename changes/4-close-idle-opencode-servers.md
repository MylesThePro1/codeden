---
section: fixed
---

- **Idle OpenCode servers close.** An OpenCode session's private server (and the MCP servers it runs) now closes after a few idle minutes instead of staying in memory until the session is stopped or archived; the next message starts a new server and continues the same conversation with the same model and permissions. A running turn, an open approval or question, or a background command keeps it open.
