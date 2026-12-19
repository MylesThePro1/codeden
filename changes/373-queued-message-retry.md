---
section: fixed
---

- **A queued message is never left waiting without a reason or a retry.** When delivery failed for a reason that isn't a runner restart, the queue was held with no timer and nothing left to wake it, so a session could sit idle with "next waiting 2d". The hold now always retries on its own (30 s after a restart, 5 min after anything else), and one inbox item per session says why the message is waiting; it closes when the message is delivered. The session is no longer failed by a stuck send.
