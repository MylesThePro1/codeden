---
section: security
---

- **An agent's typing can't land on a site it hasn't seen.** When a page redirected, closed itself, reused a popup or let an embedded frame take the keyboard between two of an agent's steps, what the agent typed next went to the page that was there instead. Agents now only type, click, press keys or run scripts in the page they last looked at. After a change to another site nothing is sent, and the agent is told what happened and to read the page first. The page has to confirm every click and key, so one that went elsewhere is reported instead of passing as done, and a click isn't finished there. Moving on within the same site works as before. Helpers that share a session's browser each have their own view.
