---
section: changed
---

- **Worktree cleanup keeps your settings and open pull requests' worktrees.** Upgrading no longer resets an existing install's cleanup choice to on with a one-day wait: your cleanup and after-inactivity values stay (on and 7 days when the file left them out), and the file is only marked with the current policy. The automatic sweep also keeps the worktree of a session whose pull request is open or a draft, however long it has been idle, until the session is archived; merged and closed PRs still count from the merge for the shorter wait.
