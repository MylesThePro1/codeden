---
section: changed
---

- **Build daemons stop with their session.** When a session in its own worktree ends, CodeDen now also stops the Gradle daemons it started, and the Kotlin daemons it started alongside them (including one that detached from its Gradle daemon), instead of leaving a dozen JVMs holding memory for hours. Only daemons that session started are considered, on every platform; only idle ones are stopped, re-checked immediately before the kill, and nothing is stopped while any Gradle daemon is busy: daemons are shared between sessions, and a running build never loses its compiler. Processes are chosen by their main class and pid, never by program name.
