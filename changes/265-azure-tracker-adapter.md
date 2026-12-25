---
section: added
---

- **Azure DevOps work items behind the issue-tracker seam.** A project whose `origin` is an Azure DevOps remote now resolves to an Azure tracker: CodeDen lists, reads, creates, comments on, tags and closes work items through the same port the factory uses, and the read-only Azure routes gain the matching issue endpoints. The personal access token stays in the OS keychain and is sent only as a request header. Hierarchy, phases, dependencies and checklists stay off until an adapter implements them.
