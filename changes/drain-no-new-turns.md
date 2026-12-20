---
section: fixed
---

- **New messages no longer keep "Runner draining for restart…" up for its full five minutes.** After an update the old runner drains, but PMs and the orchestrator kept sending it messages, and each one started a new turn that held the drain open until its five-minute timeout, then was interrupted. A draining runner now takes no new turns, so the restart waits only for turns already running: messages (the user's too) wait in the queue and go to the new runner as soon as it is ready.
