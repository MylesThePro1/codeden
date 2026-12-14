---
section: fixed
---

- **Sessions no longer wait on "Starting" while storage is measured.** Each new session waited for a scan of every workspace, and starting one caused the next scan, so starts queued up for many minutes once there were many workspaces. CodeDen now measures them in the background.
