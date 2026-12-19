---
section: fixed
---

- **Storage & runners opens at once.** The page waited for a full scan of every workspace, including a git inspection per workspace on the runner, so it could sit on "Measuring storage…" for hours. It now shows the last measurement immediately with its timestamp, fills rows in as a background scan finishes them, and has a **Measure now** button. Leaving the page stops the scan, an unchanged workspace is not walked again, and a workspace outside the managed folders is never scanned.
