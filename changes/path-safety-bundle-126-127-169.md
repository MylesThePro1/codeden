---
section: security
---

- **File editors refuse `.git` by any case, and by the real path.** A write to `.GIT`, `.Git` or a nested `.GIT` folder (the same folder as `.git` on Windows and macOS), or to a link inside the allowed root that points into `.git`, is now refused with `path_blocked`. Agent-config and MCP config writes check the resolved path too, so a link cannot pass a file off as an allowed one or redirect a write out of its folder.
- **`git push` never reads a remote or branch as an option.** The push API refuses a remote that starts with `-` (400 `bad_request`), the runner refuses a dash-leading remote or branch before starting git, and git is always given `--` before the remote and refspec.
