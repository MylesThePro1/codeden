---
section: fixed
---

- **Archived and finished sessions release their worktrees again.** Since 0.8.0 a release refused any worktree holding a git-ignored file outside a short list of build folders, so a Next.js or TypeScript project's `next-env.d.ts` or `*.tsbuildinfo` kept every worktree forever, retried every five minutes. Build output, dependency folders, tool caches and those generated files no longer count, nor does an ignored file identical to the same file in the project's own checkout, such as an `.env` a setup command copied in. Any other ignored file still keeps the worktree, and the message now names it.
- **A worktree whose folder is already gone is released.** It used to report "Checkout is missing" on every sweep. CodeDen now drops Git's record of it and saves the branch tip, so the task can still be restored.
- **Workspace storage counts shared files once.** Files pnpm hard-links into every worktree's `node_modules` were counted again for each worktree, so the total in Storage & runners could be several times the real disk use and hit the storage budget, which refuses new work. Each such file now counts once across the workspaces.
