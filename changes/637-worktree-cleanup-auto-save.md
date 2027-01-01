---
section: fixed
---

- **Worktree cleanup no longer asks a person for recoverable work.** Removing a worktree now saves uncommitted changes and undeclared ignored tool-state files into a recovery point first and releases it automatically; restoring brings those files back. Busy or in-use removals retry with capped backoff indefinitely and only add an inbox item after a day of failures, while permanent refusals still show one item with Retry now, Release anyway and Cancel.
