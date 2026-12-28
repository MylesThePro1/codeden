---
section: added
---

- **Agents can declare the repository paths they are changing.** The project-scoped `claim_paths` MCP tool claims or releases normalized, deduplicated repository-relative paths for the calling session. It records claim and release events in live path ownership without removing factory-derived claims, and its claims are released when the session stops or is archived or the project is archived.
