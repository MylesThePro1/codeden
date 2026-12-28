---
section: changed
---

- **Agents stop less often for approvals nobody should see.** Every CodeDen prompt now tells agents to edit files with their file-editing tool instead of inline scripts (`python3 - <<EOF ...`, `sed -i`, `perl -pi`) and to use literal paths (no variables, no `cd $var`) in shell commands that write, move or delete files. Those commands can't be told apart from risky ones, so they stopped for the user's approval at every level, including Unrestricted; file-tool edits inside the worktree are already approved, so the work no longer waits on a question.
