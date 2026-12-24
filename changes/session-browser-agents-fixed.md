---
section: fixed
---

- **Agents no longer act on a page before it has reacted.** A click, a typed text or a navigation in the session browser now returns once the page has settled, and says what else changed: a new address, a new tab, console errors, failed requests or a download. Before, it returned at once, so an agent's next look often showed the page as it was before the click.
- **Agents learn why a browser action failed, and sooner.** A click on a button under a cookie banner waited 30 seconds and said only that it timed out. It now gives up after 5 seconds and names what is in the way, or that the element is disabled, hidden or read-only.
- **Agents can look at very long pages.** A full-page screenshot could be too tall for a model to accept or to read. The agent now sees the top 3,000 pixels, and the saved file still has the whole page.
- **The session browser stays quick after a page opens another tab.** The new tab could push the one in use into the background, where each click took over a second longer. Edge's own downloads page no longer turns up as a tab either.
- **The address bar shows the address that failed.** When a page couldn't be reached it showed the browser's internal error address instead.
- **Closing the last browser tab closes the browser.** It used to leave a browser without tabs, where opening an address failed. Opening an address now starts a new tab.
- **Interrupting an agent stops its running CodeDen tool.** A cancellation an agent sent didn't reach a call already running, such as an image being generated, so it ran on.
- **Agents can click small controls they couldn't before.** A checkbox drawn as a switch, with its label on top, was reported as covered. In an embedded page from another site with a border around it, clicks landed beside small controls.
