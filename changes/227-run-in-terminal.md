---
section: added
---

- **Run shell commands from chat.** Shell code blocks (`bash`, `sh`, `shell`, `zsh`, `console`, `terminal`, and blocks with no language) in PM, orchestrator and agent messages get a Run button next to Download and Copy. It opens the bottom terminal and types the command there; blocks of several lines ask first, and `$ ` prompts are left out so output lines never run. It goes through the same policy as a command the agent would run: a risky command waits for your confirmation with the reason shown, and a read-only session (the PM, the orchestrator, a read-only agent) refuses commands that write.
