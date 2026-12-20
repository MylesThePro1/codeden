---
section: fixed
---

- **A queued message no longer retries forever when its worktree is gone.** Before a queued message is sent, CodeDen checks that the session's workspace still exists (and treats the runner's "does not exist" answer the same way). A missing worktree is recorded on the session with the reason and recreated once from its branch; when that fails, the message stops with a plain-language reason and one Retry instead of waiting to retry again and again. Delivery holds also stop after a bounded number of attempts, with the same visible Retry.
- **Worktree removal keeps a checkout that a live session still has work for.** A session with a queued message, a launch or a pending start keeps its worktree, and a removal that races a newly queued message records why on the session, so the message recreates the worktree instead of retrying a missing path.
