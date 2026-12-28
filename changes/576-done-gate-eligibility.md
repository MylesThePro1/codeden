---
section: added
---

- **Done gate project setting.** `.codeden/project.json` accepts `doneGate` (on by default): `false` turns off the server's done gate for the project's agent sessions that have a linked issue. PM, orchestrator, read-only and factory sessions are never gated, and the setting is read from the project's own folder, never a session's worktree.
