---
section: fixed
---

- **Worktree removal keeps ignored files beside tracked ones.** Only a whole ignored folder with a build or cache name (`node_modules/`, `dist/`, `build/`) is treated as regenerable output. An ignored file inside a folder that also holds tracked files (a local `build/local.json` next to committed build scripts) keeps the worktree, named in the message, since it may be the only copy.
