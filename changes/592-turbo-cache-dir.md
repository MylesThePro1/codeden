---
section: added
---

- **sharedTurbo cache plumbing.** A project with `sharedTurbo: true` in `.codeden/project.json` now sets `TURBO_CACHE_DIR` to a per-project folder under the runner's home for its check and setup runs, so Turborepo task outputs are reused across the project's worktrees; the default (false) adds nothing.
