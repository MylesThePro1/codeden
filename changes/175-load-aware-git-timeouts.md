---
section: fixed
---

- **Worktree cleanup no longer gives up when git is slow under load.** Read-only git commands in the cleanup, recovery and status paths (checking a branch, HEAD, the worktree list or local changes) are retried once with a longer budget when the first read times out, and a timed-out git process tree is ended before the retry. A git timeout during removal is now treated as temporary, so CodeDen retries it within its bounded attempts instead of spending one on a definitive failure, and the error names the git command and the budget it used.
- **Failing worktree removals back off instead of retrying on a fixed schedule.** Retries now double each time with a little jitter, stop after the same three attempts (the stuck worktree stays listed with **Retry now** and **Cancel**), and wait while the runner is busy starting sessions rather than adding git work to an overloaded machine.
