---
section: added
---

- **Sessions remember what compaction would forget (opt-in).** With the memory flush on in Settings, compacting a session first distils its durable knowledge — decisions, facts, open threads, file pointers — into staged memory entries shown in the inbox. Approve one and it becomes durable project memory that later sessions in the same project start with; reject it and it never reaches a session. Nothing is promoted automatically by default, a flush that fails never blocks compaction, and a project that blocks may-train models never has its transcript sent to one: the flush checks the model it would use at the moment it runs.
- **The flush respects limits and review fatigue.** A flush is deferred instead of sent while its model provider is low on its remaining rate-limit window, so distillation never spends limit budget ahead of real work. The optional auto-approve setting (off by default) promotes only facts and file pointers without a review step — decisions and open threads always wait — and auto-approved entries still appear in the inbox and can be retracted.
