---
section: added
---

- **Install cache for new workspaces.** A new worktree with the same lockfile, package manifests, pnpm version and platform reuses a previous `pnpm install` instead of running it again: the cached `node_modules` is materialized with a ReFS block clone on a Dev Drive, then hardlinks, then a plain copy, and validated with an offline frozen install before setup continues, so a stale entry never silently passes. A mismatch or validation failure falls back to the normal install. Entries live in `.install-cache` under each workspaces folder, are evicted least-recently-used under a count and size bound, and never while a session is using them. Settings → Storage & runners turns it off or bounds it, and the session log reports each hit or miss with the time it saved.
