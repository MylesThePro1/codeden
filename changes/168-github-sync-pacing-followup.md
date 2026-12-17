---
section: fixed
---

- **GitHub sync pacing reads the right rate-limit bucket.** Pacing now follows whichever of the core/GraphQL quotas is closer to exhaustion (a headerless GraphQL response counts as GraphQL, and a late response can't overwrite a fresher bucket snapshot), a rate-limit pause survives a restart and stays shown until the first successful sync after the reset, and a comment fill the API refuses is surfaced instead of silently degrading.
