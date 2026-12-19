---
section: fixed
---

- **Worktree removal no longer stops on files it can account for.** Ignored files in known build and cache folders (`node_modules`, `dist`, `.venv`, `venv`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `target`, `.gradle` and more) are disposable without a declaration, and a project can declare its own in `.codeden/project.json`: `cleanup.disposable` globs for ignored files (relative to the worktree, never matching tracked files, never reaching outside it) and `cleanup.teardown` commands that run in the worktree just before it is removed, bounded, with their output recorded. When ignored files are still not accounted for, the message names them exactly.
- **A branch that moved or detached after the session ended is released, not a dead end.** When its head is on a remote or has no unmerged commits and tracked files are clean, the worktree is removed and the reason is recorded with the removal. Unpushed commits or tracked changes still stop it, saying precisely what differs.
- **A deterministic removal failure is not retried three times.** Permanent refusals (undeclared ignored files, a moved branch with unsaved work, a lock) stop after one run and put one inbox item with **Retry now**, **Release anyway** and **Cancel**, instead of a growing history of identical attempts.
