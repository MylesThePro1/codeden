---
section: fixed
---

- **Process clean-up when PowerShell is not on PATH.** CodeDen now finds PowerShell in its usual place under `%SystemRoot%` first, then on PATH, then `pwsh`, and finds `taskkill` the same way. A launcher with a minimal PATH no longer leaves a session's processes running, and `codeden doctor` and setup warn when process listing does not work.
