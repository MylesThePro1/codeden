---
section: fixed
---

- **A slow start no longer fails the session.** When `opencode serve` takes longer than usual to print its URL (an overloaded machine), the start waits once more with a longer limit on the same process instead of failing the run.
- **A session's start shows its real step**: waiting for a free start slot, making the workspace, running setup (with the command), opening the agent.
- **Only a few agents open at once per machine.** Further starts wait their turn, so a burst of sessions doesn't push an already busy PC into timeouts.
- **Titles and follow-up suggestions yield to running work**: they are skipped while the machine is busy with agents.
- **A start with no progress for 10 minutes explains itself**: the session says which step it was on and gets a Retry in the inbox. Retrying continues the same session, never a second one.
