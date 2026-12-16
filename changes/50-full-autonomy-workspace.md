---
section: fixed
---

- **Full finishes the local workspace.** Ordinary work in any other worktree under CodeDen's home (`<home>/wt/<project>/…`) — edits, writes, deletes, package, test and typecheck commands, and searches there — no longer asks at Full; it still asks at Auto. Discarding another worktree's uncommitted work (`git reset --hard`, `git clean`, a path `checkout`/`restore`) still asks, as do secrets files and credential-looking names there, force pushes, destructive database commands, and writes to the rest of CodeDen's home.
- **Sign-ins ask at Full.** `gh auth login`, `docker login`, `npm login`, `gcloud auth login`, `az login` and `cargo login` now ask like publishing and deploying do. A `--dry-run` publish publishes nothing and doesn't ask.
