# Competitive gaps: extensibility, subagents, memory, tooling and security

Fork `MylesThePro1/codeden` only. This is the equivalence audit the brief asked for first,
with `file:line` evidence in this checkout, then what this branch actually builds. Competitor
claims are the brief's rows (and `docs/competitor-features.md`); they are not re-verified
against the competitors' docs here.

Legend:

- **Equivalent**: CodeDen already does it, with evidence.
- **Partial**: some of it exists; the missing part is named.
- **Gap**: nothing does it. A **design row** means it is documented, not built, and says why.
- **Built here**: this branch adds it, with tests.

## 1. Equivalence audit of the brief's claims

| Claim | Evidence in this checkout | Status |
|---|---|---|
| #84 memory flush + staged distillation merged | `git merge-base --is-ancestor 04d451c0 HEAD` → yes. `apps/server/src/services/memory/memory-service.ts:151` (`flushBeforeCompaction`), `packages/contracts/src/memory.ts:5` | Equivalent |
| #162 `delegate_task` merged | `git merge-base --is-ancestor c1237f80 HEAD` → yes. `packages/contracts/src/delegate.ts:35`, `apps/server/src/services/delegate/delegate-service.ts:84`, `apps/server/src/mcp/tools/delegate-task.ts:13` | Equivalent |
| #87 rewind merged | `git merge-base --is-ancestor 1893888f HEAD` → yes (and its follow-ups `676a79db`, `409ea4ef`). `apps/server/src/services/sessions/rewind.ts:65`, `:129`, `:367` | Equivalent |
| Automations exist | `apps/server/src/services/automations/scheduler.ts:39` (`CronScheduler`), the automation run tables and MCP tools | Equivalent |
| #175 load-aware policy for hook timeouts | `git merge-base --is-ancestor 8d290171 HEAD` → **no** (the commit is on another branch; issue #175 is still open). This base has no shared load-aware timeout helper | Gap, design row |
| #105 checks in the factory merge gate | `apps/server/src/services/sessions/checks-loop.ts:78` runs project checks after turns; PR #238 (`feat(factory): run project checks in the merge gate`) is still **open** | Partial, tracked by #238 |

So four of the brief's six claims hold in this base, one does not (#175), and one is an open
PR (#105 / #238). Nothing below assumes the missing ones.

## 2. Skills and plugins

### Audit

| Capability | Evidence | Status |
|---|---|---|
| Provider-native skills listed, switched, and shown in `/` | `apps/server/src/services/agent-config/catalog.ts:165` (`listSkills`), `skills-service.ts:54`, `packages/contracts/src/agent-config-skills.ts:15`; switch semantics are each provider's own setting | Equivalent (it is the providers' own files) |
| `/` menu merges file skills, custom commands and the provider's report | `apps/server/src/services/agent-config/slash-commands.ts:114` (`mergeSlashCommands`) | Equivalent |
| Project-level skills in a CodeDen-owned folder | Nothing read `.codeden/skills` before this branch | **Built here**: `apps/server/src/services/agent-config/project-skills.ts`, contract `packages/contracts/src/project-skill.ts` |
| Plugin manifest with loader validation | Nothing in the tree defined a plugin | **Built here**: `packages/contracts/src/plugin.ts`, `apps/server/src/services/plugins/plugin-loader.ts` |
| Marketplace | None | Design row |
| Self-improving skills | None; memory entries are staged for review | Design row |

### What this branch builds

- `.codeden/skills/<name>/SKILL.md` (and skill folders that plugins declare) are listed in
  the composer's `/` menu on every provider, indexed in the session's system prompt, and a
  `/name args` message expands to the skill's text plus the arguments before it reaches the
  provider (`expandProjectSkill`). Bounded at 24,000 characters per skill and 100 skills. A
  session on a remote runner works in a folder the server can't read, so its expansion falls
  back to the project's own folder (the same place its `/` menu lists them from).
- `plugin.json` is validated: `name`, `version`, `entry`, `hooks`, `skills`, `tools` (strict,
  no unknown keys, every path relative and inside the plugin folder, a tool name unique). The
  loader checks the entry exists, each skill holds a `SKILL.md`, the name matches the folder,
  and caps the count. It never executes plugin code.
- Tests: `packages/contracts/test/project-config.test.ts`, `apps/server/test/project-skills.test.ts`,
  `apps/server/test/plugin-loader.test.ts`.

### Design rows

- **Marketplace**: no hosted registry. A user installs a plugin by putting it under
  `.codeden/plugins/` (or running a documented `git clone`), and CodeDen validates it and shows
  what it contributes; explicit approval before any plugin hook or tool runs; a license field
  and a lockfile entry for updates. Acceptance for that future issue: install/update/uninstall
  are user-run, a plugin cannot run anything before approval, and a license is recorded.
- **Self-improving skills**: the memory flush could propose a `skill_suggestion` entry, but
  only as a staged, inbox-visible proposal; never a silent write into `.codeden/skills`. No
  code yet.

## 3. Hooks

### Audit

| Capability | Evidence | Status |
|---|---|---|
| Provider-native hook editing (Claude's settings files) | `packages/contracts/src/agent-config-hooks.ts:6`; the Settings → Agents hooks tab | Equivalent (CodeDen edits the provider's own file) |
| CodeDen-owned hooks on agent-loop events | None before this branch | **Built here**: `hooks` in `.codeden/project.json`, `apps/runner/src/workspace/hooks.ts:24`, `apps/server/src/services/sessions/hooks-loop.ts:48` |
| `post_tool` and `turn_end` command hooks with audit cards | None before | **Built here** |
| `pre_tool` and `turn_start` | Accepted by the schema for forward compatibility | Design row (reserved, not run) |
| Timeouts on a load-aware policy | #175 is not in this base (see §1) | Gap, design row |
| Read-only sessions cannot escalate through a hook | Roles/levels were already read-only in the launcher (`apps/server/src/services/sessions/launcher.ts:713`) | **Built here**: `hooksAllowed` refuses orchestrator/PM, `read_only` autonomy and plan mode |

### What this branch builds

- Contract: `ProjectHook` (`event`, `command`, `matcher`, `timeoutSec`) in
  `packages/contracts/src/project-config.ts`; 20 hooks at most, 60 s each by default, 600 s at
  most. `HookRunData`/`HOOK_RUN_NOTICE` in `packages/contracts/src/hooks.ts`.
- Runner: `HookRunner` has its own slot (never a check's), runs the command in the session's
  folder with `endTree`, a bounded output, the CI environment agent shells get, and a timeout.
  It is cancelled by `hook.cancel` and `session.stop`, and counts as busy work for idle
  suspension.
- Server: `HooksLoop` reads hooks from the project's own folder, **never a worktree copy**, and
  runs `post_tool` hooks after a matching tool call and `turn_end` hooks after a root turn
  (not a compaction). Each run becomes a notice card in that turn: passed is `info`, anything
  else `warning`. Nothing is ever sent back to the agent, so a hook can't start a turn.
- **Hooks ≠ checks**: `hook.run` is a separate runner command with its own slot and cards; no
  build slot, no round count, no "keep going" message. This stays true alongside #105/#238.
- Tests: `apps/server/test/hooks-loop.test.ts`, `apps/runner/test/hooks.test.ts`,
  `packages/contracts/test/project-config.test.ts`.

### Security notes (for the strict review)

- Hooks are project-owner code, like `setup` commands, which already run arbitrary project
  commands when a worktree is prepared. The trust boundary is the repository's own
  `.codeden/project.json`, read from the main checkout. A session's agent cannot edit the copy
  that is read (it works in its worktree), and read-only sessions never run hooks.
- A hook is never retried: a timeout or a failure is final, because a retried hook could run
  its side effects twice. This is why #175's retry idea does not apply to hooks as-is.
- Hook output is bounded (`HOOK_OUTPUT_LIMIT`) and redacted on export like every transcript.
- Hooks run outside the turn's checkpoint: the runner writes the checkpoint when the turn
  ends, before `turn_end` hooks run. A hook that edits files shows up in the next turn's diff,
  not in the one it followed. Hooks are for lint/notify work, not edits.

### Design rows

- `pre_tool` / `turn_start`: they need a blocking hook protocol (allow/deny, modified input)
  and a fail-closed rule, which is an owner decision.
- Load-aware hook timeouts: take them from #175's policy once it lands, not from a local
  factor. Acceptance: a hook's timeout follows the machine's load, and a timed-out hook is
  still never retried.

## 4. Persistent memory

### Audit

| Layer | Evidence | Status |
|---|---|---|
| Pre-compaction flush, staged only | `apps/server/src/services/memory/memory-service.ts:151`, settings `MemoryFlushSettings` (`packages/contracts/src/memory.ts:72`) | Equivalent (#84) |
| Review, edit, approve, reject | `apps/server/src/routes/memory.ts`; `approve`/`reject`/`update` in the service | Equivalent |
| Cross-session recall at session start | `memory-service.ts:489` (`memoryNote`), wired at `apps/server/src/services/container.ts:385`, read by `apps/server/src/services/sessions/launcher.ts:746` (`projectMemory`) | **Equivalent, already shipped**: no missing layer to build |
| Data-policy gate on the model call | `memory-service.ts:186` (blocked candidates), `:287` (the may-train opt-in is logged) | Equivalent |
| Opt-in | `memoryFlush.enabled` defaults to false | Equivalent |
| Hard delete of a durable entry | Reject retracts it (`state: rejected`); nothing deletes the row | Gap, design row |
| Mid-session recall | The note is read once at session start | Gap, design row |
| Owner-level (across projects) memory | Memory is per project | Gap, design row |

The brief's "implement/document missing layer" resolves to **documented**: the layer is
already there. This branch adds no parallel system, per the brief.

### Design rows

- **Hard delete**: an entry can be retracted today; a real delete would drop the row (and its
  event history is append-only, so the event stays). Acceptance: the UI offers delete, the
  entry is gone from every list and the next session's note.
- **Mid-session recall**: a tool that reads durable memory on demand. Acceptance: bounded,
  read-only, and never injects it as an instruction.
- **Owner memory**: `~/.codeden/memory/USER.md`-style, behind the same policy gate.

## 5. Subagent architecture (keystone)

### Audit

| Dimension | Evidence | Status |
|---|---|---|
| Native in-session subagents | Provider child threads: `docs/DESIGN.md:249` (Claude), `:257` (Codex), `:282` (ACP), `:290` (Cursor), `:322` (cards, stats, cost). 4 of 6 adapters report `subagents: true` | Equivalent (provider-native) |
| CodeDen `delegate_task` | `packages/contracts/src/delegate.ts:4` (child is an ordinary session), `:13` (3 children per parent on this box class), `:21` (architect/editor/review presets), `:25` (shared folder or its own worktree), `:40` (grouped results, output schema) | Equivalent |
| Orchestrator / PM | Role sessions (`Role` in `packages/contracts/src/common.ts:16`), PM tools and notes, orchestrator in a neutral folder | Equivalent |
| Custom user-defined subagents (own prompt, model, tools, permissions, `@`-invocable) | Native files are listed (`docs/DESIGN.md:881`: `.claude/agents`, Codex equivalents), but CodeDen defined no subagent format of its own and `@` mentions files, not agents | **Partial**: the definition contract and loader are built here (§12.4); `@` invocation and starting one are the remaining gap, owner decision |
| Parallel subagents + result merge | `delegate_task` groups (`delegate.ts:35`) and its cap; native provider parallelism | Equivalent |
| Context isolation | Delegate child shares the folder or gets a worktree (`delegate.ts:25`); it is a separate session with its own transcript | Equivalent |
| Kilo-Swarm-style message bus between agents | Delegate results are one-way batched messages; no bus | **Gap**, design row |
| Agent Manager = worktree sessions | Every session owns a worktree (`Session.worktreePath`, `apps/server/src/services/sessions/launcher.ts`), listed and managed in the sidebar | Equivalent |
| Subagent state visible after the foreground turn | Card status/stats/cost (`docs/DESIGN.md:322`), background runs outlive their root turn (`docs/DESIGN.md:236`) | Equivalent |
| Compaction reporting | `TurnKind` `compact` (`packages/contracts/src/agent-events.ts:81`), auto-compaction service, provider notices | Equivalent |

### Architecture decision (documented, not rebuilt)

Keep the three layers as they are: provider-native child threads for work inside one
conversation, `delegate_task` for bounded cross-provider work as ordinary child sessions, and
the orchestrator/PM for whole-session coordination. **Do not rebuild the orchestrator
wholesale.** The two real gaps (a CodeDen-owned subagent definition with `@` invocation, and a
message bus) are owner decisions: both change the permission model and the product's shape,
and neither is cheap.

Cheap incremental candidates for a later issue (none built here):

- `@agent` mentions that start an existing delegate child with a saved preset, rather than a
  new definition format.
- A parent-to-child message tool on delegate children, as the first half of a bus.

Acceptance for the subagent gap issue: a user can define a child (prompt, model, tools,
permission cap), `@name` invokes it, its permissions never exceed the parent's, and its state
is visible after the parent's turn.

## 6. Devin rows

| Row | CodeDen equivalent | Status |
|---|---|---|
| Knowledge base | Per-project durable memory (§4) and the PM's notes; no global, searchable knowledge base | Partial, design row (on the memory layer) |
| Playbooks | Now: project skills plus plugin manifests (§2). A playbook would be an ordered skill/plugin composition with triggers | Design row |
| Code Scans | `delegate_task` gives bounded parallel children; code checks run per session. No scan orchestration and no SARIF output | Design row (parallel agents → SARIF) |
| Standalone PR review | Review with another agent exists (`apps/server/src/services/sessions/review.ts`), beyond the factory's reviewer | Equivalent, audited |
| DeepWiki | Nothing; it is a P3 row | Design row only |

No Devin code is copied; these are restated ideas.

## 7. LSP and tree-sitter

### Audit

- **LSP**: no LSP client, server, or language-server process in `apps/`, `packages/` or
  `docs/` (a repository-wide search finds none). No diagnostics rail exists.
- **Tree-sitter**: not a dependency anywhere. What parses text today:
  - diffs: the `diff` package (`apps/server/package.json:29`) and hand-written unified-diff
    regexes (`apps/server/src/services/workbench/diff-files.ts:15`,
    `apps/web/src/lib/diff-review.ts:81`);
  - transcript search: SQLite FTS5 with the trigram tokenizer
    (`apps/server/src/db/schema-search.ts:6`, `apps/server/src/services/search/trigrams.ts:7`);
  - no AST, no symbol extraction, no language-aware chunking or indexing.
  The gaps that leaves: a symbol-aware repo map, language-aware indexing/chunking, and
  structural diff review. The existing survey already deferred Aider's tree-sitter repo map
  (`docs/competitor-features.md:146`); this audit agrees, so it stays a P2 design row with no
  code.

### Slice: documented pattern instead of code

The rails do not allow a cheap TypeScript diagnostics loop: there is no LSP client, and a full
`tsc --noEmit` after every edit is unbounded work on a large repository. Detection and the
pattern are documented, and the new hooks (§3) make the pattern executable without new LSP
plumbing:

| Language | Detected by | Bounded write-time check |
|---|---|---|
| TypeScript/JavaScript | `tsconfig.json`, `package.json` | `pnpm exec tsc --noEmit --pretty false` on `turn_end`, `timeoutSec: 120` |
| Python | `pyproject.toml`, `requirements.txt`, `setup.py` | `python -m compileall -q <file>` or `ruff check <file>` |
| Go | `go.mod` | `go vet ./...` on `turn_end` |
| Rust | `Cargo.toml` | `cargo check --quiet` on `turn_end` |

Example `.codeden/project.json`:

```json
{ "hooks": [{ "event": "turn_end", "command": "pnpm exec tsc --noEmit --pretty false", "timeoutSec": 120 }] }
```

The diagnostics land in the turn's hook card (a warning when the command fails), with a hard
timeout and no retry. A real LSP rail (per-file diagnostics, hover, go-to-definition) is a
separate, larger issue; acceptance for it: a language server is detected per project, its
diagnostics are bounded and surfaced as tool feedback, and a missing server degrades to the
pattern above.

## 8. Diagnostics read-model

| Surface | Evidence | Status |
|---|---|---|
| Desktop diagnostics export | `apps/desktop/src/main/diagnostics.ts:30` | Equivalent (local export) |
| Usage ledger, costs, context meter | `docs/DESIGN.md:941` | Equivalent |
| Factory stats and item step times | `apps/server/src/services/factory/stats.ts`, `step-times.ts` | Equivalent |
| Storage meter | `apps/server/src/services/sessions/storage-meter.ts` | Equivalent |
| Counts by provider/session, tool-latency percentiles | Nothing aggregates them. Tool calls carry an optional `durationMs` (`packages/contracts/src/items.ts:90`), reported by some providers only | **Gap**, design row |

A counts read-model is cheap, but a latency percentile over an optional field would be
misleading (it would silently drop the calls that report no duration). No telemetry pipeline is
added. Acceptance for a future issue: a read-only endpoint returns session counts by provider,
and latency percentiles only for the calls that report a duration, labelled with their
coverage.

## 9. Search and vision capability rows

Only what exists; no fake tools.

| Capability | Evidence | Real count |
|---|---|---|
| Images in | `ProviderCapabilities.images` (`packages/contracts/src/provider.ts:38`) | 4 of 6 adapters: antigravity, claude, codex, opencode |
| Web search | Provider-native tools mapped by each adapter: `packages/providers/src/claude/mapper.ts:317`, `codex/items.ts:209`, `opencode/items.ts:225` | 3 adapters map one; cursor and antigravity do not report it |
| In-session browser | `browser.*` runner commands (`apps/runner/src/browser/`) | CodeDen-owned, all providers |
| CodeDen's own web-search tool | None | 0 |

Vision is the provider's own capability (CodeDen passes images through); there is no OCR or
vision pipeline of CodeDen's own, and this branch does not invent one.

## 10. Security and compliance classification

| Area | Classification | Evidence / decision |
|---|---|---|
| SSO/SAML/OIDC | **Not applicable by design**: local-first, single-user | Install token plus origin/host checks (`apps/server/src/security.ts:172`); one optional password for the remote listener (`docs/DESIGN.md:1022`). No accounts, no identity provider. Revisit if CodeDen becomes multi-user or hosted |
| RBAC | **Not applicable by design** for the same reason | Agent roles (`orchestrator`, `pm`, `agent`) are product roles, not user permissions; no user accounts to assign rights to |
| Audit logging | **Equivalent at the product level**: an append-only event log is the audit trail, and the usage ledger is the cost record | Every action is an event (`apps/server/src/events/store.ts`); the ledger is one row per turn (`apps/server/src/db/schema-usage.ts:11`, `packages/contracts/src/usage.ts:6`, written by `apps/server/src/events/projector.ts:29`); memory entries record their model and data policy (`memory-service.ts:267`); a may-train opt-in is logged (`:295`). No SIEM export and no separate compliance ledger |
| Secrets management | **External stores only** | Vault, AWS Secrets Manager and GCP Secret Manager are external by design. CodeDen's side is environment variables and secret-pattern references in guarded credential files (`apps/server/src/services/secrets.ts`, `secret-files.ts`): never a new vault, and no secret store of its own |
| OS sandboxing | **Partial**, cross-referenced | Docker sandboxes for sessions (`apps/server/src/execution/sandboxes.ts:43`, `execution/docker/args.ts:207`). Linux Landlock is planned enforcement owned by session `c6e7944d` (its detection and docs); it is not in this clone (`git cat-file -t c6e7944d` fails), so this document only cross-references it. Runner-side enforcement candidate: §12.3. Seatbelt (macOS) and WSL2 (Windows) are design rows |
| Network egress policy | **Design row, security decision** | The HTTP listener is loopback by default and moving it needs a password (`docs/DESIGN.md:1022`); agent egress is not classified per model/project. Acceptance: an egress policy tied to the data-policy classifier, default deny for may-train/unknown models on private projects |
| Installer code signing | **Documented** | `docs/desktop.md`: installers are signed when the release secrets are set; unsigned macOS builds can't update themselves |
| Code signing of agent-generated code | **Docs row, no keys in CodeDen** | Commits are made with the user's own git config; CodeDen never holds a signing key and sets no `commit.gpgsign` (a search finds no such config, only the git policy that guards `gpg.program` in agent commands, `packages/providers/src/policy/tool-scripts.ts:44`). Users who want signed commits configure git themselves; a docs row says so |
| Agent-to-agent protocol | **See §12.1** | Delegate results are one-way and grouped; there is no shared board (Kilo Swarm's equivalent). Design row |
| Language-aware parsing | **See §7** | Regex diff parsing and an FTS5 trigram index; no AST or tree-sitter. Design row |

## 11. Counts and what is left

- The design rows are filed as fork issue #284, with per-gap acceptance.
- Brief items audited: 10, plus the part-2 deep dive (§12) and the connections rows (§10).
- Claims already equivalent in this base: 4 of 6 in §1 (plus the memory cross-session layer).
- Real gaps built here: 4 (project skills rail, plugin manifest + loader, post-tool/turn-end
  hooks, subagent definition contract + loader).
- Design rows: 19 (marketplace, self-improving skills, `pre_tool`/`turn_start`, load-aware hook
  timeouts, hard delete, mid-session recall, owner memory, custom subagents' runtime,
  message bus, knowledge base, playbooks, code scans, standalone PR auto-review, DeepWiki,
  LSP/tree-sitter, diagnostics, egress, runner OS-sandbox enforcement, benchmarks/redo). Some
  are owner decisions, marked above.
- Not done on purpose: no orchestrator rebuild, no hosted marketplace, no fake enterprise auth,
  no new telemetry pipeline, no LSP process, no vision/search tool CodeDen does not have.

## 12. Deep-dive deltas (part 2)

Primary sources read for these rows (marked **verified** where used; anything else stays the
brief's claim):

- Kilo: <https://kilo.ai/docs/code-with-ai/agents/orchestrator-mode> and
  <https://kilo.ai/docs/automate/agent-manager> (Orchestrator Mode deprecated; full-tool agents
  delegate with `task`; Kilo Swarm is a shared board; Agent Manager sessions are independent or
  worktree sessions).
- ACP v2 subagents: <https://agentclientprotocol.com/protocol/v2/subagents> (a child session is
  announced with `subagent_update`, its own `state_update` is mirrored on the parent's update,
  and every client must attribute the child's traffic; Zed's commits route them into child
  threads and inline cards).
- Devin: <https://docs.devin.ai/work-with-devin/deepwiki>, `/code-scans`,
  `/onboard-devin/knowledge-onboarding`, `/work-with-devin/advanced-capabilities` (Knowledge is
  migrating to Skills in plugins; Playbooks are moving to Skills; a Code Scan is a session plus
  its child sessions with a Findings tab; DeepWiki generates repo wikis steered by
  `.devin/wiki.json`).
- **Unverified in this pass**: "Claude Agent Teams is native" (the brief's claim; no primary
  source was checked here), and SARIF as Devin's scan output. The scan docs describe findings
  and fix sessions, not SARIF; SARIF is the output the brief proposes for *our* design.

### 12.1 Subagent architecture: the decision

| Dimension | Industry shape (verified where sourced) | CodeDen today | Verdict |
|---|---|---|---|
| Native in-session delegation | Kilo: `task` tool from any full-tool agent, orchestrator mode deprecated (**verified**) | Provider child threads (`docs/DESIGN.md:249`, `:257`, `:282`, `:322`; 4/6 adapters report `subagents`) plus `delegate_task` (`packages/contracts/src/delegate.ts:35`) | Equivalent |
| A dedicated orchestrator mode | Kilo deprecated it: the parent agent coordinates (**verified**) | The orchestrator/PM coordinate *sessions* (factory, issues, PMs), not in-session subtasks; agents delegate with `delegate_task` themselves | Not the deprecated layer. Keep the role; do not rebuild it |
| Custom subagent definitions | Kilo: custom subagents; Devin: skills/plugins (**verified**) | Native `.claude/agents` files are listed (`docs/DESIGN.md:881`); a CodeDen-owned definition is now a contract + loader (§12.4) | Partial; `@` invocation and the runtime are the gap |
| Parallel children + result merge | Kilo: concurrent tasks (**verified**) | `delegate_task` groups and a cap of 3 per parent; native provider parallelism | Equivalent |
| Context isolation | Kilo: a task shares the parent's directory, Agent Manager worktrees isolate (**verified**) | Delegate child `none` (shared) or `copy` (worktree), `packages/contracts/src/delegate.ts:25`; top-level sessions own worktrees | Equivalent, with more options |
| Inter-agent communication | Kilo Swarm board: `board_post`/`board_read` (**verified**) | Grouped one-way delegate results; no board | Gap, design row |
| Agent Manager | Independent top-level or worktree sessions (**verified**) | Top-level sessions own worktrees and are managed in the sidebar | Equivalent |
| Subagent state after the foreground turn | Kilo background strip; Zed/ACP v2 child `state_update` and cards (**verified**) | Subagent cards with stats/cost (`docs/DESIGN.md:322`); background runs outlive the root turn (`:236`); ACP `subagent_state_update` mapping (`:282`) | Equivalent |
| Compaction reporting | Not compared; provider-specific | `TurnKind` `compact` (`packages/contracts/src/agent-events.ts:81`), auto-compaction service, notices | Equivalent |

**Decision**: keep the three layers (provider-native child threads, `delegate_task`, orchestrator/PM).
Kilo's deprecation is about in-session delegation, which CodeDen already has in two forms; it
is not an argument to remove CodeDen's top-level coordinator. No wholesale rebuild: the
permission model of a user-defined subagent and a message bus are owner decisions.

Incremental order: (1) definition contract and loader (done here), (2) `@name` in the composer
that starts a delegate child from a definition, (3) a parent↔child message tool as the first
half of a bus. Acceptance for (2): the child's effective permission is the lower of the
definition's and the parent's, and its card stays visible after the parent's turn.

### 12.2 Devin rows, against the verified docs

| Devin row | What its docs say | CodeDen mapping | Decision |
|---|---|---|---|
| Knowledge base | Org-scoped notes with triggers, auto-generated from `CLAUDE.md`/`AGENTS.md`/rules files, migrating to Skills in a `knowledge` plugin | Per-project durable memory (#84, §4) plus project skills (§2); no org scope, no triggers | Build on the memory layer, not a parallel one. Design row |
| Playbooks | Reusable shared prompts attached to sessions, now moving to Skills | Project skills and plugin manifests are the composition unit; a playbook is an ordered skill composition with parameters | Design row |
| Code Scans | A scan is a session plus child sessions; findings grouped (unassigned/assigned/PR open); fix sessions open PRs; automations and an API | `delegate_task` gives bounded parallel children; factory triage already routes findings; no scan orchestration, no SARIF export | Design row: parallel agents → prioritized findings → SARIF, shared with factory triage |
| Standalone PR review | Devin Review exists (`devin_review_manage`) | A review-with-another-agent service exists (`apps/server/src/services/sessions/review.ts`), the factory reviewer reviews factory PRs, and PR feedback wakes sessions on CI failures | Partial: no first-class auto-review of an arbitrary PR. Audit row |
| DeepWiki | Generated repo wiki (architecture diagrams, source links) steered by `.devin/wiki.json` (`repo_notes`, `pages`: at most 30 pages, 100 notes, 10,000 chars each) | Nothing | P3 design row only |

### 12.3 Quality rows (coordinate, don't duplicate)

| Row | Owner | This document's row |
|---|---|---|
| LSP | This brief | §7: no LSP rails; detection + the hooks pattern documented |
| OS-level sandboxing | Linux session `c6e7944d` owns Landlock detection/docs | Here: runner enforcement is a design candidate. The runner starts every agent, check and hook process through `ProcessSupervisor` (`apps/runner/src/process/supervisor.ts:62`), so a per-platform profile (Landlock/seccomp on Linux, Seatbelt on macOS, WSL2 caveat on Windows) would be applied at spawn. Docker sandboxes already exist (`apps/server/src/execution/sandboxes.ts:43`). Security decision, design row |
| Undo/redo | Rewind #87 shipped | Equivalence: in-place rewind with a code/conversation split and safety checkpoints (`apps/server/src/services/sessions/rewind.ts:129`, `:367`). There is no redo stack; a redo is a design row at most |
| Benchmarks | P2 | Docs row only: no benchmark harness or published scores in this tree. Nothing built |

### 12.4 Cheap gap closed: subagent definitions

`packages/contracts/src/subagent.ts` defines `.codeden/agents/<name>.md`: strict front matter
(`name`, `description`, `provider`, `model`, `tools`, `autonomy`, `worktree`) and the body as the
prompt. `autonomy` is a cap, never a grant (the lower of it and the parent's), `tools` empty
inherits the parent's, and a path can't escape anything because there are no paths.
`apps/server/src/services/agent-config/subagent-definitions.ts` loads the folder, keeps the
valid ones and reports the rest. Tests: `packages/contracts/test/subagent.test.ts`,
`apps/server/test/subagent-definitions.test.ts`.

What it does not do: invoke one with `@`, start a session from it, or enforce the tool list at
runtime. Those are the next issue's acceptance, not this slice's.


