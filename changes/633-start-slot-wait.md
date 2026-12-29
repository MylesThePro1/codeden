---
section: fixed
---

- **Waiting for a start slot no longer fails a session.** On a busy machine, a session queued behind other starts used to fail after 10 minutes with a "waiting for a start slot" error (or when its queue wait budget ran out), so it needed a retry or a person. Time spent waiting for a free start slot now never counts toward the no-progress timeout or a start's budget: the session stays in the queue in order and starts when a slot frees. Only the real start steps (preparing the workspace, running setup and opening the agent) time out. Stopping or archiving a queued session still takes it out of the line, and a stale waiting marker left by a restart still fails after 10 minutes.
