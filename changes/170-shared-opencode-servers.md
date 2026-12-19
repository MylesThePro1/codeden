---
section: changed
---

- **OpenCode sessions share their server.** Each OpenCode session used to start its own `opencode serve`, so a runner with 20 sessions held 20 servers (about 7.7 GB on the measured Windows box); now the sessions whose server settings match share one (about 0.5 GB at 20), while each keeps its own folder, permissions, model, login and MCP servers. A session that stops or goes idle releases only its own claim, the server closes with the last one, a crashed server is replaced and its sessions resume, and an idle server leaves no process behind.
