---
section: security
---

- **Agent CLI updates are hardened.** Settings › Updates offers a newer Claude Code, Codex or OpenCode release only once it has been public on npm for 48 hours, installs it with `--ignore-scripts` when the release declares no install script of its own, and runs only an update command that names that release. A tool whose own updater picks a release itself is now updated from a terminal.
