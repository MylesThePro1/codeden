---
section: fixed
---

- **The desktop app now quits even when shutdown hangs.** The quit watchdog no longer stands down when Electron closes the app's Node handles before native shutdown finishes: on macOS and Linux it keeps waiting until the app is really gone, ends it only while it is still the parent process, and leaves a named line in `desktop.log` when it has to. The server is still stopped gracefully (shutdown request, then SIGTERM, then SIGKILL) before any forced exit.
- **A slow desktop server start is no longer killed at 60 seconds.** The server gets a bounded 5-minute startup deadline (released builds under translation took 81-96 seconds to start), and when it expires the app says so with the log location and stops the server gracefully instead of killing it outright.
- **The runner bundle is found from the installed location, and a missing one is explained.** An installed package or a packaged desktop app never falls back to a checkout's source path (and a `node_modules` path is never read as a checkout); when `runner.js` is missing, the message names the build and says whether to reinstall the app/package or build the checkout.
