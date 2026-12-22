---
section: added
---

- **Run agents at a lower CPU priority.** With `CODEDEN_RUNNER_PRIORITY=below_normal` (or `low`) in the environment, the runner lowers its own priority at start, and every agent, shell, build and test run it starts inherits it. Many agents can then use every idle core while your own apps stay responsive.
