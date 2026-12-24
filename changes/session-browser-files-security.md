---
section: security
---

- **Agents can't open files from your disk in the session browser.** Agents use the browser without asking for approval, and in the browser CodeDen runs itself (a browser tab, a phone, or the desktop app with **Native browser** off) an address like `file:///...` opened any file your account can read, past the permission level's rules. Both browsers now refuse local files, for agents and in the address bar, and say to serve the folder instead. The desktop app's native views already refused them.
- **Secrets in a page's console stay out of transcripts.** `browser_logs` hides values that look like tokens, passwords and keys in console messages and request addresses.
