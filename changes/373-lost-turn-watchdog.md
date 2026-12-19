---
section: fixed
---

- **A turn whose end never reached the server no longer strands its session.** A session could stay "running" with nothing behind it when the turn's end event was lost (or its provider process died without a word) while the runner stayed connected: recovery only ran when a runner connected. Every minute, a session untouched for three minutes that has nothing queued and whose runner runs no turn for it is settled the way a reconnect settles it - the orphaned turn is closed and the agent is told to continue where it left off. A session with queued messages is the queue watchdog's (above), and a turn the runner still runs is never touched.
