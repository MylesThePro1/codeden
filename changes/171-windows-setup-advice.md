---
section: added
---

- **`codeden doctor` suggests Windows setup changes.** On Windows it reports the filesystem of the workspaces' volume and, unless it is already ReFS, suggests moving the workspaces and project folders to a Dev Drive. It also suggests excluding them from Windows Search indexing, with the trade-off of each: some backup, encryption and sync tools don't support ReFS, and excluded folders no longer appear in Windows Search results. It only advises: nothing is changed.
