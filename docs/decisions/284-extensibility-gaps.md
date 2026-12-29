# Extensibility audit decisions (#284)

Status: **decided**, with the owner decisions marked. This record answers the 13 rows filed
from the extensibility audit in [competitive-gaps.md](../competitive-gaps.md) (§2-§5 and §7-§13
there). It changes no locked decision in `docs/DESIGN.md` §3.

The rows are not bugs. Each was classified as design-only with an acceptance; this record says
whether CodeDen should take it, and why, grounded in the product vision (`.coden/VISION.md`)
and the design's own principles (`docs/DESIGN.md` §1-§2):

- **Visible, not magic**: every agent action is traceable.
- **Native files are the source of truth**: no private copies of provider state.
- **Honest capabilities**: no feature the provider or the platform can't really enforce.
- **Everything automatic can be switched off.**
- **Lean**: plain TypeScript, few packages, few native dependencies, small modules.
- **Local-first, single-user**: no hosted backend, no accounts, no new secret store.

Legend for the decisions below:

- **Accept, built**: implemented in this pull request.
- **Accept, deferred**: agreed in direction; needs its own issue and slice.
- **Reject**: not for CodeDen now; the reason says what would change the answer.
- **Owner decision**: touches the permission or security model or spends real money/time;
  the recommendation is the builder's, the owner decides.

## Summary

| # | Row | Decision |
|---|---|---|
| 1 | CodeDen-owned subagent definition, `@name`, permission cap, visible state | **Owner decision**; recommend accept as the next subagent slice |
| 2 | Parent-to-child message bus | **Reject** for now; grouped one-way results stay |
| 3 | Marketplace without a hosted registry | **Accept, deferred** (constraints recorded) |
| 4 | Self-improving skills | **Accept, deferred**, staged proposal only |
| 5 | Blocking `pre_tool` / `turn_start` hooks | `pre_tool` **built** where a provider can enforce it; `turn_start` not built |
| 6 | Load-aware hook timeouts | **Reject** for now; depends on #175 and nothing is retried |
| 7 | Hard delete of a durable memory entry | **Owner decision**; reject as specified, a purge design is needed |
| 8 | Mid-session memory recall tool | **Accept, built** (`recall_memory`) |
| 9 | Owner-level memory across projects | **Reject**; native global memory files already do it |
| 10 | LSP detection, TypeScript diagnostics, tree-sitter | **Reject** the LSP rail for now; keep the hooks pattern |
| 11 | Diagnostics read-model | **Accept, built** |
| 12 | Network egress policy tied to the data policy | **Owner decision**; recommend defer, document first |
| 13 | Seatbelt and WSL2 sandbox rows documented | **Reject** as a new row; already documented |

## Subagents

### 1. CodeDen-owned subagent definition with `@name`

**Owner decision; the builder recommends accepting it as the next subagent slice.**

The definition contract and loader already exist (`.coden/agents/<name>.md`,
`packages/contracts/src/subagent.ts`, `apps/server/src/services/agent-config/subagent-definitions.ts`).
What is left is the runtime: `@name` in the composer starts a child from the definition, its
tool subset is enforced, its state stays visible after the parent's turn.

- **Why accept:** this is the provider-neutral form of what the provider-native subagent files
  already do (§12.4 lists `.claude/agents/`), and it is the "scales with the user" direction:
  one definition works on every provider. The permission cap is not a new mechanism:
  `docs/DESIGN.md` §11.2 already caps a delegate child at its parent's level (`minAutonomy`),
  so the definition's `autonomy` is the lower of the two, never a grant.
- **Why it is the owner's:** it changes what an agent may be, and the tool subset has to be
  enforced at the tool registry, not just shown in a prompt. That is a permission-model change,
  not a UI slice.
- **Acceptance for the next issue:** a user defines a child (prompt, model, tools, autonomy),
  `@name` starts it, its effective permissions never exceed the parent's, and its card stays in
  the parent's transcript after the turn.

### 2. Parent-to-child message channel (a bus)

**Reject for now.** Keep `delegate_task`'s grouped, one-way results.

- The safety half of the row is already true: a child's approvals and questions go to the
  user's inbox, never to the child to approve and never to the parent (`delegate_task`).
- A bus is shared mutable state between agents. It is the opposite of "visible, not magic"
  (who said what to whom, when) and of the lean principle, and no concrete user workflow needs
  it yet.
- Revisit if a real task needs a parent to answer a child mid-run (a long build with a question
  the parent could resolve from its own context). Then the first slice is one tool, not a board.

## Skills and plugins

### 3. Marketplace without a hosted registry

**Accept the constraints; defer the build to its own issue.**

- The constraints are the design, not a compromise: no hosted registry (local-first, no
  accounts), user-run install/update/uninstall under `.coden/plugins`, a recorded license, and
  nothing runs before explicit approval. The plugin loader already validates a manifest and
  never executes plugin code.
- It is not small. It needs install/update/uninstall, a lockfile for updates, license storage,
  an approval surface and tests. Deferring keeps this PR to the decisions.
- **Guard for the future issue:** a plugin is data until the user approves what it contributes;
  hooks and tools from a plugin follow the existing project-config rules (read-only sessions
  run no hooks), and no marketplace call is made from a session's turn.

### 4. Self-improving skills

**Accept only as a staged proposal; defer.**

- A memory flush may propose a `skill_suggestion`, written as a staged entry and shown in the
  inbox. That matches #84's staged memory and the inbox's one-place-for-decisions model, and it
  keeps a skill write reviewable like every other memory write.
- Reject the automatic half: never a silent write into `.coden/skills`. A skill can change
  every later session, so it needs the same approval as a memory entry, if not more.
- Not built here: it needs a new event, an inbox item kind, a review UI and tests.

## Hooks

### 5. Blocking `pre_tool` / `turn_start` hooks

**`pre_tool` is built (`docs/competitive-gaps.md` §3); `turn_start` is not.** The concerns below
shaped it: hooks only add refusals, every block is shown, and a broken hook blocks only when it
is `required`.

- CodeDen already has exactly one permission model (`docs/DESIGN.md` §11.2): the autonomy
  level plus the risk classifier, with read-only roles and plan mode on top. A blocking hook in
  `.coden/project.json` would be a second, project-supplied permission system that the user
  cannot see per call and that the classifier cannot reason about.
- Fail-closed makes a broken hook stop every tool call, which is a bad failure mode for a
  handler that is project-owner code.
- The existing `post_tool` / `turn_end` hooks stay advisory notices precisely so a hook can
  never start or stop a turn.
- If the owner wants it anyway: opt-in per project, bounded timeout, explicit allow/deny
  output, fail-closed only for a hook that is enabled, a visible card for every block, and
  read-only sessions and plan mode still run none.

### 6. Load-aware hook timeouts from #175

**Reject for now.**

- #175's load-aware policy is not in this tree (the audit checked), so there is nothing to
  follow. The current bound (60 s default, 600 s maximum) is simple and predictable.
- The second half is already the rule: a timed-out hook is never retried, because a retry could
  run its side effects twice. That does not change with a load-aware number.
- Revisit only when #175 lands and a real hook is timing out on a busy machine.

## Memory

### 7. Hard delete of a durable memory entry

**Owner decision; reject as specified.** A real purge design is needed first.

- `docs/DESIGN.md` §6 makes the event log append-only and never pruned: it is the audit trail
  and the replay source. Deleting the projection row would leave the entry's content in the
  `events` payload, so the UI could say "deleted" while the text is still on disk. That is
  worse than an honest retraction.
- Today's `reject` is honest: the entry is retracted (`state: rejected`) and no longer read.
- A real delete is a privacy feature, not a memory-row feature: it must cover the projection,
  the event payloads, artifacts and backups, with a retention rule. That is an owner decision
  and a design of its own. Until then, retract.

### 8. Mid-session memory recall tool

**Accept, built** as the `recall_memory` tool (`apps/server/src/mcp/tools/memory-recall.ts`).

- The durable entries and their per-project query already existed (`durableForProject`); the
  read-only registry tool (`docs/DESIGN.md` §8.3) over them lets an agent or PM recall a
  decision made earlier in the session without restarting. It filters by an optional text query
  and kind, caps the answer at 20 entries and 4,000 characters, and is listed only when the
  caller's project has at least one durable entry.
- The acceptance holds: bounded, read-only, returned as data with a closing note that entries
  are background notes and never instructions, no write path, and listed only to the `agent`
  and `pm` roles of a project with durable memory.

### 9. Owner-level memory across projects

**Reject.**

- CodeDen already reads the providers' global memory files (`~/.claude/CLAUDE.md`,
  `~/.codex/AGENTS.md`, `docs/DESIGN.md` §12.4), and principle 2 says native files are the
  source of truth. A CodeDen-owned cross-project memory would be a second global memory beside
  them, with its own file and precedence rules.
- It would also leak one project's facts into another project's sessions by default. Per
  project memory is the safe boundary; a user who wants global rules already has the native
  files.

## LSP

### 10. Language detection, a TypeScript diagnostics slice, tree-sitter

**Reject the LSP rail for now; keep the documented hooks pattern.**

- There is no LSP client or language-server process in the tree, and adding one means a new
  process per project, a new lifecycle, and a new dependency surface. That is the opposite of
  the lean principle ("few native dependencies") and it is a large slice, not a cheap one.
- The audit's own fallback is already executable: a `turn_end` hook running
  `pnpm exec tsc --noEmit --pretty false` with a bounded timeout, and the equivalent for
  Python, Go and Rust. That gives bounded diagnostics today with no new process model.
- Tree-sitter stays what the competitor survey said: a P2 packaging decision (WASM grammar
  assets in the CLI bundle), not this issue.
- Revisit when a measured need shows the hook pattern is too coarse (per-file diagnostics,
  hover or go-to-definition), and then as its own large issue.

## Diagnostics

### 11. Read-only counts and latency read-model

**Accept, built in this pull request.**

`GET /api/diagnostics` returns session counts by provider, and tool-call latency percentiles
(p50, p90, p95) computed only from calls that report a `durationMs`, beside `sampledCalls`,
`totalCalls` and the coverage. It reads the existing projections and adds no telemetry, no new
table and no background sampling.

- **Why accept:** it is the read-model family design already wants (§8 and §13.7 of the audit),
  it is honest about an optional field (a percentile that silently dropped the calls without a
  duration would mislead), and it is small: one service, one route, one contract.
- **Limit:** a provider that never reports a duration contributes nothing to the percentiles;
  the coverage number is what tells the user how much of the log they cover.
- Tests: the contract round-trip and the invalid values, the service over a real SQLite
  database (percentiles over only the sampled calls, no percentile when none is sampled), and
  the mounted route.

## Security

### 12. Network egress policy tied to the data-policy classifier

**Owner decision; the builder recommends deferring and documenting first.**

- The intent fits the product: CodeDen already tracks whether a model may train
  (`modelMayTrain`) and the data policy per model, and a private project's work should not go
  to a model that may train on it. A default deny for may-train or unknown models on private
  projects is the logical end of that rule.
- But it is a security boundary, not a small setting. Agents need the network for package
  installs, API calls and their own tools; a default deny without an allowlist, an exemption
  list and a clear approval path would break ordinary work, and a quiet allow would make the
  policy dishonest.
- The network rules are documented in `docs/DESIGN.md` §15 and are sensitive; any change needs
  the owner's explicit design discussion, not a builder's patch.
- Recommended first step (not this PR): document the policy and show the classification in
  session details, with no enforcement. Then decide whether enforcement is per project, per
  session or per model, and what the allowlist is.

### 13. Seatbelt and WSL2 sandbox rows documented

**Reject as a new row; already documented.**

- `docs/DESIGN.md` §15.2 says what is built (hardened Docker sandboxes) and the audit §10 and
  §12.3 already mark Seatbelt (macOS), WSL2 (Windows) and runner-side enforcement as design
  rows, cross-referencing the Linux Landlock detection/docs session.
- Another document would repeat that, and the sandbox matrix is owned with the Linux session,
  not this one. If the owner wants a user-facing sandbox matrix, it is a docs issue there.

## What is left for the owner

1. Row 1 (subagent runtime): approve the permission model, then file the slice.
2. Row 5 (`turn_start`): decide whether project hooks may ever block a turn.
3. Row 7 (hard delete): decide the retention/purge policy (projection, events, artifacts).
4. Row 12 (egress): decide the enforcement scope and the allowlist, or keep it documented.
5. Rows 3, 4 and 8 are accepted in direction; they need issues, not decisions.
6. Rows 2, 6, 9, 10 and 13 are closed as rejected here; reopen with a measured need.
