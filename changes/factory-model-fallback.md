---
section: fixed
---

- **The factory never dispatches a model that can't run.** Before a builder or reviewer session starts, its provider and model are checked against the model list the provider reports, and a provider's own default is resolved to a listed model instead of being left to the provider (whose configured default can be a model it no longer serves, failing every session with "Model unavailable"). A saved model that can't run falls back to the project's default provider and model, then to the first ready provider's default, and the item shows a warning (also in the inbox and the daily digest) instead of failing; a model that is available is kept exactly as chosen. When the model is gone and nothing else can run, the item fails once with the reason and the setting to fix, not one dead session after another. Settings → Factory also warns under a picker whose saved model the provider no longer lists.
