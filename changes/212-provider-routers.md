---
section: added
---

- **Provider/model routers (FreeLLMAPI, 9Router, LiteLLM…).** Settings → Providers → Routers adds an OpenAI-compatible endpoint: its models join the model picker as full `<router>/<model>` ids and run through OpenCode, and its API key is kept in the OS keychain, never in settings, transcripts or logs. The model list is read from the router's `/models` endpoint and cached, so the picker keeps it while the router is down; a router that can't be reached marks its models unavailable with the named error, like any disconnected sub-provider. Add, edit, test the connection and remove routers there; a key is never shown back.
