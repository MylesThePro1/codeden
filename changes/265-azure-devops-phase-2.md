---
section: added
---

- **Azure DevOps projects now use the server seam for issue writes, PR details/diffs/merge, evidence attach and session PRs.** A project whose `origin` is Azure DevOps routes issue reads and writes (`getIssue`, `createIssue`, `commentOnIssue`, `labelIssue`, `setIssueState`) through its `IssueTracker`, honoring capability flags, while PR status, details, diff, request-merge and merge go through the Azure service. PR details and diffs list changed files from the latest iteration; Azure supplies no per-file line counts or patch text, so additions/deletions are 0 and patches null.
- **Evidence publishes to Azure DevOps.** `attach_evidence` commits files to the `codeden/evidence` branch with Azure's Git push API and posts one comment on the target PR or work item; the PAT stays only in REST `Authorization` headers.
- **Azure sessions can open pull requests.** `create_pull_request` pushes the session branch through its runner and creates or updates the Azure PR, linking it on the session.
- **Work queue and factory tracking.** Azure-backed projects contribute their synced issues and PRs to the work queue and are labelled `azure`; the factory panel reports tracker `azure` for them (contract enums extended without migrations).
