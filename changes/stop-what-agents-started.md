---
section: fixed
---

- **Stopping an agent leaves your own programs alone.** In a session's own worktree, stopping it also ended a browser, an app or a database that the agent had opened. A stop now ends the agent, its MCP servers and what runs from its worktree, and nothing else. In your project's own folder it ends the agent and its MCP servers, and no more. Closing CodeDen follows the same rule.
- **An agent ends the command it is running before it stops.** CodeDen interrupts its turn first, so a long `npm test` no longer goes on after the agent is gone. If a command may still be running, the session's transcript names it.
- **A message sent right after a stop starts the session again, and it shows.** The session could stay "stopped" on screen while a new agent worked on the message, without CodeDen's tools. Stopping a session while a message is on its way now really stops it.
- A session that was started again right after a stop could lose its new agent on Linux and macOS.
- When a program that should have ended with an agent may still run, the session's transcript says so, and CodeDen looks again.
