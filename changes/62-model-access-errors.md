---
section: fixed
---

- **A model the account can't use is no longer reported as a sign-in problem.** When a provider refuses a model for the account or API key (an HTTP 403 naming the model or a permission, such as "model not allowed for this key"), CodeDen no longer says the provider "isn't signed in" or suggests `opencode auth login`, and the factory no longer keeps that provider backed off until a login changes. The error now says the account has no access to the model and suggests another model or checking its access in the provider's settings. Claude Code results get the same distinction; a 401 or invalid/expired credentials still count as a sign-in problem.
