---
section: fixed
---

- **Every worktree-removal failure now has one safe action.** Build and test output that exists only in the worktree (`dist-worker`, `playwright-report`, `test-results`, `.wrangler`, `.codeden-dev`, `.stage`, `release`, logs) no longer blocks a removal. A worktree kept for tracked changes offers **Save & release** (the changes go to a recovery point first) or keep; unpushed commits offer **Push & release**; an open terminal or browser offers **Close tools & retry**.
- **Locks, nested records and missing checkouts are repaired narrowly.** Only this checkout's stale registration is pruned, never another worktree's on a temporarily missing drive. A lock on a missing folder is dropped with the record, a lock on a live checkout only by an explicit release. A missing checkout drops its record and keeps its branch and tip.
- **A timed-out removal is bounded and cancellable.** One five-minute deadline per run, at most three automatic runs, and **Cancel** stops an in-flight removal at once instead of waiting for the deadline.
