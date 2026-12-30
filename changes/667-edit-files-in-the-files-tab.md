---
section: added
---

- **Edit files in the Files tab.** Open a text file, choose **Edit**, and fix it in place — **Save** (also Ctrl/Cmd+S) writes it back through the same guarded write path the agent uses, **Discard** restores the saved content, and a draft survives opening another file or closing the panel. Binary files and files over 1 MB stay view-only, archived sessions refuse writes, and a file changed on disk while editing is flagged instead of overwritten silently.
