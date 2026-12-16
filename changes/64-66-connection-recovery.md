---
section: fixed
---

- **A wedged OpenCode server is restarted instead of reused.** When a session or utility job fails because the server never answered (a timeout, not a model error), the server is closed and the next message or job starts a fresh one and resumes, instead of failing on the same hung process.
- **The realtime connection pings and reconnects if pongs stop.** A half-open socket (after sleep or a network switch) is now closed and reconnected instead of leaving the window showing stale status.
- **A runner draining for a restart says so.** The sidebar and errors read "Runner draining for a restart…" while a planned restart drains, instead of "Runner disconnected" / "not connected".
