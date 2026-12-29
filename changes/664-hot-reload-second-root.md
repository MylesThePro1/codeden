---
section: fixed
---

- **Dev server hot reload no longer breaks the page.** A hot update re-ran the app's entry on a page that was still live: React was asked for a second root on `#root` (warning, then a `removeChild` error into the error boundary) and realtime and theme subscriptions ran twice. The entry now keeps its root, query cache and client across hot updates and replaces the old subscriptions with the new ones, so the page stays usable until its reload.
