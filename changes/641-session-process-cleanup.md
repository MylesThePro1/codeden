---
section: fixed
---

- **Session process cleanup.** Build and game processes attributed to a session are cleaned up when it completes or crashes, while other sessions' and user-started processes are preserved. Idle build daemons are also cleaned up after five quiet minutes in an exclusive worktree.
