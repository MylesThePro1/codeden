---
section: fixed
---

- **Sessions wait for a free model instead of failing.** The free-models-only gate now reads the union of free models across every configured free provider (OpenCode and OpenCode Go), so a free model on one is found even when the other lists none. When nothing free is listed, the session (or queued message) waits with a clear reason and retries with backoff as the catalog refreshes: it is never marked failed and never falls back to a paid model. Dead, unavailable and unknown-free models are skipped for the next free one, keeping the session's work.
- **A start keeps the model it was asked for.** The requested provider, model and effort stay on the session record while it waits in the queue; the free-only gate re-resolves them against the live catalog when the start runs, and a move (a paid, unknown, dead or delisted model) is recorded on the session (`modelFallback`: what was asked, where it runs and why) instead of silently replacing it.
- **A short model id resolves inside the provider it was asked for**, never globally: `hy4-flash-free` on OpenCode becomes `opencode/hy4-flash-free` and is saved as that full id. An id that matches several models, or none, is refused with the full references instead of being replaced by another model.
