---
section: added
---

- **Task routing gains a direction.** `providers.taskRouting` now carries a `source` (`rules` or `measured`) and the Auto option shape (`TaskModelChoice`: an explicit `<provider>/<model>` target, or Auto). A pure resolver (`routeTask`) orders a task's model candidates — explicit rules first, then each model's measured 30-day outcomes with small samples labelled and ranked last, then the role default — after filtering by the project's may-train block, model health, per-model usage limits and the role's read-only capability. Nothing routes yet: no start path consults it.
