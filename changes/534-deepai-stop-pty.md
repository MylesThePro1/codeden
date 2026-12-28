---
section: fixed
---

- **DeepAI sessions stop the agent, not just its client.** Stop now runs the CLI in its own terminal and sends it a Ctrl+C, which the client answers by interrupting the agent behind it; only if it stays on past three seconds is its process tree ended. The session reports when it could not confirm the agent stopped (`interruptOutcome`).
