---
section: fixed
---

- **Failed sessions no longer keep running after they are archived.** A failed turn leaves its agent running, so that the next message reaches it, but archiving a failed or interrupted session left that agent and its CodeDen tool access in place. A factory archives its failed builders and reviewers as it moves on, so agents and their tokens piled up and memory kept growing. Archiving now stops any session that hasn't ended, the factory's **Stop now** stops failed sessions too, and a runner restart no longer resumes an archived session. Archived sessions that earlier versions left running are stopped by the next cleanup sweep (#760).
