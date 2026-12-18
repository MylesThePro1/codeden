---
section: fixed
---

- **MCP stdio servers on Windows.** The runner now starts them with cross-spawn 8: `.cmd` shims such as `npx` run by their resolved path with echo off, and their arguments are escaped for cmd.exe. A command that cmd.exe cannot run safely (it contains `"`, `^` or `%`, or ends with a dot) is reported with a clear message instead of a confusing failure.
