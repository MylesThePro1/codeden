# Usage and costs

CodeDen keeps a ledger of every turn's usage across every provider, project and kind of work, and turns it into reports you can trust: each figure says where it came from.

Open **Usage** in the sidebar.

![The usage report](images/usage-reports.png)

## The ledger

Every turn records a **usage delta**, computed from the provider's own numbers (Claude reports cumulative session totals, so CodeDen stores the per-turn difference; OpenCode reports every model call with its tokens and cost, so a turn is their sum, subagents included):

- input, output, cache-read and cache-write tokens, and reasoning tokens where reported;
- cost in USD;
- the session, project, provider, model, role (orchestrator, PM or agent), who started it, the automation (if any) and the time.

The ledger lives in your local database, never anywhere else.

## Honest cost labels

| Label | Means |
|---|---|
| **Reported** | The provider returned a USD cost for the turn |
| **Estimated** (shown with ≈) | Tokens multiplied by the price table for that model |
| **API-equivalent** | You're on a subscription login (claude.ai, ChatGPT, Cursor or a Google login in Antigravity CLI): this is what the same work would cost on API credits, not what you're billed |

The billing mode comes from how each CLI reports its login: API keys and console accounts are pay-per-token; claude.ai, ChatGPT and Cursor logins are subscriptions (a Cursor API key bills your Cursor plan too). For Antigravity CLI, a reported Google OAuth login counts as a subscription. An API key or Agent Platform login counts as API usage. If the CLI does not identify the method, billing is unknown. OpenCode reports how each of its providers is connected (API key, OAuth, environment).

### The price table

CodeDen bundles list prices for current Claude and OpenAI models, taken from the providers' pricing pages. Open **Prices** on the Usage page to see them and to add or override a model's price; your entries win over the bundled table. Turns whose model has no price and no reported cost are counted as **unpriced**, so a missing price never hides spend silently.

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
- Each **project page** has a spend card (today, 7 days, this month).
- The **factory budget meter** reads from the same ledger, so the factory's limits and your reports always agree.
- The factory panel's **Scorecard** shows the cost per merge of each builder and reviewer, by provider and model, from the same ledger and with the same labels (see [the scorecard](software-factory.md#the-scorecard)).

## Rate limits

CodeDen records each provider's limit status as the provider reports it: Claude's 5-hour and weekly windows, and Codex's rate-limit snapshots. The Usage page shows how much of each window is used and when it resets. When a window reaches **85%** (configurable) you get an inbox item, before you hit the wall.

## Budgets and alerts

Add budgets on the Usage page:

- **Daily** or **monthly**, for **all projects** or one project, in USD.
- A **warning** share (default 80%) and the limit itself. Crossing either raises an inbox item and a notification, once per budget and period.

Budgets are alerts; they don't stop work. To hard-stop autonomous work on spend, use the [factory's daily budget](software-factory.md#settings-and-limits).

## Where it's stored

| | |
|---|---|
| Ledger | `~/.codeden/codeden.db` |
| Prices, budgets, warning level, timezone | `~/.codeden/usage-settings.json` |

## API

The local API (install token as a bearer token) exposes the same data: `GET /api/usage/report?from=YYYY-MM-DD&to=YYYY-MM-DD` (optional `projectId`, `provider`, `model`, `role`), `GET /api/usage/export.csv`, `GET /api/usage/limits`, `GET /api/usage/budgets`, and `GET` / `PUT /api/usage/settings`.

`GET /api/diagnostics` is a read-only counts read-model: sessions per provider, and tool-call latency percentiles (p50, p90, p95) computed only from calls that report a duration, beside the sampled and total call counts and their coverage.
