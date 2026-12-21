---
section: added
---

- **Tech debt per project.** A project's page has a Tech debt tab: open and stale issues by label and age, stale and red-CI pull requests with real counts, and one ledger of findings imported from a GitHub issue's LOW checklist. Importing the same issue again adds only new lines (source identity + external id), and a finding's fixed or dismissed status is local, so a re-import never overwrites it.
