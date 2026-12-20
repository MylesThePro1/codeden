---
section: fixed
---

- **Stuck worktree removals are now resolvable instead of retrying forever.** A checkout whose folder is gone is verified, its Git record pruned and the session closed as removed, never touching the branch. A moved or detached branch is released when its head is pushed or has no unmerged commits; when it still has work, the message names the checked-out branch or detached head, the commits not on origin and the dirty tracked files. A stale lock is unlocked and a stale nested registration pruned. An open terminal or browser is retried with backoff instead of failing at once.
- **Release anyway deletes only the worktree.** It still pins the head and saves the index and working tree first, and never deletes the branch, so commits and unsaved work stay recoverable.
- **The cleanup item offers one action.** A permanent or exhausted failure shows **Release anyway**; a failure still retrying shows **Retry now** and **Cancel**.
- **Settings → Storage & runners can clean up all finished worktrees** in one pass, with a per-worktree result for each (removed, kept, failed or skipped).
