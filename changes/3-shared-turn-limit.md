---
section: added
---

- **A shared turn limit.** `Settings → General → Agent sessions → Turns at once` caps how many agent turns run at once across every project and runner, and the default, **Automatic**, follows free memory and processor cores: it keeps a memory reserve free and allows one turn per 512 MB, up to one per core. The orchestrator and project managers stay outside it. A turn beyond the limit waits, oldest first, and its session says why and its place in line instead of a silent "Starting"; no project takes every slot while another project waits. Follow-ups, review rounds, compactions and queued messages need a slot too, and the line survives a restart.
