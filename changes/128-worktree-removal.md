---
section: fixed
---

- **Worktree removal no longer retries forever.** A removal the runner keeps failing (timing out, busy database) now tries a bounded number of times with growing waits, then stops and says so with the real error and attempt count. The inbox item shows the next retry time, with working **Retry now** and **Cancel** buttons — no more silent five-minute retries you can't see into or stop. Removing a worktree also no longer waits on a healthy provider session start: a session still starting (or whose stop times out) doesn't block its worktree being taken away.
