---
section: fixed
---

- **OpenCode Zen free models that run out for a while now wait, not fail.** When a Zen (`opencode/`) free model's allowance is used up, OpenCode answers that it is "Free usage limit reached" and says when it resets. CodeDen treats it as a usage limit on that one model: the session retries at the reset or moves to another model, and OpenCode Go models are unaffected.
- **OpenCode 2.6.6's own session and worktree tools are off in CodeDen sessions.** Code Mode's `execute` tool offers `tools.opencode.session.create` and `worktree_create`, and its tool search does not list CodeDen's tools, so PMs concluded CodeDen was disconnected and started sessions that ran outside CodeDen (no worktree, checkpoints, autonomy policy or free-model rule, and never shown in the app). CodeDen's guard plugin now refuses those calls, direct or inside a script, and names the CodeDen tool to use instead; reading tools such as `worktree_list` still work.
