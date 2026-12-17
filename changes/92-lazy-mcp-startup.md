---
section: added
---

- **Lazy MCP startup and per-tool output budgets, where CodeDen hosts the server.** Servers CodeDen injects into a session on a provider that declares it now start only on their first tool call — `tools/list` is answered from the listing a Test (or an earlier run) cached — and stop after five idle minutes or when the session ends. Tool results longer than 32,000 characters per text block are truncated before they reach the agent, with a notice naming the file that holds the full output, linked as an artifact in the transcript. Providers that load MCP servers from their own config files keep starting them themselves; their servers are unchanged and **What's loaded** still lists them as configured.
