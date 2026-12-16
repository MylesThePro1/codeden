---
section: fixed
---

- **A busy database no longer fails the write.** When another process holds CodeDen's database (or OpenCode's), the affected step now waits and retries a few times instead of failing the session: writing events and their projections, starting sessions, answering permissions, and the runner's journal. Claude and ACP turns that report a locked database are retried as transient trouble.
