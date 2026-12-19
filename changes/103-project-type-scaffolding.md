---
section: added
---

- **Detected project types get starter checks.** Paper plugins, Minecraft mods, desktop launchers (Electron/Tauri) and web apps are recognised from their marker files, and the New session view offers starter `.codeden/project.json` checks for the type it found ("Detected: Paper plugin (paper-plugin.yml) — apply starter checks?"), with the snippet editable before you apply it. Nothing is written until you apply it, existing checks are never overwritten without asking, a dismissed suggestion stays dismissed for that project in your browser, and `codeden doctor` warns when a detected type has no checks configured.
