---
section: added
---

- **Gitea and Forgejo projects (read-only).** A project whose `origin` is on a Gitea or Forgejo server (a `tea` login, a host in settings, or the public instances) now syncs its issues, pull requests, reviews and commit statuses into CodeDen's issue and PR lists and work queue. Tokens come from your `tea` login or the keychain's `gitea.token`; CodeDen stores none of its own. Writing back to Gitea, the factory and Docker sandboxes stay GitHub-only for now.
