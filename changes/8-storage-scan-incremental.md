---
section: changed
---

- **Workspace storage scans are incremental.** The server keeps the last measurement of each workspace, skips the ones whose folder hasn't changed, and starts warm after a restart instead of measuring everything again, so adding one workspace no longer re-walks the rest.
