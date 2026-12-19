---
section: fixed
---

- **Codex sessions end a turn Codex finished but never reported.** When the app-server's `turn/completed` for a turn is lost (the Orchestrator stayed on Working after the final answer), an idle thread status now ends it from Codex's own stored turn status, and only when that turn is really finished. A late hook or item of a finished turn no longer reopens it as running.
