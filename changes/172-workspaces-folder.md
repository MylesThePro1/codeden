---
section: added
---

- **Workspaces folder.** New session workspaces can live on another drive, such as a Windows Dev Drive: set the folder in Settings → Storage & runners, or `CODEDEN_WORKTREES` (which wins). Existing workspaces stay where they are, and both folders stay managed until the old one is empty. **Move workspaces** moves them, repairs each git worktree registration and verifies branch, HEAD and status before any stored path changes; a failure puts the moved folders back. `codeden doctor` shows the folder, where it came from, and whether it is on a Dev Drive. A folder reached through a junction or symlink is refused with a clear message (git would resolve the link to another drive while CodeDen stores the linked path), and the sibling-worktree rules that apply under `wt/` apply under the configured folder too.
