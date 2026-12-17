---
section: added
---

- **Azure DevOps remotes, read-only.** A project cloned from Azure DevOps (`dev.azure.com`, a legacy `*.visualstudio.com` URL, an on-prem server, or the `ssh.dev.azure.com` URL) is detected from its `origin`, and the read-only `/api/forges/azure` endpoints list its repositories, pull requests (with builds rolled up as checks), work items and builds. A personal access token is saved in the OS keychain like other secrets and never appears in a URL, log or response. There is no Azure UI, background sync or write path yet.
