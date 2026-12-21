---
section: added
---

- **Auto-compaction can cap each role's context in tokens.** A share of the window barely acts on a multi-million-token model, where every turn resends the whole conversation, so `sessions.autoCompact.roleMaxTokens` now sets a token cap per role (orchestrator, PM, agent): a session compacts at its share or its cap, whichever comes first. The factory scout's between-round compaction honours the cap too. `idleMinTokens` sets the smallest context an idle compaction acts on.
- **Large-context mode for work that has to hold a lot at once.** A PM's `start_session` and an agent's `delegate_task` take `largeContext`, meant only for really big jobs (a whole-repository audit, a migration across most of a codebase, huge logs). Such a session compacts at `autoCompact.largeContextMaxTokens` instead of its role's cap, and keeps the mode through forks and handoffs.
- **A fallback model must fit the conversation.** When a session moves to another model after a limit or an outage, a model whose listed window is smaller than the session's current context is skipped.
- **Test runners no longer outlive their test.** A `--fake` runner exits once the process that launched it is gone, so a killed or timed-out test run stops leaving runners behind. Real runners still outlive the server.
