---
section: added
---

- **Project tech debt view.** A project's **Tech debt** tab aggregates what its synced GitHub data already says: open issues by label and age, stale pull requests and red CI, plus the open findings imported from issue checklists. Importing an issue reads its body from the existing sync (no GitHub call) and parses `- [ ] LOW: path/file.ts:12 what is wrong` lines into findings keyed by source and a stable id, so importing the same issue again never duplicates one; a finding can be marked fixed or dismissed locally.
