---
section: added
---

- **The Merge button's conflict fixer has a switch.** Settings → Sessions → "Fix merge conflicts from Merge" turns off starting a fixer session when a merge is attempted on a conflicting pull request. It is on by default; each fixer is an agent session, so it costs provider usage like any other turn. A merge GitHub refuses for conflicts now starts the fixer too (the pull request is read again first), and the factory no longer counts such a refusal against the pull request's stuck budget: its own conflict repair takes it.
