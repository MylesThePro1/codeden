---
section: fixed
---

- **A start can no longer hang forever.** Every session start runs under a hard deadline and a budget per step (waiting for a start slot, preparing the worktree and setup, opening the agent), with the current step shown on the session. When a step runs out of time, the attempt is cancelled on the runner, its start slot is released and the session fails once with a plain reason and a Retry action instead of sitting on "Starting". A stopped or superseded start never opens later, and the start queue serves waiting sessions in order across projects.
