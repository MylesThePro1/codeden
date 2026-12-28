# Usage and costs

CodeDen keeps a ledger of every turn's usage across every provider, project and kind of work, and turns it into reports you can trust: each figure says where it came from.

Open **Usage** in the sidebar.

![The usage report](images/usage-reports.png)

## The ledger

Every turn records its own usage, computed from the provider's numbers (Claude reports cumulative totals when a turn ends, so CodeDen stores the difference; OpenCode reports every model call with its tokens and cost, so a turn is their sum, subagents included):

- input, output, cache-read and cache-write tokens, and reasoning tokens where reported;
- cost in USD;
- the session, project, provider, model, role (orchestrator, PM or agent), who started it, the automation (if any) and the time.

The ledger lives in your local database, never anywhere else. A turn that runs past midnight counts on each day for what it used that day, and still shows as one turn with one total. Agents keep working while the CodeDen server is stopped or restarts: what they use meanwhile counts on the day the server hears of it.

### While an agent works

A turn counts as it goes, not only once it is done, so costs, reports, budgets and the [factory's limits](factory-loop.md#spend-per-item) see a long turn while it runs. When the turn ends, the provider's final figures replace what was counted until then; nothing is added twice. How much is seen, and when, depends on what each agent reports:

| Agent | While a turn runs | A turn that is stopped, fails or crashes |
|---|---|---|
| **Claude Code** | Every finished model response, subagents included. The cost is estimated (≈) until the turn ends, then Claude's own figure replaces it | Keeps every response so far, at an estimated cost. If Claude Code still confirms the stop, its exact figures replace them |
| **Codex** | Every finished model response. Sub-agents count as turns of their own. The cost is always estimated | Keeps every response but the one it was cut off in, which Codex doesn't report |
| **OpenCode** | Every finished step with its cost, subagents included | Keeps every finished step |
| **Cursor, Antigravity CLI** | Only how full the context is. They report tokens when the turn ends | Counts only when the agent answers the stop with its figures (CodeDen waits a moment for them). After a crash the turn counts nothing |

Some of Claude's usage shows later than the rest, or not at all in a turn that is stopped:

- **A working subagent's output** is read from its transcript about every 30 seconds, and again when it finishes. Its input and cache tokens count at once.
- **Calls Claude Code makes on its own**, such as the summary when it compacts the conversation, are only in Claude's final figures. A turn that is stopped or crashes without them never shows those calls.
- **The surcharge of fast mode** is only in Claude's final cost too. Until then, and for good in a turn that ends without it, the estimate uses the standard price, which is too low.

A background subagent that works on after its turn ended shows on that turn, and moves to the next one when that starts, where Claude counts it.

## Honest cost labels

| Label | Means |
|---|---|
| **Reported** | The provider returned a USD cost for the turn |
| **Estimated** (shown with ≈) | Tokens multiplied by the price table for that model |
| **API-equivalent** | You're on a subscription login (claude.ai, ChatGPT, Cursor or a Google login in Antigravity CLI): this is what the same work would cost on API credits, not what you're billed |

The billing mode comes from how each CLI reports its login: API keys and console accounts are pay-per-token; claude.ai, ChatGPT and Cursor logins are subscriptions (a Cursor API key bills your Cursor plan too). For Antigravity CLI, a reported Google OAuth login counts as a subscription. An API key or Agent Platform login counts as API usage. If the CLI does not identify the method, billing is unknown. OpenCode reports how each of its providers is connected (API key, OAuth, environment).

### The price table

CodeDen bundles list prices for current Claude and OpenAI models, taken from the providers' pricing pages. Open **Prices** on the Usage page to see them and to add or override a model's price; your entries win over the bundled table. Tokens of a model with no price and no reported cost add nothing to a cost, and a turn with any of them is counted as **unpriced**, also when its other models have a price ("part not priced"), so a missing price never hides spend silently.

How an estimate is made:

- **Versions.** A price covers its model's dated ids (`claude-opus-5-5-20261215`), never another version. A version newer than the table, such as a next Opus, is estimated at the price of the newest one the table has in its family, so its work counts toward limits in USD instead of as $0. That is a guess: if the new model costs more, a limit acts late. Claude's own cost replaces it when a turn ends; for other agents, add the price when you know it. A family the table doesn't have at all is **unpriced**.
- **Large prompts.** Haiku 5.5 costs five times as much for a call whose prompt is over 100,000 tokens. While a Claude turn runs, and for its subagents, each response is priced by its own size. Where only a turn's total is known, the cost the provider reports counts, or the lower price when it reports none.
- **Cache writes that last an hour** cost twice Claude's input price, and are priced so.

If you add your own price for a model, it counts for all of its calls and cache writes.

OpenCode usually reports each turn's cost itself. When it doesn't (OpenCode's free models, or a provider it has no prices for), OpenCode model ids such as `anthropic/claude-opus-5-5` and `openai/gpt-5.5` are priced from the Claude and OpenAI rows; other vendors' models are unpriced unless you add a price for the full id under provider `opencode`.

Cursor bills through your Cursor plan and reports no prices, so its turns show the token counts and context use the CLI reports (when it reports them) and count as **unpriced**. Add a price under provider `cursor` if you want an estimate.

Antigravity CLI reports token usage over ACP. Add prices under provider `antigravity` for your models to see estimates. Without prices, the turns are **unpriced**.

## Free models only

This fork runs agents only on FREE models of OpenCode, OpenCode Go and the providers set up in Pi: a paid model is never selected, for any role, helper, retry, fallback, automation or factory session. The allowlist is read from the live provider catalog on every selection, never from a fixed list, and a model whose free status is unknown is treated as not free (blocked rather than assumed free).

- A blocked model falls to the **next free model of the same provider**, then to a free model of **any other configured free provider** (the union of OpenCode and OpenCode Go), keeping the session's history, branch and task; it never moves to a paid model. When no free model is listed anywhere, the session is **queued** with the reason and retried with backoff as the catalog refreshes - it is not failed, and nothing paid runs meanwhile. A queued message waits the same way.
- **Other free providers** run through Pi: any model Pi lists at **no cost**, from a provider you signed in to there or added to `~/.pi/agent/models.json` with a `cost` of 0. CodeDen uses them only where you **name** one (a role's model list, a session, the factory's reviewer), never as an automatic pick or fallback, because their free allowances are small.
  - **OpenRouter:** only the ids ending in `:free`.
  - **Google:** only the Gemini models with a free tier. **Use a key whose Google project has no billing account.** With billing linked, Google charges for the same models and CodeDen can't tell.
  - A `cost` of 0 in `models.json` is your word that the model is free: CodeDen believes it.
- A queued session keeps the **provider, model and effort it was asked for** on its record. It is re-resolved against the live catalog when it starts; when it has to move, the session records `modelFallback` (what was asked, where it runs and why), so the change is never silent.
- A **short model id** is resolved inside the provider you asked for, and saved as its full `<provider>/<model>` id. One that matches several models, or none, is refused with the full references - it is never quietly replaced by another model.
- Models known to be dead right now (`deepseek-v4.1-flash-fast`, `kimi-k3.1-pro-fast`) are listed with the reason and are not offered until they return.
- The model picker marks free models with a **Free** badge, and Settings refuses to save a non-free default.
- How many concurrent free-model turns one machine took, and what it implies for CodeDen's limits, is a dated snapshot in `docs/free-model-limits.md`.

## Reports

- **Range:** today, 7, 30 or 90 days, or a custom range, in your timezone.
- **Totals:** cost, tokens, cache hit rate, average cost per session and per merged PR.
- **Daily spend chart**, stacked by **provider**, **model**, **project**, **role** or **started by**, in cost or tokens. **Click a bar** to drill into the sessions behind it.
- **Breakdown table** for the chosen dimension: share of spend, cost, tokens, turns and sessions.
- **Top sessions** by cost.
- **Automation and factory spend**, per automation.
- **Export CSV** of the ledger rows in range.

### In context

- Each **session header** shows its cost and tokens; each **turn footer** shows what that turn took.
- Each project's **Sessions** tab shows what it spends (today, 7 days, this month).
- The **factory budget meter** reads from the same ledger, so the factory's limits and your reports always agree.
- The factory panel's **Scorecard** shows the cost per merge of each builder and reviewer, by provider and model, from the same ledger and with the same labels (see [the scorecard](software-factory.md#the-scorecard)).

## Rate limits

CodeDen records each provider's limit status as the provider reports it: Claude's 5-hour and weekly windows, and Codex's rate-limit snapshots. The Usage page shows how much of each window is used and when it resets. When a window reaches **85%** (configurable) you get an inbox item, before you hit the wall.

For OpenCode Go, the Usage page estimates the $40 per 5 hours, $100 per week and $200 per month windows (the monthly period renews on the 11th) from the provider-reported costs in the usage ledger for `opencode-go/*` models. These readings are labelled as an estimate from CodeDen's own records: use outside CodeDen is not counted, so they read lower than OpenCode Go's dashboard. Capy, Freebuff, freecode, DeepAI and Freepi show a reading only when their own tool reports one locally; CodeDen neither invents a reading nor calls an undocumented endpoint for them.

## Budgets and alerts

Add budgets on the Usage page:

- **Daily** or **monthly**, for **all projects** or one project, in USD.
- A **warning** share (default 80%) and the limit itself. Crossing either raises an inbox item and a notification, once per budget and period, within about 15 seconds. One crossed just before midnight, or before CodeDen stopped, is still raised, and says which day or month it was for.

Budgets are alerts; they don't stop work. To limit what autonomous work spends, use the factory's limits: the [daily budget](software-factory.md#settings-and-limits) stops it from starting new work, and the [cap per item](factory-loop.md#spend-per-item) stops an item's agents in the middle of a turn. Both read this ledger, so they see what it sees: see [While an agent works](#while-an-agent-works).

## Where it's stored

| | |
|---|---|
| Ledger | `~/.codeden/codeden.db` |
| Prices, budgets, warning level, timezone | `~/.codeden/usage-settings.json` |

## API

The local API (install token as a bearer token) exposes the same data: `GET /api/usage/report?from=YYYY-MM-DD&to=YYYY-MM-DD` (optional `projectId`, `provider`, `model`, `role`), `GET /api/usage/export.csv`, `GET /api/usage/limits`, `GET /api/usage/budgets`, and `GET` / `PUT /api/usage/settings`.

`GET /api/diagnostics` is a read-only counts read-model: sessions per provider, and tool-call latency percentiles (p50, p90, p95) computed only from calls that report a duration, beside the sampled and total call counts and their coverage.
