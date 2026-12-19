---
section: added
---

- **Factory merge gate: use the project's own checks** (#105). `projectChecks` in the factory settings (`off` by default, `in-addition` or `instead`) runs `.codeden/project.json`'s `checks` on a pull request before it merges. They are frozen on the item when its builder starts, read from the project's main checkout, so a pull request that edits `project.json` can't weaken its own gate. They run on the PR head through the same check rail sessions use, in the project's `maxConcurrentBuilds` lane and with each check's own timeout, and their result is the Tests merge check, naming a failing command. `in-addition` runs them as well as the audit command (both cost their time); `instead` has them replace the audit command in the merge gate. A project with the setting on but no checks configured says "not configured" instead of passing silently.
