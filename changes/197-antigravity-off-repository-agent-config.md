---
section: security
---

- **Antigravity CLI starts off, and a repository's own agent config needs your yes.** Antigravity CLI is off by default in Settings → Providers until you turn it on; detection still reports whether `agy` is installed, missing or broken. Separately, a session no longer starts in a workspace that carries its own `.agents/settings.json`, `.agents/hooks.json` or `.agents/mcp_config.json` (which can change the CLI's permissions, run hooks and start MCP servers) until you allow "Use a repository's own agent config" in Settings → Providers. The message names the files it found, and turning the allowance off again brings the check back.
