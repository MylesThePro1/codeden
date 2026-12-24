---
section: fixed
---

- **Spend counts while agents work.** A Claude Code turn only counted once it ended, so a long one could run past the factory's daily budget and an item's spend cap, and one that was stopped or crashed never counted at all: not in limits, costs or reports. Now every finished model response counts, subagents included, and the cap stops an item in the middle of a turn. When the turn ends, Claude's own figures replace the count.
- **Usage after a restart.** The first Claude Code turn of a resumed or forked conversation could count its earlier turns again. A Codex turn from before a restart could shrink to its last response in reports, or count again in a fork. Turns on Cursor and Antigravity CLI now count when they are stopped, if the agent reports their tokens. What each agent reports, and when, is in [Usage and costs](docs/usage-and-costs.md#while-an-agent-works).
- **Estimated costs of new and small models.** A new Claude version took the price of an older one whose name it starts with, so Opus 5.6 was priced as Opus 5. An unknown version now takes the newest price of its family. Haiku 5.5's higher price for prompts over 100,000 tokens is counted too.
- **Work past midnight counts on both days.** A turn that ran past midnight counted on one day only. Now each day gets what was used on it, in reports, budgets and the factory's daily budget, and the turn keeps one total.
- **Budget alerts don't get lost.** A budget crossed just before midnight, or just before CodeDen stopped, now still raises its alert. Checking a monthly budget no longer holds up the server when the month has many turns.
- **Partly priced turns say so.** A turn that used one model with a price and one without showed only the first one's cost. It now says that a part isn't priced.
