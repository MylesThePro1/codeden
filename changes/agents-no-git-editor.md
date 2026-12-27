---
section: fixed
---

- **Agents no longer open your editor.** When an agent ran `git commit` or a merge without a message, git opened your own editor, such as VS Code, and the agent waited until you closed it. Git now never opens an editor for an agent. Your own terminals are unchanged.
