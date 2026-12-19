---
section: added
---

- **GitLab through `glab` (first slice).** A project whose `origin` is on GitLab (gitlab.com or a self-hosted host, configured with `CODEDEN_GITLAB_HOSTS` or signed in to `glab`) is detected, and its open issues, merge requests and head pipeline checks can be read on demand. CodeDen never reads or stores a GitLab token: every call is a `glab` process, and the setup checklist checks `glab` and runs `glab auth login`. Read-only for now: creating or merging MRs, approvals and the factories stay on GitHub until the next phases. See [GitLab](docs/gitlab.md).
