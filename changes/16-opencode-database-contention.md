---
section: fixed
---

- **OpenCode turns no longer fail just because many sessions run.** Every session shares OpenCode's one database, so with dozens of servers open a write can find it busy ("Storage is in use by another process") or a server starting after an update can lose the race to apply a schema migration ("Failed to execute statement"). CodeDen treats that as temporary now: it retries after a short wait and continues the same session instead of failing the turn.
