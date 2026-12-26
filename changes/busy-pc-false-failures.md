---
section: fixed
---

- **A slow Pi start is no longer called "too old".** Pi gets longer to start on a busy computer, and running out of time can be retried. Pi still never runs a tool before CodeDen's permission gate has loaded, and "too old" is shown only when Pi really lacks what CodeDen needs.
- **A file named `nul` no longer stops a worktree from being saved or removed.** Windows reserves a few names (`nul`, `con`, `aux` and others) that Git can't read. Such a file is left out of the recovery point, the removal's note names it, and every other file is saved as before.
- **Removing a worktree on a busy computer waits and tries again.** Running out of time no longer uses up one of the three attempts: CodeDen waits longer each time, up to an hour, and stops after eight. The message no longer says the removal was "waiting" when it was running.
- **OpenCode sessions survive a slow first answer.** Connecting CodeDen's tools is tried once more, with more time, when the first request runs out of it.
- **A leftover lockfile no longer blocks removal.** An ignored lockfile (such as `bun.lock`) next to a tracked one from another package manager counts as regenerable.
