---
section: added
---

- **Idle sessions free their processes.** Until now only OpenCode sessions closed their server while idle; Claude, Codex, Cursor and Antigravity sessions kept a live agent process for as long as the runner hosted them, so hundreds of retained sessions held hundreds of idle processes. Now every provider whose resume is faithful can suspend: after 15 idle minutes (Settings → General → Agent sessions; zero turns it off) the runner ends the process, and your next message resumes the same conversation — never during a turn, an open approval or question, a running subagent, or other background work. The orchestrator and project managers are exempt, and when free memory falls below a reserve (4 GiB by default) idle sessions suspend oldest first. The turn that resumes a session says so in a short notice.
