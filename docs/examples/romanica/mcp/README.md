# Romanica MCP presets

Each file is the same registration shape CodeDen's MCP rail uses: a `mcpServers` object
whose entries are `{ "type": "stdio", "command", "args", "env" }` for a local server, or
`{ "type": "http" | "sse", "url", "headers", "bearerTokenEnvVar" }` for a remote one
(`packages/contracts/src/agent-config.ts`, explained in `docs/web-toolchain.md` §9).

| File | Tool | What it is for | Secrets it reads |
|---|---|---|---|
| `ashlar.json` | Ashlar | Live Paper server control: survey terrain, render, build, inspect blocks, snapshot/restore regions, run console commands | `MC_PLUGIN_URL`, `MC_PLUGIN_TOKEN` |
| `pterodactyl.json` | Pterodactyl wrapper | Panel deploy loop: power, console, files and backups through the Client API | `PTERO_URL`, `PTERO_CLIENT_KEY`, `PTERO_SERVER` |
| `paynow.json` | PayNow wrapper | Store operations: products, coupons, orders, subscriptions, gift cards and a revenue summary | `PAYNOW_API_KEY`, `PAYNOW_STORE_ID` |
| `mineflayer-testbench.json` | Mineflayer testbench | Bot-driven gameplay tests: login, commands, GUIs, economy and anti-cheat false positives against your own server | `MINEFLAYER_TESTBENCH_URL`, `MC_HOST`, `MC_PORT`, `MC_USER`, `MC_VERSION` |

Rules:

- **Never a literal key.** Every value is an environment reference; set the real values in
  your shell or CodeDen's secret storage, never in a committed file.
- `${env:VAR}` is the placeholder convention here. Client expansion differs: Claude Code
  expands `${VAR}` in `.mcp.json` env values, OpenCode uses `{env:VAR}`, Codex reads
  `bearer_token_env_var` for HTTP servers and takes stdio env values as written. Use your
  client's syntax and keep the same variable names.
- The `args` paths are placeholders for your own wrapper checkouts; adjust them.
- The wrappers are yours to run: CodeDen bundles none of this code and hosts no
  credentials.
