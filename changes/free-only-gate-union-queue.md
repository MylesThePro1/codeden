---
section: fixed
---

- **Sessions wait for a free model instead of failing.** The free-models-only gate now reads the union of free models across every configured free provider (OpenCode and OpenCode Go), so a free model on one is found even when the other lists none. When nothing free is listed, the session (or queued message) waits with a clear reason and retries with backoff as the catalog refreshes: it is never marked failed and never falls back to a paid model. Dead, unavailable and unknown-free models are skipped for the next free one, keeping the session's work.
