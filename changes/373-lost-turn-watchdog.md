---
section: fixed
---

- **A turn whose end never reached the server no longer strands its session.** A session could stay "running" with nothing behind it when the turn's end event was lost (or its provider process died without a word) while the runner stayed connected: recovery only ran when a runner connected. Every minute, sessions untouched for three minutes whose runner runs no turn for them are settled the way a reconnect settles them - the orphaned turn is closed and the agent is told to continue where it left off - and anything queued is delivered. A turn the runner still runs is never touched.
