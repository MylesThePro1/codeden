---
section: fixed
---

- **Retained workspaces respect the retention limit.** `maxRetained` (Retained workspaces and runners per backend) now also bounds local worktrees, not just sandbox runners: the five-minute sweep releases the oldest finished, clean ones beyond it, after the time policy. Pinned, in-use and changed worktrees are never released; one kept for unsaved work is skipped until you archive it again or discard the changes.
