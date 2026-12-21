---
section: fixed
---

- **Every worktree-removal failure now has one safe action.** Build and test output that exists only in the worktree (`dist-worker`, `playwright-report`, `test-results`, `.wrangler`, `.codeden-dev`, `.stage`, `release`, logs) no longer blocks a removal. A worktree kept for tracked changes offers **Save & release** (the changes go to a recovery point first) or keep; unpushed commits offer **Push & release**; an open terminal or browser offers **Close tools & retry**.
- **Locks, nested records and missing checkouts are repaired narrowly.** Only this checkout's stale registration is pruned, matched by Git's resolved path even through a folder link, and never another worktree's on a temporarily missing drive (its index survives). A lock on a missing folder is dropped with the record, a lock on a live checkout only by an explicit release. A missing checkout drops its record and keeps its branch, tip, detached head and index; a retry never overwrites a recovery point that was already saved.
- **A forced release re-checks the saved snapshot.** Work written after the inspection is refused and re-saved on the retry instead of being deleted unreported.
- **Declared disposable folders are matched as folders.** `cleanup.disposable: ["cache/**"]` now excuses the whole ignored `cache/` directory Git lists as one entry.
- **A timed-out removal is bounded and cancellable.** One five-minute deadline per run, at most three automatic runs, and **Cancel** stops an in-flight removal at once instead of waiting for the deadline.
