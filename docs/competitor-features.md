# Competitor features survey: ranked shortlist for CodeDen

Survey date: 2026-12-14. Sources are primary only — official docs, changelogs/releases
and source repos. Every competitor claim cites its URL with version or date; undated
docs pages say "current, accessed 2026-12-14". No feature here is copied code: each
shortlisted item is a CodeDen-style reimplementation of an idea (see Licenses).

## CodeDen today (baseline, so gaps are real)

Read first, from this repo: `docs/DESIGN.md`, `docs/workbench.md`,
`docs/orchestration.md`, `docs/agent-config.md`, `docs/usage-and-costs.md`,
`docs/automations.md`, and the `changes/` fragments for merged fork work.

Already shipped and **not** gaps: factory + dark factory with scout/PMs;
multi-project orchestrator/PM delegation (`start_session`, wake-ups, conflict/work-key
checks); per-turn checkpoints with file restore, fork-from-turn, hand-off briefs,
compare-with and line-comment diffs (`docs/workbench.md`); on-demand compaction plus
provider auto-compaction notices (DESIGN §7.1); transcript FTS5 search; per-project
Memory tree over native `AGENTS.md`/`CLAUDE.md`/auto-memory files; MCP server editors
with a Test button and live "What's loaded" state (`docs/agent-config.md`); usage
ledger, budgets and rate-limit windows (`docs/usage-and-costs.md`); automations with
guards; automatic retry after transient failures and **a minute after a usage limit
resets** (DESIGN §7.3 "Automatic retry"); model failover *down* an ordered list
(`changes/2-model-failover.md`, PR #52); approvals tightening
(`changes/17-fewer-approvals.md`, `changes/50-full-autonomy-workspace.md`); Control
page Send once (issue #42, closed) and safe restart (issue #18 done slice);
performance mode for this class of box (`changes/6-limit-heavy-builds.md`). PR #45
(merged 2026-12-14) blocks `may-train` models on private projects — the data policy
every sketch below must respect (its current gate blocks only models *known* to
may-train; `unknown` labels are not blocked today, see §3). In flight, not counted
as gaps or as shipped: model health switch-back-up (issue #80), remaining Control
page slices (issues #30–#37 under the #18 umbrella).

## 1. Per-app findings

| App | Feature (source) | CodeDen today | Gap |
|---|---|---|---|
| Claude Code | Split rewind: restore code-only / conversation-only / both, plus guided "Summarize from here / up to here" — https://code.claude.com/docs/en/checkpointing (current; one VS Code option needs v2.1.339+) | Per-turn checkpoints; restore *files*; fork-from-turn creates a new session; whole-conversation Compact now | No in-place rewind keeping the session, no code/conversation split, no guided partial summarize |
| Claude Code | Idle compaction setting; per-subagent `autoCompactWindow` — https://code.claude.com/docs/en/changelog v2.1.302 (2026-10-16), v2.1.296 (2026-10-09) | On-demand compaction; provider auto-compaction notices; context meter in Details | No idle compaction, no user-set auto-compact window |
| Claude Code | Resume stopped/failed workflows with `p` in `/workflows` — https://code.claude.com/docs/en/changelog v2.1.345 (2026-12-10) | Interrupted turns resume with a "continue" message | No multi-step workflow resume; single-turn only |
| Codex | Persisted goals with automatic continuation, token-budget cap for goals — https://developers.openai.com/codex/config-reference `features.goals`, `goals.max_goal_token_budget` (current) | No session goal (contracts have only factory-vision goals) | No checkable goal + verify-and-continue loop |
| Codex | Memory consolidation gated on remaining rate limit (`memories.min_rate_limit_remaining_percent`, default 25), cheap extract/consolidation models — same config reference | Memory files are edited by hand/inbox-free; Claude auto-memory is displayed | No automatic distillation, and no limit-aware gating for it |
| Codex | `model_auto_compact_token_limit` with `body_after_prefix` scope and post-turn compact threshold — same config reference | Provider-default compaction only | No user threshold for when compaction fires |
| Codex | Subagents with per-role model/effort and `agents.max_concurrent_threads_per_session` cap — https://developers.openai.com/codex/concepts/subagents (current) | Provider-native subagents surface as child threads with cost cards | Parity inside a provider; CodeDen has no cross-provider child from a coding session (see T3 row) |
| OpenCode | Subagents run in background by default, return immediately, report when idle — https://opencode.ai/changelog/v2.3.0 (2026-11-13) | Child threads reflect each provider's own foreground/background behaviour | For providers without background subagents, the parent turn blocks |
| OpenCode | Timed-out shell commands move to background instead of dying; background compaction on by default (unused summaries still cost) — https://opencode.ai/changelog/v2.3.1 (2026-11-18) | Checks run async on a card; agent shell work is turn-bound; session stop kills leftovers (deliberately, after daemon bugs) | No agent background-command registry with completion wake-up |
| OpenCode | Jump-to-message prompt search in-session — https://opencode.ai/changelog/v2.3.0 (2026-11-13) | Global transcript search across sessions (`/search`, palette) | No in-session prompt jump/toC |
| T3 Code | `delegate_task`: a session spawns a child on **any** provider/model, parent waits or keeps working, results batched back; agents may not approve their own requests — https://github.com/pingdotgg/t3code/releases/tag/v0.1.0 (2026-10-15, MIT) | PM/orchestrator/factory can start sessions; a coding session itself cannot delegate cross-provider and receive the result in-turn | **The cross-provider delegation gap** (shortlist #4) |
| T3 Code | Limited state with resume-at-reset / snooze; server-side queue survives limits and restarts — same release | Auto-retry at reset exists (DESIGN §7.3); failover-down shipped; health-up is #80 | No visible Limited state or snooze choice when retries are exhausted, off, or the reset time is unknown |
| T3 Code | PR watch wakes the agent on check/review/conflict changes — same release | Factory loop and PM notices already watch factory/PM PRs | No per-user-session PR babysit for sessions the user started |
| Hermes Agent | Bounded `MEMORY.md`/`USER.md` with `write_approval` staging, background review on a cheaper model capped by `max_input_tokens` — https://hermes-agent.nousresearch.com/docs/user-guide/features/memory (current; MIT, see Licenses) | Native memory files edited manually; PM notes file; Start fresh (DESIGN §8.1) automatically carries project notes, wake-ups, open inbox items and started work into the new conversation — only the old transcript is dropped | No pre-compaction flush, no staged auto-distillation: nothing distills a session into durable memory |
| Hermes Agent | `delegate_task` with `output_schema` validation (one bounded correction turn, raw text kept on failure), grouped completions, stall monitor (450s/1200s quiet thresholds) — https://hermes-agent.nousresearch.com/docs/user-guide/features/delegation (current) | Subagent cards show summary/cost; builder `finish` reports are prose | No structured child results, no grouped delivery, no stall signal per child |
| OpenClaw | Pre-compaction memory flush (silent turn saving facts before compaction) and Dreaming promotion gates with human-reviewable `DREAMS.md` — https://docs.openclaw.ai/concepts/memory (current) | Compaction summarises; nothing saves durable facts first | Compaction is where lessons die (shortlist #1) |
| OpenClaw | Background-task records for every scheduled run; heartbeat vs cron split — https://docs.openclaw.ai/automation (current) | Automations already record runs with skip reasons | Mostly parity; no gap claimed |
| ZCode | Goal mode: `/goal` objective verified each round from evidence (changed files, test output — plans don't count), auto-continues, pause/resume, stops at usage budget — https://zcode.z.ai/en/docs/goal (current) | Follow-up chips suggest; factory loops on issues; a user session stops each turn | No verified goal loop for interactive sessions (shortlist #2) |
| Cursor | `/goal` long-lived objective; cloud "Subscriptions" auto-drive created PRs (fix CI, address bot comments) — https://cursor.com/changelog/08-19-26 (2026-08-19) | Factory does PR-driving for factory work; user-session PRs are manual | Goal gap as above; PR-watch gap as above |
| Cursor | Projects: a non-coding coordinator plans and delegates to many subagents, shared context files sync across agents — https://cursor.com/changelog/projects (2026-09-10) | PM/orchestrator is the local coordinator; shared knowledge lives in per-project notes/memory files | Shared-context idea is real; the cloud-computer part is rejected (§4) |
| Windsurf (now Devin Desktop) | Auto-generated memories (local, editable, searchable, toggleable) and a context-window indicator; Arena side-by-side model voting — https://windsurf.com/changelog/1.9544.26 Wave 14 (2026-01-30) | Context meter in Details; memory is manual/native files | Auto-memory capture absent (folds into #1); Arena rejected (§4) |
| Aider | Repo map: tree-sitter symbols ranked by PageRank graph, sent within a `--map-tokens` budget — https://aider.chat/docs/repomap.html (current, Apache-2.0) | Agents explore with their own tools each session | No shared symbol map; costly for weak/cheap models on big repos (deferred, §4) |
| Aider | Architect/editor split: strong model proposes, editor model turns it into edits — https://aider.chat/docs/usage/modes.html (current) | Plan mode; factory spec approval; separate reviewer sessions | No two-model in-session pairing; folds into delegate presets (#4) |
| Cline | Checkpoints with three restores: task-and-workspace, task-only, workspace-only — https://docs.cline.bot/features/checkpoints (current) | Restore files only; fork for conversation branching | Same split-rewind gap as Claude Code (shortlist #5) |
| Cline | Auto-compact summarisation preserving decisions, with summarisation shown as a costed tool call — https://docs.cline.bot/features/auto-compact (current) | On-demand + provider auto-compaction with notices | Parity; cost visibility of the compaction turn exists via turn footer |
| Roo Code | Orchestrator (Boomerang) mode: parent delegates subtasks by mode via `new_task`, resumes with only the child's summary — https://docs.roocode.com/features/boomerang-tasks (current, Apache-2.0) | Same-session native subagents return summaries; PM delegates whole sessions | Cross-mode delegation from inside a session again (see T3 row) |
| Continue | Glob-scoped rule files (`.continue/rules`, `globs:`/`alwaysApply:`) layered into the system prompt — https://docs.continue.dev/customization/rules (current, Apache-2.0) | Nested `AGENTS.md`/`CLAUDE.md` hierarchy + Memory tree already scopes instructions by folder | Mostly covered; glob-frontmatter is a second convention for little gain (§4) |

### IDE, ACP and MCP exposure (owner brief part 2; full audit in `docs/decisions/ide-acp-mcp-exposure.md`)

| App | Feature (source) | CodeDen today | Gap |
|---|---|---|---|
| Zed | External Agents over ACP, installed from the ACP Registry, plus Terminal Threads for any CLI agent grouped by project and scoped to the worktree — https://zed.dev/docs/ai/external-agents, https://zed.dev/docs/ai/terminal-threads (current, accessed 2026-12-16) | ACP client (v1) drives agents; terminals are worktree-scoped runner PTYs | Not an ACP agent, so Zed can't drive CodeDen; terminal-thread identity and bell notifications missing |
| JetBrains | AI Assistant 2026.3 is an ACP client: registry install, custom agents in `acp.json`, MCP forwarding — https://www.jetbrains.com/help/ai-assistant/acp.html (2026.3) | Not an ACP agent | Same server-side gap as Zed |
| VS Code | Native MCP support for Copilot with a Customization Marketplace (Preview); ACP only through extensions — https://code.visualstudio.com/docs/copilot/customization/mcp-servers (2026-12-15) | MCP endpoint exists but accepts only per-session provider tokens | No external token reaches it, no extension. **Priority slice**, depends on #176 |
| ACP Registry | Curated, authenticated ACP agents installed by clients — https://agentclientprotocol.com/get-started/registry (current) | Generic ACP providers exist (#241), no registry install | One-click install missing |
| OpenCode 2.0 | Code Mode is the MCP default: a minimal JS-like interpreter turns MCP servers/OpenAPI into scriptable functions; `codemode: false` opts out — https://opencode.ai/docs/mcp-servers, npm `@opencode/codemode` 2.5.1 README (2026-12-16) | Lazy MCP + output budgets (#92); code mode deliberately off for CodeDen's own server | No CodeDen-side script composition; planned, not trivially compatible (§5.4 of the decision doc) |
| Cline | MCP Marketplace: one-click install from a curated registry, Cline clones and configures it itself — https://github.com/cline/mcp-marketplace (current) | MCP editors, connection test and "What's loaded" | No discovery/install; design only |
| MCP Registry | Public registry API for MCP servers, v0.1 frozen — https://github.com/modelcontextprotocol/registry | None | Can read it; must not host one |

### Model-provider layer (this fork, `docs/model-providers.md`)

| Surface | Today (primary source) | CodeDen before | This fork's slice |
|---|---|---|---|
| Aggregating many model providers | OpenCode lists models from models.dev, provider integrations and its config — https://opencode.ai/docs/models/ (current, accessed 2026-12-16); the models.dev catalog at https://models.dev/api.json had 330 providers when checked | Only what each agent CLI reported | Same reach, plus CodeDen-owned presets and a bounded Models.dev cache for discovery |
| Custom providers and routers | OpenCode's own provider config (upstream #585/#643); fork issue #212 | Router work only inside OpenCode's global config | The router rail is the one saved shape (`RouterConfig`, extended with wire kind and key source); direct APIs and local servers are entries of it, keys in the keychain or an env var |
| Local model servers | OpenAI-compatible endpoints of Ollama, LM Studio, vLLM, SGLang, llama.cpp | Only through each agent's own config | Templates with bounded localhost probes and named not-running / wrong-port / auth states |
| Prompt-cache visibility | Anthropic Messages usage (cache read/write fields), OpenAI-compatible `prompt_tokens_details.cached_tokens`, Gemini `usageMetadata.cachedContentTokenCount` | Nothing surfaced | Per-shape capability flags and the usage fields the API actually sends; no invented hit rate or TTL (design row) |
| Routing by task complexity | No CodeDen rail today | Every task uses the session's model | Settings shape (`providers.taskRouting`, with `source` and the Auto option) + a pure resolver (`routeTask`); no inference is started, and no start path consults it yet |

## 2. Ranked shortlist for Romanica

Scoring: **Impact** 1–5 for one solo dev with 9 projects, heavy factory/automation,
many parallel sessions, a local 6-core/32GB Windows box, Minecraft
plugin+mod+launcher+web work, frequent model limits and approval fatigue.
**Effort**: S ≈ days, M ≈ 1–3 weeks of focused slices, L ≈ a multi-slice epic.
Order is build priority: impact first, effort/risk as tiebreak — with one deliberate
exception: #4 `delegate_task` (Impact 4, L) ranks above #5 rewind (Impact 4, M) on
dependency, not effort. #4's grouped async result delivery and child-session linkage
are the rails #2's verifier evidence and #3's completion wake-ups reuse, while #5 is
self-contained on the existing fork/checkpoint machinery and blocks nothing. On
effort alone as the tiebreak, #5 would come first.

| # | Feature | Impact | Effort | Why for Romanica | Main risk → safeguard (§3) |
|---|---|---|---|---|---|
| 1 | Pre-compaction memory flush + staged distillation into bounded owner/project memory | 5 | M | Nine projects × many sessions re-learn the same build quirks (loader versions, Gradle/Maven incantations, launcher paths) after every compaction or Start fresh. This is the only candidate that pays on *every* session. | Wrong/auto memories poison future sessions → staged proposals, `autoApprove` off by default (enable only narrowly, §3.1); private text → existing #45 blocks `may-train` today, these features also refuse `unknown` labels and defer when the flushing model's remaining limit window is low (§3.1) |
| 2 | Verified Goal mode for interactive sessions (checkable objective, evidence verification, auto-continue, token budget, pause/resume) | 5 | M | "Fix all flaky tests / get the mod building on 1.21" without typing "continue" twenty times; the factory covers issue-driven work, goals cover the rest. Three independent implementations (ZCode, Cursor, Codex) is a strong demand signal. | Runaway loops burn limits → hard token/round caps counted in the usage ledger; verifier must be data-policy-clean |
| 3 | Background commands: long builds/tests run past turn end, completion wakes the session | 5 | M | Gradle/Maven/launcher builds are the long pole on a 6-core box; today the turn (and its context) blocks or the command dies at timeout. Frees the parent to review other sessions meanwhile. Impact 5 is contestable — providers increasingly background commands natively; the delta scored here is the registry + completion wake-up, justified in §3.3. | Orphan daemons (this fork has already shipped three cleanup fixes) → registry-owned processes, explicit kill lists, concurrency caps under performance mode |
| 4 | Cross-provider `delegate_task` from a coding session, with structured/grouped results | 4 | L | Cheap model explores, strong model implements, another reviews — without leaving the session or hand-writing briefs. Impact is 4, not 5, because PM/factory `start_session` already delegates at session level; this closes the in-turn loop. | Cost multiplication and permission creep → child ≤ parent permissions, agents never approve themselves, children count against budgets, concurrency cap |
| 5 | In-place rewind with code/conversation split + guided partial summarize | 4 | M | Wrong turns are the daily tax behind approval fatigue: revert code but keep the discussion (or vice versa) instead of fork-and-re-explain. Claude Code and Cline both ship exactly this split. | Provider divergence → capability-flagged, disabled with reason where unsupported; never fake it |
| 6 | User auto-compact window + idle compaction (threshold setting, % shown) | 3 | S | Many long-lived PM/scout sessions; knowing "compacts at 70%" beats surprise summaries. Small slice on existing compaction rail. | Background summaries that go unused still cost tokens (OpenCode says so plainly) → off by default, cost shown |
| 7 | Visible Limited state + snooze / resume-at-reset choice for single-model sessions | 3 | S | Auto-retry-at-reset already exists; the gap is only when retries run out, are off, or no reset time is known. Build it on #80's health registry, not separately. | Auto-resume into a changed world → re-check data policy and provider health at resume time |
| 8 | Attach a thread/session as context (`@thread`) and in-session prompt jump | 3 | S | Plugin ↔ mod ↔ launcher coordination is cross-session by nature; today that's copy-paste or a handoff brief. | Context bloat → bounded excerpt with a link back to the source thread, never a silent full transcript |
| 9 | Lazy MCP startup + per-tool output budgets where the provider supports them | 3 | M | Dozens of sessions × local MCP servers is real RAM/CPU on this box; Codex already lazy-starts cached stdio servers and caps per-tool output tokens (config reference above). | Provider-owned lifecycles (Claude/Codex) limit what CodeDen can promise → honest capability flags only |
| 10 | Per-session PR babysit watch for user-started sessions | 3 | S–M | Factory PRs are covered; the user's own session PRs still need manual refreshes. T3/Cursor both ship this wake-up. | Wake-up spam → same notice batching/rate limits PMs already have; never auto-merge from a watch |

Deferred or folded: repo map (Aider) — L effort, indexing cost on many worktrees,
and the strong providers explore well already; revisit if cheap-model share grows.
Architect/editor pairing (Aider) folds into #4 as named delegate presets.
Stall detection per child (Hermes) becomes a requirement inside #3/#4, not a
standalone feature. One-command in-session review (Hermes `/review`) folds into
#4's presets; CodeDen's standalone Review-with-another-agent already exists.

The IDE/MCP exposure slices (VS Code first, then CodeDen as an ACP agent, the
ACP registry, the MCP marketplace, Code Mode and OpenAPI) are ranked separately
in `docs/decisions/ide-acp-mcp-exposure.md` §4: they are distribution and
interop work, not workflow features, so they are not scored on this shortlist.

## 3. Top five: implementation sketches and safeguards

Shared safeguards for all five (then per-feature): **no new telemetry or
endpoints** — everything stays in the local event log/projections;
**#45 data policy is a hard gate** — any model that reads private-project
transcript text (verifier, flusher, delegate child, summariser) must pass the
existing `blockTrainingModels` check. Note the current gate's exact behaviour:
it blocks only models *known* to may-train (`modelAllowed` is false only for
`may-train`; "Unknown is not blocked",
`apps/server/src/services/providers/model-data-policy.ts`). These new features
deliberately go stricter than #45 today: they also refuse `unknown`-labelled
models for private-project transcript text — fail closed on unknown — and
skipping silently is never acceptable (notice instead);
**costs are ledger-visible** — every automatic turn is a normal usage-ledger row;
**nothing auto-acts invisibly** — staged, carded or inbox-visible, with Stop/pause;
**nothing is posted to the upstream repo** — builders work on this fork only;
ideas are reimplemented from docs, never copied code (licenses in the appendix).

### 1. Memory flush + staged distillation — build this first

Contracts first: `MemoryProposal { id, projectId?, kind: daily-note | owner-memory | skill-suggestion, text, sourceTurnIds, modelId, dataPolicy, state: staged | approved | rejected }` in `packages/contracts`, plus settings `memoryFlush { enabled, autoApprove: false }`. Trigger points reuse existing rails: a silent flush turn immediately before `session.compact` runs (the OpenClaw shape), and an optional end-of-turn review on the utility model capped by a `max_input_tokens`-style budget (the Hermes shape, own implementation). Proposals land as inbox cards; approval appends to CodeDen-owned bounded files (per-project `.codeden/memory/YYYY-MM-DD.md`, owner `~/.codeden/memory/USER.md`) which the existing Memory page then lists — native provider files stay untouched, per DESIGN principle 2. The flush/distillation turn is additionally **limit-aware** (Codex `memories.min_rate_limit_remaining_percent` pattern — same config reference as the §1 Codex memory row): when the chosen model's remaining rate-limit window is below a configurable floor (default 25%), the flush is skipped/deferred with a visible notice rather than competing with real work for a nearly spent window; compaction itself is never blocked by a skipped flush. `autoApprove: true` is safe to enable only narrowly, and stays off by default: daily-note appends in one named project only, a `no-train`-labelled model, dedupe-checked append-only writes, and a sampled review of auto-applied entries (inbox/digest) so drift is caught. Owner-memory and skill-suggestion kinds stay staged even then. With `autoApprove` off, every proposal needs a manual approval — the payoff is then gated by that approval effort, which is itself a fatigue risk on this box; making it an explicit, narrowly-scoped owner choice (not a silent default) is the safeguard. Test idea (Fake provider): compact with flush on → exactly one staged proposal, disk unchanged until approve; private project + may-train *or unknown-labelled* utility model → no proposal, visible notice (stricter than today's #45 gate, per §3); utility model below the remaining-limit floor → flush deferred with notice and compaction still proceeds; staged proposal survives restart. Why first: smallest safe slice with daily value on all 9 projects, de-risks #2 and #4 (both need trustworthy session knowledge), and needs no new provider capability.

### 2. Verified Goal mode

Contracts first: `SessionGoal { objective, state: active | paused | verifying | complete | budget_spent | failed, round, tokenBudget, maxRounds }` attached to the session, with events for set/verified/completed. When a turn ends while a goal is active, a verifier call (utility-model rail, data-policy gated) judges *evidence only* — diff stat, check results, open todos; a plan or confident prose never passes (ZCode's rule, restated). Not met → CodeDen sends the verifier's next-step as its own message (the existing auto-retry message pattern); met → finish card. Hard caps: token budget (Codex's `goals.max_goal_token_budget` shape), max rounds, and the factory daily budget when in a factory session. Pause/resume/stop mirror ZCode; an open approval/question pauses the loop and waits for the human — goals never answer their own approvals. Goal/verify turns are ledger rows tagged by kind. Test idea: Fake provider scripted verify fail → continue → pass → complete; budget spent mid-loop stops with a notice and no further sends; may-train (or unknown-labelled, per §3's stricter rule) verifier on a private project is refused before any round starts.

### 3. Background commands

Contracts first: `BackgroundCommand { id, sessionId, label, state, startedAt, exitCode?, outputRef }` and runner commands to start/poll/stop a registry-owned process in the worktree; a `backgroundShell` capability flag keeps it honest per provider. The agent-facing surface is one CodeDen MCP tool (`run_background`) returning an id immediately; the runner owns the process tree (the same ownership rules DESIGN §7 already uses for checks and terminals), caps output to a tail in the transcript with the full log as an artifact, and posts a completion notice that wakes the session/PM between turns instead of blocking (the OpenCode v2.3.1 timeout→background shape, implemented CodeDen-side where providers can't). **Contestability note:** Impact 5 here is contestable, because the backgrounding half increasingly exists natively — Codex unified exec is resumable command execution, stable and enabled on all platforms (`features.unified_exec`, https://developers.openai.com/codex/config-reference, current), and Claude Code's background commands keep running across compaction (https://code.claude.com/docs/en/context-window, current). The delta bought in this feature is the registry plus the **completion wake-up into the right session/PM**, and the wake-up is the essential part worth scoring 5: across many parallel sessions, a build that finishes without waking its session is indistinguishable from a lost build — the owner polls terminals across sessions, or the agent re-runs the build or reports from guesswork. Where a provider already backgrounds *and* reports completion to its own session, CodeDen's registry records and surfaces that result instead of reimplementing the execution. Defaults tuned for this box: at most 2 concurrent per session, fewer under performance mode; stopping/archiving a session kills the tree explicitly — no orphans, preserving the #6 cleanup semantics. Test idea: Fake provider starts a sleeper → turn ends → completion notice arrives; Stop kills the process tree on Windows (assert no survivor by pid/start-time); third concurrent start is refused with the cap named.

### 4. Cross-provider `delegate_task`

Contracts first: an agent-role MCP tool `delegate_task { goal, context, provider?, model?, effort?, worktree: none | copy, outputSchema?, group? }`. The child is an ordinary session (existing `start_session` machinery: worktree, conflict/work-key check, permissions = min(parent, child)) linked by `parentSessionId`; results return async as one batched message per group (Hermes' grouping lesson: per-child wake-ups fragment the parent), with optional JSON-schema validation doing exactly one bounded correction turn and otherwise keeping raw text flagged `schema_valid: false`. Children never approve their own permission requests (parent/inbox decides, as today), count against session and factory budgets in the ledger, and are capped per parent (default 3 on this box class). Architect/editor pairing (Aider) and a Hermes-style one-command review become named `delegate_task` presets rather than new machinery. Test idea: Fake parent delegates to Fake child on another provider → exactly one grouped result message; a child approval surfaces as a parent inbox item; a may-train (or unknown-labelled, per §3) child under a private parent is refused at spawn.

### 5. In-place rewind split + guided partial summarize

Contracts first: extend the existing per-turn checkpoint model with `rewind { turnId, scope: code | conversation | both, summarizeFocus? }` and a `rewind` provider capability. Code-only rewind reuses today's checkpoint restore in place (no new session). Conversation and both-rewinds reuse the existing fork machinery (`forkConversation` with `upTo` fork points, DESIGN §7.1) but keep the same CodeDen session: replace its resume token with the fork copy, mark a rewind divider in the transcript, and keep later turns in the event log and ledger. Guided partial summarize ("summarize from here, keep the auth discussion") maps to provider compaction with a focus string where supported, else falls back to whole-conversation compaction labelled as such. Where a provider cannot truncate, the option is disabled with the reason — honest capabilities, never a simulated rewind. Test idea (Fake provider): code-only rewind reverts files and keeps every message; conversation-only keeps files and the next send resumes from the fork point; unsupported provider shows the option disabled with its reason.

## 4. Explicitly rejected, deferred, or already covered

- **Cloud-default coordinators and subagents on their own VMs** (Cursor Projects, 2026-09-10; cloud subagents, 2026-08-19): CodeDen already offers opt-in Docker/Box runners. Making cloud the default breaks local-first and the private-repo data policy. Only the shared-context *idea* is adopted, via #1.
- **Idle-time free/off-peak tasks** (ZCode docs, current): runs free on the vendor's spare cloud capacity. No local equivalent exists and the quota opacity is exactly the cost-surprise class to avoid. Rejected.
- **Native Computer Use** (ZCode/Codex docs, current): CodeDen's browser/CDP tools already cover web verification; driving the Windows desktop expands the approval surface enormously on a dev box. Rejected for now.
- **Best-of-N / Arena blind voting** (Cursor 3.0, 2026-04-02, `/best-of-n`; Windsurf Wave 14 Arena): duplicates every task across models — indefensible when model limits are the scarce resource here. Fork + Compare + Review-with-another-agent already cover the careful version. Rejected.
- **Skills/agent hubs and shareable agent links** (Hermes Skills Hub docs; Continue changelog v1.5.34, 2026-01-09): an external prompt/code supply chain plus a private-code leakage path against #45. CodeDen's native-file editors and automation export/import are the local-first equivalents. Hub part rejected.
- **Inferred commitments** (OpenClaw automation docs, current): obligations the agent invents without an explicit user act are opaque auto-actions. The explicit versions (wake-ups, automations) already ship. Rejected half.
- **Programmatic tool scripting as a primary mode** (Hermes `execute_code`; OpenCode Code Mode): CodeDen agents already prefer small reviewable scripts (#17). Evaluated against the lazy-MCP rail (#92) in `docs/decisions/ide-acp-mcp-exposure.md` §5.4: **planned, not prototyped**. A CodeDen-side code mode needs a per-call approval bridge (a script otherwise hides which MCP tool ran with which arguments, which is why `codemode: false` is set for CodeDen's own server) and a trustworthy interpreter. The cheap experiment is provider-side only: leave OpenCode's Code Mode on for the user's own MCP servers and keep CodeDen's server direct.
- **Repo map** (Aider): deferred, not rejected — L effort, tree-sitter indexing across many worktrees costs CPU this box doesn't have spare, and current providers explore adequately. Revisit if free/cheap-model volume grows.
- **Mid-thread provider switching as the multi-harness mechanism** (T3 Code v0.1.0 warns it is lossy): parity already via hand-off briefs; #4 is the better primitive and T3 itself recommends delegation over switching.
- **Already covered, claimed as no gap:** Roo sticky-model-per-mode and Continue glob rules (role defaults, nested memory files), OpenClaw cron run records (automations), Cline auto-compact cost visibility (turn footers/ledger), Claude Code subagent cost cards (CodeDen subagent cards).

## Appendix: licenses (ideas reimplemented, no code copied)

MIT: OpenCode, T3 Code, OpenClaw; Hermes Agent (repo `LICENSE` is MIT; its fork notice restricts reuse of Nous's Google OAuth client ID only, which CodeDen does not touch). Apache-2.0: Aider, Codex, Cline, Roo Code, Continue. Proprietary/closed (docs only, ideas restated in own words): Claude Code, Cursor, Windsurf/Devin, ZCode. CodeDen is MIT; builders must not paste competitor code into this repo whatever the license.