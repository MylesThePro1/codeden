---
section: added
---

- **Agents read and drive the session browser in fewer, smaller steps.** `browser_find` looks for elements by text or role instead of reading the whole page, `browser_batch` runs several steps in one call (a form filled in and submitted) and stops at the first that fails, `browser_tabs` opens, switches and closes tabs and goes back, forward and reloads, and `browser_hover` opens hover menus. `browser_snapshot` can read one part of a page, and folds the biggest parts of a very big one instead of filling the agent's context. `browser_logs` can return only errors and failed requests.
- **The browser panel's toolbar tells you more.** Back and Forward are dimmed when there is nowhere to go, Reload turns into Stop while a page loads, and the address bar leaves out `https://` (and `http://` on your own machine) until you click it. New buttons add a screenshot of the page to your message and open a new tab, and **Open in my browser** in the ⋯ menu opens the page in your own browser. In a narrow panel and on phones the address keeps the room, and the extra buttons are in the menu.
