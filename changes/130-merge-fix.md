---
section: added
---

- **Merging a conflicted pull request fixes itself.** Clicking Merge on a PR with conflicts now starts one fixer session for that PR (joining the PR's own session when it still holds the branch, queueing behind other work instead of racing it): it merges `main` in, unions both sides of additive registries, runs the project's frozen checks, pushes, and retries your merge once GitHub is green — at most 3 rounds. Conflicts in migrations, `docs/DESIGN.md` or the contracts stop it before anything is pushed, naming the files; a rebase force-push is always disclosed. The PR card shows the fixing step, elapsed time and round, the conflicted files, and why it stopped if it did.
