# Server SCC decomposition plan (#131, plan-only)

Status: plan. No app code is changed by this document. The only implementation PR authorised
from it right now is Phase 1; later phases are separate PRs (see [Phases](#phases)).

Sources: issue #131, `docs/optimization-report.md` §5 and §9 row 1 (Phase 1, PR #113), issue #135
(small cycles), issue #139 (protected areas), and a fresh madge 8.0.0 run on this worktree's base
commit `51bfd0a9`.

## What the measurement says

The server "one giant SCC" is mostly a **type-import artifact**, not a runtime tangle:

- madge `--circular` on `apps/server/src/index.ts`: **292 cycle paths, 205 modules** (Phase 1
  reported 288 paths / 199 modules; the graph drifted slightly since).
- The largest strongly connected component (SCC) derived from madge's own dependency tree:
  **267 modules** (madge's cycle enumeration lists a subset of the SCC, so the SCC is the
  structural number to gate on).
- If `import type`-only edges are ignored, the whole server has **one runtime SCC of 4 modules**
  (`services/factory/{inherited-ci,overlap,pr-status,queue}.ts`). Every other cycle is held open by
  a type import.

That is why the top recommendation is a **type-contract split**, not a service rewrite:
`services/container.ts` value-imports 72 modules (it is the composition root), and those modules
type-import the aggregate back. The aggregate is the hub; the values are not.

## Baseline (committed)

`docs/plans/baselines/131-server-scc-baseline.json` records the baseline. Reproduce with:

```pwsh
pnpm dlx madge@8.0.0 --circular --extensions ts,tsx --json apps/server/src/index.ts
```

The entry file is required: `madge --circular apps/server/src` silently scans 0 files and reports
"no cycles" (Phase 1 pitfall).

| Metric | Baseline |
|---|---:|
| madge cycle paths | 292 |
| modules appearing in madge cycles | 205 |
| largest SCC (from madge tree) | 267 |
| largest runtime-only SCC (ignoring `import type` edges) | 4 |

Top hubs by cycle paths: `services/container.ts` 216 · `mcp/define.ts` 209 · `runner/client.ts`
175 · `services/runner-port.ts` 174 · `mcp/registry.ts` 167 · `mcp/endpoint.ts` 166 ·
`services/sessions/repo.ts` 154 · `services/sessions/fork.ts` 139 · `mcp/tools/index.ts` 134 ·
`services/factory/context.ts` 106 · `db/schema-core.ts` 102 · `db/schema.ts` 100.

## Current cycle map (file:line evidence)

Paths below are from `apps/server/src`. `T` = type-only import, `V` = value import.

### 1. Composition root ↔ MCP contract (the #131 slice)

```
services/container.ts:8      V -> mcp/registry.ts
services/container.ts:10     V -> mcp/tools/index.ts
mcp/registry.ts:3            T -> services/container.ts   (AppServices)
mcp/define.ts:3              T -> services/container.ts   (AppServices)
mcp/tools/index.ts:1         T -> mcp/define.ts
mcp/endpoint.ts:5            T -> mcp/registry.ts          (ToolRegistry)
runner/client.ts:25          T -> mcp/endpoint.ts          (McpHandler)
services/runner-port.ts:9    T -> runner/client.ts         (RunnerClient)
services/container.ts:45     V -> services/runner-port.ts
```

The same back-edge is repeated by the tool files that type-import `AppServices`:
`mcp/transcript.ts:6`, `mcp/tools/factory/shared.ts:2`, `mcp/tools/github/available.ts:1`,
`mcp/tools/github/create-pull-request.ts:2`, `mcp/tools/pm/issue-trust.ts:3`,
`mcp/tools/shared/helpers.ts:4`, `mcp/tools/shared/provider-choices.ts:2`.

Witness cycle (shortest through `mcp/registry.ts`):

```
services/container.ts:8 -> mcp/registry.ts:3 -> services/container.ts
```

and through the runner client:

```
services/container.ts:45 -> services/runner-port.ts:9 -> runner/client.ts:25
  -> mcp/endpoint.ts:5 -> mcp/registry.ts:3 -> mcp/define.ts:3 -> services/container.ts
```

The last hop lands on the composition root and is closed by `container.ts:8` (registry) or
`container.ts:10` (tools), which are the value imports that make the aggregate a hub.

### 2. Sessions cluster

```
db/schema-core.ts:35              T -> services/sessions/repo.ts   (StoredStartMeta)
services/sessions/repo.ts:45      T -> services/sessions/fork.ts   (ForkStart)
services/sessions/fork.ts:14      T -> services/sessions/launcher.ts (LaunchFork)
services/sessions/fork.ts:16      T -> services/sessions/repo.ts
services/sessions/launcher.ts:33  T -> services/sessions/fork.ts
services/sessions/launcher.ts:36  T -> services/sessions/repo.ts
services/sessions/compact.ts:4    T -> services/sessions/launcher.ts
services/sessions/compact.ts:6    T -> services/sessions/repo.ts
services/sessions/recovery.ts:4   V -> services/sessions/compact.ts
services/sessions/recovery.ts:5   T -> services/sessions/launcher.ts
services/sessions/recovery.ts:7   T -> services/sessions/repo.ts
services/sessions/recovery.ts:8   T -> services/sessions/session-service.ts
services/sessions/session-service.ts:59 V -> services/sessions/compact.ts
services/sessions/session-service.ts:61 V -> services/sessions/fork.ts
services/sessions/session-service.ts:64 T -> services/sessions/launcher.ts
services/sessions/session-service.ts:71 T -> services/sessions/repo.ts
```

### 3. Factory context cluster

```
services/factory/context.ts:22   T -> services/factory/item-cost.ts  (LedgerTurn)
services/factory/item-cost.ts:11 T -> services/factory/context.ts    (FactoryContext)
services/factory/context.ts:24   T -> services/factory/overlap.ts    (PrFiles)
```

`FactoryContext` is type-imported by 40 factory modules. The only **runtime** cycle in the whole
server is here:

```
services/factory/inherited-ci.ts:8  V -> services/factory/overlap.ts   (repairsMain)
services/factory/overlap.ts:3       V -> services/factory/pr-status.ts (ownedPr)
services/factory/pr-status.ts:11    V -> services/factory/queue.ts     (isRebasing, isUpdating, mergeQueue)
services/factory/queue.ts:13        V -> services/factory/inherited-ci.ts (waitsForMain)
```

### 4. Small server cycles

```
execution/backend.ts:11              T -> execution/box-login.ts      (DeviceFlow)
execution/box-login.ts:4             V -> execution/backend.ts        (BackendError)
services/workspace-fs/workspace-fs.ts:6/7 V -> local.ts / runner.ts
services/workspace-fs/local.ts:4     T -> workspace-fs.ts             (WorkspaceFs)
services/workspace-fs/runner.ts:11   T -> workspace-fs.ts             (WorkspaceFs)
services/sessions/worktree-cleanup.ts:20 V -> sessions/storage.ts     (StorageService)
services/sessions/storage.ts:16     T -> sessions/worktree-cleanup.ts (WorktreeCleanup)
events/projection-db.ts:6           V -> services/search/index-writer.ts (indexItem)
services/search/index-writer.ts:4   T -> events/projection-db.ts      (Tx)
execution/sandboxes.ts <-> execution/{box-accounts,box-transfer,runner-pools,sandbox-links}.ts
services/factory/step-spans.ts:4      T -> db/client.ts                (Db)
db/client.ts:6                       V -> services/factory/step-spans.ts (fillStepSpans)
```

## Target module boundaries

The invariant for every phase: **a type module may be imported by a consumer only if nothing it
imports can reach that consumer again.** We do not move a type into a "leaf" file while it still
imports half the graph.

### MCP contract (Phase 1)

| Module | Owns | Must not import |
|---|---|---|
| `mcp/define.ts` | `ServerTool`, `ServerToolContext`, `defineTool`, `ToolOutput`, `ToolError` | anything under `services/` |
| `mcp/registry.ts` | `ToolRegistry`, `ToolCaller`, listing/validation | anything under `services/` |
| `mcp/tool-services.ts` (new) | the tool-facing services aggregate (the 16 members tools use: `factory`, `orchestration`, `sessionRepo`, `browser`, `automations`, `inbox`, `artifacts`, `paths`, `projects`, `sessions`, `db`, `github`, `images`, `questions`, `settings`, `store`) | `services/container.ts` |
| `mcp/handler.ts` (new, optional) | `McpHandler`, `McpRequestOptions` | `runner/` |
| `services/container.ts` | `AppServices`, `ServicesOptions`, `createServices` (composition only) | `mcp/tools/**` types, `mcp/define.ts` |

`ServerTool` becomes generic over the services type (`ServerTool<TInput, S, Services = unknown>`),
so `define.ts` knows nothing about the aggregate. `ToolRegistry` keeps `services: unknown` and
passes it through `AnyServerTool` (`any` erases at the heterogeneous boundary); tools that want
types annotate their own handler with `ToolServices`. `AppServices` **stays in `container.ts`**:
moving it as-is would only rename the hub, because the aggregate names 72 service classes and most
of them (50) can still reach `mcp/endpoint.ts` after Phase 1 (verified on the madge tree -- see the
decision log). Moving it would become useful only after the phases below narrow the fields to
interfaces.

### Service type modules (Phases 2-4)

| Module | Moves | Breaks |
|---|---|---|
| `services/sessions/types.ts` (or `ports.ts`) | `StoredStartMeta`, `FileEditCall`, `ForkStart`, `LaunchFork`, `SessionLauncher` port, `SessionRepo` port | `db/schema-core.ts:35`, `repo.ts:45`, `fork.ts:14/16`, `launcher.ts:33/36`, `compact.ts:4/6`, `recovery.ts:5/7/8`, `session-service.ts:64/71` |
| `services/factory/context-types.ts` | `FactoryContext`'s pure data part and `LedgerTurn`, `PrFiles` | `context.ts:22/24`, `item-cost.ts:11` |
| `services/factory/overlap-types.ts` | `PrFiles` if it does not fit the context split | `context.ts:24` |
| `execution/types.ts` | `SandboxServiceDeps`, `SandboxService`, `DeviceFlow` | `execution/backend.ts:11`, `execution/box-*.ts`, `execution/runner-pools.ts`, `execution/sandbox-links.ts`, `services/sessions/{launcher,session-service,worktree-cleanup}.ts`, `services/factory/runner-audit.ts` |
| `services/workspace-fs/types.ts` | `WorkspaceFs` | `workspace-fs/local.ts:4`, `workspace-fs/runner.ts:11` |
| `services/sessions/storage-types.ts` (or move `StorageService`'s interface) | `WorktreeCleanup` port | `sessions/storage.ts:16` |
| `events/types.ts` (or `events/projection-db.ts` keeps `Tx`) | `Tx` | `services/search/index-writer.ts:4` |

No Drizzle schema file is edited for a cycle reason. `db/schema-core.ts` keeps importing a type,
but from a leaf module instead of `services/sessions/repo.ts`.

## Phases

Each phase is one PR, independently releasable. Predictions are from replaying the change's edge
removal on the committed madge tree; the cycle-path bounds are conservative (they count only the
paths that madge reported at baseline).

| Phase | Scope | Predicted largest SCC | madge paths gate |
|---|---|---:|---:|
| 0 | Baseline + this plan (this PR) | 267 | 292 recorded |
| 1 | MCP contract split | ≤ 136 (≤ 134 with `mcp/handler.ts`) | ≤ 76 |
| 2 | Sessions ports/types | ≤ 58 | ≤ 43 |
| 3 | Factory context types | ≤ 24 | ≤ 14 |
| 4 | Orchestration/execution/remaining type edges | ≤ 4 | ≤ 3, all inside the runtime factory SCC |
| 5 | Runtime factory cycle | 0 | 0 |
| 6 | Ratchet in CI | 0 | 0 |

### Phase 0 -- baseline and guard (this PR)

- Commit the madge baseline and this plan.
- Exit: the command above reproduces 292 paths / 205 modules on `51bfd0a9`; the baseline file
  parses and its `largestScc` has 267 entries.
- Risk: none (docs only).

### Phase 1 -- MCP contract split (the authorised implementation PR)

Steps:

1. Add `mcp/tool-services.ts` with the tool-facing aggregate. Type-import the concrete service
   classes it needs; never import `services/container.ts`.
2. Make `ServerTool`/`ServerToolContext` generic over `Services` (default `unknown`); remove the
   `AppServices` import from `mcp/define.ts`.
3. Make `ToolRegistry` store `services: unknown` (no `services/` import); remove the `AppServices`
   import from `mcp/registry.ts`.
4. Point the 8 MCP files listed above (the transcript plus 7 tool/shared files) at `mcp/tool-services.ts`.
5. Optional: move `McpHandler`/`McpRequestOptions` to `mcp/handler.ts` and import them there from
   `runner/client.ts` and `runner/hub.ts` (measured effect: 136 -> 134; do it only if it is a
   one-line move, it is not the point of the phase).
6. `services/container.ts` keeps `AppServices` and instantiates `new ToolRegistry(allTools, services, log)`.

Guards:

- `grep -R "services/container" apps/server/src/mcp` returns nothing.
- `pnpm typecheck && pnpm lint`.
- Server suite: sessions and the MCP-over-runner tests (`pnpm --filter @codeden/server test`).
- madge: `services/container.ts`, `mcp/define.ts`, `mcp/registry.ts` appear in **0** cycle paths;
  largest SCC ≤ 136; cycle paths ≤ 76.

Risk: M. It is type-only at runtime (`import type` is erased), so a failure is a compile/test
failure, not a behaviour change. Roll back by reverting the PR.

### Phase 2 -- sessions ports/types

Moves: `StoredStartMeta`, `FileEditCall`, `ForkStart`, `LaunchFork`, and the `SessionLauncher` /
`SessionRepo` consumer-facing interfaces into `services/sessions/types.ts` (or `ports.ts`).
`SessionRepo`/`SessionLauncher` implement them; consumers import the port.

- Exit: largest SCC ≤ 58; paths ≤ 43; `db/schema-core.ts` no longer imports `services/sessions/repo.ts`.
- Tests: sessions suites plus one harness run (start a session, run a turn, approvals).
- Risk: M-H (session core). Do it in two commits (launcher first, then repo) so a regression bisects.

### Phase 3 -- factory context types

Moves: split `FactoryContext` into a data type module and the service aggregate; move `LedgerTurn`
and `PrFiles` next to the data type.

- Exit: largest SCC ≤ 24; paths ≤ 14.
- Tests: factory service suites (merge gates, queue, checks).
- Risk: M (factory logic is behaviour-heavy even though the edges are types).

### Phase 4 -- orchestration, execution and the remaining type cycles

Targets: `services/orchestration/orchestration-service.ts`, `services/factory/github-port.ts`,
`execution/sandboxes.ts`, `execution/box-login.ts`, `services/workspace-fs/workspace-fs.ts`,
`services/sessions/worktree-cleanup.ts`, `events/projection-db.ts`,
`services/factory/step-spans.ts` (the inbound type edges listed in the map).

- Exit: largest SCC ≤ 4 and the only remaining SCC is the runtime factory one; the small cycles
  above are gone.
- Tests: orchestration, execution and workspace-fs suites; factory suite still green.
- Risk: M.

### Phase 5 -- the runtime factory cycle

The four value edges in the factory map are helper functions shared across the loop. Extract them
into a dependency-neutral module (e.g. `factory/merge-state.ts` for `repairsMain`, `ownedPr`,
`isRebasing`, `isUpdating`, `mergeQueue`, `waitsForMain`) or invert with a port owned by the caller.

- Exit: madge reports **0** cycle paths; runtime-only SCC count 0.
- Tests: factory suites, including the merge-gate and queue tests (this phase changes values, not
  just types).
- Risk: M. This is the only phase that can change behaviour; keep each helper move mechanical and
  covered by the existing tests.

### Phase 6 -- ratchet

Add a CI check (dependency-cruiser config or a madge script) that fails on any new cycle and on
the boundary rules (`mcp/define.ts`, `mcp/registry.ts` must not import `services/`; `services/` must
not import `mcp/tools/`). Do not add path exclusions to make the number smaller.

- Exit: the gate is green on `main` and fails on a deliberately reintroduced cycle (verified
  locally before merge).
- Risk: L.

## What NOT to touch

Protected by #139 (owner-gated; DESIGN locked decisions):

- `apps/server/drizzle/**` -- migrations and snapshots. Never edit, squash or regenerate for a
  cycle. `apps/server/test/migration-chain.test.ts` must keep passing.
- `packages/contracts/**` -- zod schemas and barrel exports are the cross-process compat surface.
  No schema, export or barrel change for a cycle; `packages/contracts/test/**` round-trips must
  keep passing.

Also out of bounds for this plan:

- `apps/runner/**`, `apps/desktop/**`, `packages/providers/**` -- owned by #135 (see below).
- Any behaviour change outside Phase 5; no drive-by refactors, renames or formatting in the same PR.
- Changing madge inputs (exclusions, extensions, entry) to lower the count. The baseline command is
  the contract.
- Editing `db/schema*.ts` to break a cycle. Fix the service side (move the type).
- DESIGN locked decisions (`docs/DESIGN.md` §3): plain TypeScript, SQLite+Drizzle, Biome/Vitest.

## Coordination with #135 (small cycles)

#135 fixes cycles in other packages; this plan fixes cycles in `apps/server`. There is **no shared
file** between them, so they can land in either order. Ownership table:

| Cycle | Owner |
|---|---|
| `apps/runner` `workspace/removal.ts <-> workspace/recovery.ts` | #135 |
| `apps/desktop` `browser/relay.ts <-> browser/relay-connection.ts` | #135 |
| `packages/providers` policy cluster (5 cycles) | #135 |
| `apps/server` giant SCC (this document) | #131 |
| `apps/server` `execution/backend.ts <-> execution/box-login.ts` | #131, Phase 4 |
| `apps/server` `execution/sandboxes.ts` cluster | #131, Phase 4 |
| `apps/server` `workspace-fs/*` | #131, Phase 4 |
| `apps/server` `sessions/worktree-cleanup.ts <-> sessions/storage.ts` | #131, Phase 4 |
| `apps/server` `events/projection-db.ts <-> search/index-writer.ts` | #131, Phase 4 |
| `apps/server` `factory/step-spans.ts <-> db/client.ts` | #131, Phase 4 |
| `apps/server` factory runtime 4-cycle | #131, Phase 5 |
| `apps/server` sessions/db/factory type clusters | #131, Phases 2-3 |

`services/runner-port.ts` is a server file: it belongs to #131 even though its name says runner.
If #135 changes provider type exports, rebase #131 branches and re-run the baseline; the count is
load-independent so the comparison stays valid.

## Decision log

- **Keep `AppServices` in `container.ts` for now.** Moving it to `services/app-services.ts` was
  simulated: the aggregate imports 72 service modules, and in the post-Phase-1 graph 50 of them
  still reach `mcp/endpoint.ts`, so the new file would immediately be a hub in the same SCC. The
  useful move is the generic MCP contract, not relocating the aggregate.
- **Gate on the SCC, not only on madge paths.** madge's cycle list covered 205 modules while the
  SCC from its own tree has 267. Paths are the repeatable report metric; the SCC is the structural
  truth. A phase exits only when both move.
- **Type-only first.** 394 of the 1,134 internal edges of the largest SCC in the source parse are
  `import type`; the runtime graph has one 4-module cycle. Rewriting services before the type
  boundaries would be work without a measured payoff.

## Assumptions

- The plan is for the fork (`MylesThePro1/codeden`), not upstream.
- Phase 1 is the only phase to implement now; Phases 2-6 should get their own issues/PRs and the
  owner's go-ahead before code.
- `mcp/tool-services.ts` starts as a concrete aggregate; narrowing it to structural capability
  interfaces is a later refinement, not required to break the cycle.
