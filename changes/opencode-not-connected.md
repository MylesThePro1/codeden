---
section: fixed
---

- **OpenCode models no longer look wholly signed out when one provider's login failed.** A factory session that failed to sign in on an OpenCode model such as `openai/gpt-…` used to skip all of OpenCode until the login changed; now only models under that sub-provider (`openai/…`) are skipped, and the sign-in notice says so. Other providers' models on OpenCode keep working.
- **The app no longer sits on “Connecting…” / “Offline” after a dropped realtime connection.** A socket the server accepts but never greets is now closed and retried, a failed snapshot reload after a resync retries instead of leaving the UI marked closed, and the sidebar's Providers line names the realtime socket or the runner when one of them is missing.
