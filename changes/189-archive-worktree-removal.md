---
section: fixed
---

- **Every archive path now accounts for its worktree.** Archiving a session used to leave the worktree behind silently when the runner refused it (for example ignored files outside known build directories): now that is a bounded failure with a retry time and an inbox item offering **Retry now** and **Cancel**, exactly like other removal failures. Uncommitted changes record that the worktree was kept instead of being re-inspected on every sweep, and a remote runner's checkout is never marked removed from the server's disk.
