---
section: security
---

- **Protected paths are compared the way the file system compares them.** The factory's merge checks, the merge-fix stop-list and the classifier's checks of CodeDen's own home now share one path comparison: separators are unified as the platform reads them, `.` and `..` segments and a trailing slash are resolved, and names are folded where the file system ignores case. So on Windows `Docs/DESIGN.md`, `docs\design.md` or `./docs/../docs/DESIGN.md` can no longer spell a protected file another way. Matching more only escalates to a person; nothing that was refused before is let through.
