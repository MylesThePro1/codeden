---
section: fixed
---

- **CodeDen's tools say what they do, so Cursor's `ask` mode stops refusing the read-only ones.** Every tool a PM or the orchestrator sees now declares MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`): listing tools, reading a project's status or sessions, and reading notes or issues are marked read-only, while tools that start, stop, skip or cancel work, post to GitHub or overwrite notes are marked as what they are. The hints are for clients only; the session's role and permission level still decide what it may call.
