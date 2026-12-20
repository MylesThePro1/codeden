---
section: changed
---

- **Agents run only on free OpenCode and OpenCode Go models.** One allowlist, derived from the live provider catalog, now applies at every point a model can be selected (a new session, a helper or subagent, a retry, a fallback, an automation, a resumed session, a saved default, the factory's builder and reviewer). A model the catalog does not explicitly report free is treated as unknown and blocked, and a blocked model falls to the next free model of the same provider, keeping the session's work; it never moves to a paid model or another provider. The model picker shows which models are free, and Settings refuses to save a non-free default.
- **Known-dead models are not offered until they return.** `deepseek-v4.1-flash-fast`, `muse-ember-1.1-free` (while deprecated) and `kimi-k3.1-pro-fast` stay listed with the reason they can't run, instead of being chosen and failing a session.
