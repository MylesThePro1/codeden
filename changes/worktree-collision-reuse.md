---
section: fixed
---

- **A session asking for a branch another worktree holds no longer fails with git's raw error.** It attaches to that checkout when it is clean, after pruning a stale git record; a checkout with uncommitted changes is refused with the worktree, its owning session and one action (inspect, wait or release), and a branch checked out in the project folder itself is refused with what to do instead.
