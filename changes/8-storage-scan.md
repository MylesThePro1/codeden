---
section: changed
---

- **Storage scans are incremental.** The Storage & runners page no longer walks every workspace each time: unchanged workspaces are reused from a saved snapshot, the walk runs asynchronously in the background, and a restart starts from the last measurement.
