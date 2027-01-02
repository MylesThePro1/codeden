---
section: fixed
---

- **DeepAI sessions answer again on Windows.** The CLI is DeepAI Code's desktop app, on Windows a GUI app that gets no stdin and no stdout from a terminal, so every turn there printed nothing and ended with "DeepAI Code stopped early". On Windows the CLI now runs on pipes; a run that still stops without a result now says its exit code.
