---
section: added
---

- **Agents can delegate work to another agent, on another provider.** A coding session can hand a bounded task to a child session on any provider and model with `delegate_task` and keep working; the child's result arrives later as one grouped message per group, with an optional output schema checked (one correction turn, then the raw result kept and flagged `schema_valid: false`). Children never hold more permission than their parent, never approve their own requests, count against the project cost ledger, are capped at three working children per parent, and a model that may train is refused at spawn in a project that blocks training models. Presets cover the usual shapes: `architect` (read-only plan), `editor` (implement it) and `review` (read-only review).
