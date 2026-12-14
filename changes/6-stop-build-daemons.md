---
section: changed
---

- **Build daemons stop with their session.** When a session in its own worktree ends, CodeDen now also stops the Gradle daemons it started, and the Kotlin daemons that session started, instead of leaving a dozen JVMs holding memory for hours. Only daemons that session started are considered, only idle ones are stopped (the daemon status is re-checked immediately before ending any), and nothing is stopped while any Gradle daemon is busy: daemons are shared between sessions, and a running build never loses its compiler. Processes are chosen by their main class and pid, never by program name.
