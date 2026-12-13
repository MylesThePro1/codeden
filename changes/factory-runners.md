---
section: changed
---

- **Run factory audits on the assigned runner.** Remote builds must pass the configured audit on a clean checkout at the pull request revision. The factory accounts for runner credentials and capacity, pauses finished Boxes and can automatically back up and delete clean ones when enabled.
- **Protect active runners.** CodeDen checks for a competing server using the same home and locks each remote Box connection. Storage keeps observed monthly compute usage across Box deletion and flags incomplete billing data.
