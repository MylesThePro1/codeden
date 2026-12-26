---
section: added
---

- **Repeating prompts.** `/loop 10m check the build` repeats a prompt in a session. A line above the message box shows how many runs are done and has a Stop button. A run waits while the session is busy, so runs never overlap. A loop ends after 100 runs, after 24 hours, or when three sends in a row fail. It only uses free models unless you name the paid one the session runs on: `/loop 10m --paid <model> <prompt>`.
- **Tool rules.** A project's `pre_tool` hooks can now block a tool call before it runs, on Claude Code and Pi. Sessions on other providers say that the rules are not enforced.
- **Calmer pull request watching.** A watched pull request wakes its session once per change. After five wakes with no new commit the watch pauses, leaves one inbox note, and starts again after the next push.
