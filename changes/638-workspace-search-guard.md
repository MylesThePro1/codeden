---
section: fixed
---

- **Agents keep searches inside their workspace.** Agent instructions now forbid running `find`, `grep`, `rg`, `fd`, `ls`, `du` or `tree` over a drive root, the home folder, CodeDen's home or any other folder outside the workspace. On every provider, the runner watches the processes an agent starts (also through `sh -c`, `cmd /c` and PowerShell wrappers) and ends a search whose starting path is outside the workspace once it has run for two minutes, telling the agent with a warning notice in the transcript and a `codeden` message so it can narrow the search; command lines are never logged or reported. Searches inside the workspace keep their existing ten-minute runaway limit.
