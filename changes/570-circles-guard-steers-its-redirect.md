---
section: added
---

- **The circles guard stops and redirects looping agent turns, and steers the redirect when the provider allows it.** While an agent session runs a root turn, the same command failing 3 times in a row gets the turn carded and stopped, and one file edited 6 times in a turn is carded as churn; at the turn's end CodeDen sends its own redirect message (name the cause, change one thing, report the blocker), at most 3 in a row per session, cards only after that, with a clean turn resetting the count. On a provider whose capabilities report steering, the redirect goes out mid-turn as a steer instead — the churn turn keeps running, and the circle verdict still stops the turn — so the guidance lands while the agent can still act on it; other providers get the redirect after the turn ends, as before.
