---
section: fixed
---

- **"Stopped" means that no agent works any more, and it takes seconds.** All agents are stopped at the same time, in every project with the global kill switch: twenty in three to seven seconds, where it took half a minute. CodeDen waits until each agent's process has really ended, and ends one that doesn't, with the servers and shells it started in its worktree. If one still runs, CodeDen says which, keeps trying, and starts no other agent on the same work, also after you start the factory again. Before, the factory was called stopped while agents went on writing files for seconds, and what they had started could stay for good.
- **Finish current work, then stop** is no longer forgotten when CodeDen restarts right after you chose it, and releasing the global kill switch while it is off no longer cancels it.
- **Stopping and starting a factory always does what you said last.** Resuming right after **Finish current work, then stop** could still stop the factory a moment later, and **Stop now** could let a few more agents start. Releasing the kill switch also no longer ends a pause: a factory that was paused, say after repeated failures, is paused again until you resume it.
