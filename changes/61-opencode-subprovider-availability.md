---
section: fixed
---

- **OpenCode models whose provider isn't connected are marked unavailable in the model picker.** When only one OpenCode sub-provider is signed in (say Anthropic), models under the others (say OpenAI) now show as unavailable with `opencode auth login` as the fix, instead of looking ready and failing when a session starts on them. Models under connected sub-providers stay usable, and factory work skips the unavailable ones.
- **A model-access denial (HTTP 403) is no longer reported as "isn't signed in".** When a key lacks access to a model ("model not allowed for this key", "forbidden"), the failure now says the key does not have access to the model and that signing in again won't fix it, instead of asking you to run `opencode auth login`. A genuine expired sign-in (401) is still reported as not signed in.
- **Signing in to OpenCode again now ends the factory's sign-in skip straight away.** When you re-run `opencode auth login` for the same provider after a sign-in failure, the factory no longer keeps skipping those models until the next safety retry: a fresh check that sees the provider connected again (or its credential replaced) clears the skip. Pressing **Check now** also clears it, even when detection still shows the same login.
