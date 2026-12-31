---
section: fixed
---

- **Usage: DeepAI turns count their cached reads as cache reads.** The DeepAI CLI's result line reports a turn's prompt total with cached reads and writes folded into it, and CodeDen priced all of it at the full input rate, several times the true API-equivalent figure. Turns now take the per-call split (input, cache reads and writes, reasoning and cost) from the CLI's own chat file, falling back to the reported totals when there is none.
- **Usage: the free-model price for GLM-5.3 Flash follows Z.ai's documented price** ($0.15 input / $0.50 output / $0.03 cache read, since September 2026) instead of the older $0.075/$0.25 the price listings still showed.
- **Usage: the report's spend tile says what the figure is made of** — how much was estimated at the models' own list prices and how much is free models at list price, also when the headline reads "API-equivalent cost".
