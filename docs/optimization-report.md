# Optimization report — Phase 1 (measure first)

Measured 2026-12-14 on the Phase-1 worktree (`codeden/optimization-phase-1-measure-everything-5cf3`,
base `main` of MylesThePro1/codeden). No app code was changed for this report; only the reusable
measurement scripts under `scripts/` were added (`measure-loc.mjs`, `measure-functions.mjs`,
`perf-storage-prof.ts`, `perf-ingest-prof.ts`, `perf-startup.ts`).

**Machine (read every absolute number with this caveat):** Windows x64, Node v24.16.0, pnpm 10.12.1,
12 cores, ~32 GB RAM. **CPU load was 100% at both the first and last sample** (many agents running);
repeated runs of the same suite varied 3–4× (see §7). Structural/relative numbers (ratios, medians of
in-process work, byte counts, cycle counts) are load-independent; wall-clock absolutes are not.
`cloc`/`tokei` are not installed here, so LOC uses `git ls-files` + scripted line counts (repro in §10).

## 1. LOC — is "600k lines" real?

Tracked files: 2,905 (2,866 text, 39 binary/uncounted). **Total tracked text: 518,809 lines.**
The "600k" figure is not reproducible from tracked files; it presumably came from counting a built
working tree (`node_modules/`, `dist/`, release artifacts). Hand-written code is much smaller:

| Class | Files | Lines | % of tracked text |
|---|---:|---:|---:|
| Source (hand-written `.ts/.tsx/.js`, excl. tests/generated) | 2,254 | 241,764 | 46.6% |
| Tests | 397 | 76,908 | 14.8% |
| **Generated: Drizzle migrations + snapshots** (`apps/server/drizzle/`) | 96 | **176,580** | **34.0%** |
| Config/data (incl. `pnpm-lock.yaml` 11,305) | 27 | 12,472 | 2.4% |
| Docs (Markdown) | 68 | 8,112 | 1.6% |
| Generated: shadcn/ui (`apps/web/src/components/ui/`) | 20 | 2,261 | 0.4% |
| Style/markup | 4 | 712 | 0.1% |
| **Total tracked text** | 2,866 | **518,809** | 100% |

Hand-authored code (source + tests) = **318,672 lines**. Drizzle snapshots alone are 55% the size of
all hand-written code. By extension (`.ts` 267,986 incl. tests · `.json` 176,507 ≈ all Drizzle ·
`.tsx` 50,240 · `.yaml` 11,318 ≈ lockfile).

Per package (source / test / generated):

| Package | Source | Test | Generated | Total text |
|---|---:|---:|---:|---:|
| apps/server | 81,535 | 33,356 | 176,580 (drizzle) | 292,047 |
| apps/web | 82,243 | 5,213 | 2,261 (shadcn) | 90,554 |
| packages/providers | 43,416 | 19,777 | — (8,127 of source is generated Codex protocol types, §4) | 63,365 |
| packages/contracts | 15,993 | 10,788 | — | 26,802 |
| apps/runner | 10,539 | 4,864 | — | 15,691 |
| apps/desktop | 5,314 | 2,199 | — | 7,559 |
| apps/cli | 1,586 | 711 | — | 2,366 |
| (root: scripts, config, docs) | 1,138 | — | — | 20,425 |

Two large generated/dev-only blocks inside "source": the web **mock API client**
(`apps/web/src/lib/api/mock/`, 46 files, **9,511 lines**, dev/test only via `VITE_CODEDEN_MOCK`) and
generated Codex app-server types (`packages/providers/src/codex/protocol/`, 735 files, **8,127 lines**).

## 2. Biggest files and functions

Top 25 source files (excl. tests/generated). Full list is in the repro output (§10).

| Lines | File |
|---:|---|
| 1,240 | packages/contracts/src/factory-api.ts |
| 1,224 | apps/server/src/services/sessions/session-service.ts |
| 1,176 | apps/server/src/services/factory/factory-service.ts |
| 946 | packages/contracts/src/api.ts |
| 889 | apps/server/src/services/sessions/launcher.ts |
| 848 | apps/server/src/runner/client.ts |
| 829 | apps/web/src/lib/api/mock/factory.ts |
| 774 | apps/server/src/services/sessions/repo.ts |
| 762 | apps/server/src/services/orchestration/role-limit-switch.ts |
| 690 | apps/server/src/services/container.ts |
| 669 | apps/web/src/lib/api/mock/fixtures/world.ts |
| 654 | apps/server/src/services/sessions/worktree-cleanup.ts |
| 640 | packages/providers/src/codex/protocol/v2/index.ts |
| 634 | apps/server/src/services/factory/github-port.ts |
| 617 | apps/server/src/services/factory/sessions.ts |
| 609 | apps/server/scripts/docker-check.ts |
| 591 | packages/contracts/src/runner/commands.ts |
| 576 | packages/providers/src/fake/session.ts |
| 574 | packages/contracts/src/runner/browser.ts |
| 548 | apps/server/src/services/factory/store.ts |
| 546 | packages/providers/src/codex/session.ts |
| 540 | packages/providers/src/claude/session.ts |
| 540 | packages/providers/src/opencode/session.ts |
| 538 | apps/server/src/server.ts |
| 530 | packages/providers/src/acp/session.ts |

Biggest functions — **method:** TypeScript 7 no longer exposes a JS compiler API, so spans come from
the Oxc AST via Vite's `parseSync` (`scripts/measure-functions.mjs`): every function/method/arrow,
span = end-line − start-line + 1. 17,734 functions found; **>50 lines: 622 · >100: 171 · >200: 34 · >300: 10**.

| Lines | Function | Where |
|---:|---|---|
| 593 | mockFactoryApi | apps/web/src/lib/api/mock/factory.ts:188 |
| 442 | createMockClient | apps/web/src/lib/api/mock/index.ts:57 |
| 434 | createServices | apps/server/src/services/container.ts:227 |
| 421 | main | apps/server/scripts/docker-check.ts:160 |
| 398 | ThreadHeader | apps/web/src/components/thread/thread-header.tsx:111 |
| 353 | ModelPicker | apps/web/src/components/composer/model-picker/model-picker.tsx:96 |
| 343 | mockOrchestration | apps/web/src/lib/api/mock/orchestration.ts:64 |
| 321 | startRunner | apps/runner/src/runner.ts:124 |
| 319 | startOwnedServer | apps/server/src/server.ts:208 |
| 302 | FloorScene | apps/web/src/components/factory-view/floor/floor-scene.tsx:80 |

Server-only top: `createServices` 434 · `startOwnedServer` 319 · `evaluateChecks` 229
(services/factory/checks.ts:177) · `advanceVerifying` 215 · `createApi` 164. Providers top:
`classifyActions` 147 (policy/risk.ts:254) — the risk classifier is well-factored. The three largest
functions overall are the dev-only mock client.

## 3. Duplication (jscpd)

`pnpm dlx jscpd@latest` over `*/src` (excl. shadcn ui), defaults (minTokens 50), **9.4 s runtime**:

| Metric | Value |
|---|---|
| Duplicated lines | 1,904 / 234,080 (**0.81%**) |
| Clone pairs | 157 |
| Worst files (duplicated lines) | services/sessions/handoff.ts 177 · review.ts 123 · codex/session.ts 113 · lib/api/mock/index.ts 100 · opencode/session.ts 98 · opencode/policy.ts 91 |
| Biggest single clone | 91 lines: codex/protocol/ServerNotification.ts ↔ ServerNotificationEnvelope.ts (generated types — ignore) |
| Notable real clones | claude/adapter.ts ↔ codex/adapter.ts (43) · handoff-dialog ↔ review-dialog (39) · handoff.ts ↔ review.ts (29+26) · acp/policy ↔ opencode/policy (26) |

Verdict in §9: duplication is healthy; the handoff/review pair is the only structural candidate.

## 4. Dead code (knip)

`pnpm dlx knip --reporter json` (exit 1 = issues found). Totals: **18 unused files · 680 unused
exports · 917 unused types · 9 unused dependencies + 5 unused devDependencies**.

- **Unused files (18) — all false positives.** Every one is a directly-executed script
  (server/scripts/{docker,perf,search}-bench, test-under-load) or a fixture spawned by path
  (fake runners, fake npm/agent binaries). Low confidence as deletions; keep.
- **Unused types (917) — dominated by generated code:** 828 in 144 files under
  `packages/providers/src/codex/protocol/v2/` (generated from the installed Codex; §1). Exclude from
  any future knip config rather than delete.
- **Unused exports (680):** web 284 · server 261 · providers 72 · runner 51 · desktop 9. Largest
  hand-written clusters: runner/browser/index.ts (26), factory-view floor/scene helpers, server
  setup checks/prompts. Many are barrel re-exports; contracts schemas are compat surface (see §9 plan).
- **Unused deps — grep-verified zero references (high confidence):** web: `@codemirror/lang-javascript`,
  `@codemirror/merge`, `hono` (browser SPA importing a server framework — unused), devDep
  `@testing-library/user-event`; providers: `@decimalturn/toml-patch` (server declares and uses its own copy).
- **Verified false alarms (do not remove):** cli/desktop `@napi-rs/keyring` (used in server secrets +
  bundled), cli `node-pty` (used in `apps/cli/src/doctor.ts` — knip missed the dynamic use),
  cli/desktop devDep `@codeden/web` (build-time packaging).

## 5. Circular dependencies (madge)

**Pitfall found:** `madge --circular <directory>` silently processes **0 files** and reports "no
cycles" — every package must be invoked with an entry file. Correct results (madge 8.0.0):

| Package (entry) | Files | Cycles |
|---|---|---|
| packages/contracts (`src/index.ts`) | 80 | **0** |
| apps/cli (`src/cli.ts`) | 12 | **0** |
| apps/runner (`src/main.ts`) | 63 | **1**: `workspace/removal.ts ↔ workspace/recovery.ts` |
| apps/desktop (`src/main/main.ts`) | 46 | **1**: `browser/relay.ts ↔ browser/relay-connection.ts` |
| packages/providers (`src/index.ts`) | 965 | **5**: policy/paths→current-folder→shell-builder→ps-assignments→shell→ps-variables; shell-builder→ps-assignments→shell; inline-scripts→start-process; cursor/detect↔probe; fake/adapter↔session |
| apps/server (`src/index.ts`) | ~490 | **288 cycle paths, 199 modules — one giant SCC.** Hubs: `services/container.ts` (in 212 paths), `mcp/define.ts` (205), `runner/client.ts`, `services/runner-port.ts`, `mcp/registry.ts`, `services/sessions/repo.ts`. The composition root (`createServices`, §2) is imported back through `mcp/define.ts` ← `mcp/registry.ts` ← `mcp/endpoint.ts` ← `runner/client.ts`. |
| apps/web (`src/main.tsx`) | **3 only** | **Invalid** — madge cannot resolve the Vite `@/` alias here (16 warnings); result discarded. Use dependency-cruiser for web (Phase 2 trial). |

Phase 2 follow-up (PR #229, issue #135): the runner, desktop, and providers entry graphs now have **0 cycles** each. The server graph remains unchanged; PR #327 delivered the #131 decomposition plan only, with implementation deferred pending the profiler ranking in #132.

## 6. Bundle (web)

`pnpm --filter @codeden/web build`: **49.3 s** Vite time (61.5 s wall under load). **No sourcemaps are
emitted** (0 `.map` files), so source-map-explorer has nothing to read without a `--sourcemap` rebuild.

| Chunk | Raw | gzip (Vite) |
|---|---:|---:|
| Entry `index-*.js` | 331 kB | 103 kB |
| Preloaded by `index.html` (55 assets total) | **1,309 kB** | — |
| └ largest preloads | api 302 kB · react 293 kB · thread-view 326 kB · mobile-nav 118 kB | |
| Lazy: floor-scene (three) | 685 kB | 187 kB |
| Lazy: code-editor (CodeMirror) | 518 kB | 180 kB |
| Lazy: terminal-view (xterm) | 334 kB | 84 kB |
| Lazy: reports | 392 kB | 115 kB |
| All JS (520 chunks) | 15.5 MB | 3.6 MB |

Most chunks are on-demand shiki language grammars (e.g. emacs-lisp 771 kB raw / 194 kB gz,
cpp 767/52) — large in total, never on the entry path. **Chunk-budget guard still passes:**
`apps/web/test/entry-chunk.test.ts` — 8/8 tests pass (62.6 s Vitest duration under load; environment
setup is 69% of it). Note it guards the static-import graph, while the build additionally
*preloads* `thread-view` (326 kB) from `index.html` — worth a Phase-2 check of route-preload intent.

## 7. Timings

Representative suites, targeted runs (full `pnpm test` not run — load-flaky on this machine by
design, see AGENTS.md). Vitest `Duration` per run; spread is the load signature — quote medians only
with the spread. `pnpm install --frozen-lockfile` (971 pkgs, all from store): **3m 13.5 s**.

| Suite | Runs (Vitest s) | Median | Notes |
|---|---|---:|---|
| contracts `test/api.test.ts` | 22.2 / 16.5 / 25.0 | 22.2 s | pass ×3 |
| providers `test/agent-env.test.ts` | 86.5 / 75.7 / 21.6 | 75.7 s | run 1 **failed** (timeout flake under load) |
| runner `test/browser-launcher-unit.test.ts` | 84.4 / 15.9 / 38.5 | 38.5 s | pass ×3 |
| server `test/auto-retry.test.ts` | 157.7 / 43.7 | — (n=2) | pass ×2 |
| web `test/entry-chunk.test.ts` | 62.6 | 62.6 s | pass; jsdom env dominates |

perf-bench (`apps/server/scripts/perf-bench.ts --sessions 5 --workspaces 150`, 6,000 files; 723 s
wall under load — absolutes below are load-polluted except where noted):

| Measure | Value |
|---|---|
| Server+runner start (`startHarness`) | 94,205 ms — load-dominated, do not quote |
| First `GET /sessions` after start | 204 ms |
| Session create → idle (median / p95, n=5) | 24,185 / 38,620 ms — includes real runner spawn under load |
| `GET /sessions` list (median / p95) | **2.6 / 5.5 ms** (structural, in-process) |
| `GET /sessions/:id` detail (median / p95) | **2.5 / 5.0 ms** |
| CPU during 40 list+detail requests | 66.4% of one core |
| Server memory (in-process only) | RSS 206 MB · heap 86 MB · external 6.6 MB |
| Storage scan, 150 workspaces: cold | 11,152 ms, max event-loop lag 736 ms |
| └ restart (warm cache) | 1,054 ms (**10.6× faster**), lag 325 ms |
| └ after 1 deep file change | 1,494 ms |
| └ invalidate one workspace | 332 ms |

Server startup on a **temp fixture home** (`startServer({runner:false})`, §10): ready in
19,527 ms (cold tsx transform) / **719 ms** / 2,639 ms; first `GET /sessions` 200 in 320/28/18 ms.
Warm median ≈ 0.7–2.6 s. Event ingest / DB write path (temp DB, batches of 100 `pty.exited`):
20,000 events in 8,056 ms (**2,483 ev/s**, 40.3 ms/batch) under a load spike, and 1,895 ms
(**10,552 ev/s**, 9.5 ms/batch) on the profiled run — quote as a load-dependent range.

## 8. Hot-path profiles (`node --cpu-prof`)

- **Storage scan** (`scripts/perf-storage-prof.ts`, 60 warm refreshes of 150 ws × 40 files,
  ~37–64 ms each): top self-time is filesystem syscalls (`lstat` ≈9%, `open` ≈6%) plus tsx startup
  noise; app functions (`restore`, tree walk) are ≤2.3% each. **No JS hot spot** — cost is syscall
  count on the cold path, already mitigated by the meter cache (10.6× restart win above).
- **Event ingest** (20k events): top self-time is drizzle/node-sqlite statement preparation
  (`prepareQuery` 6.2%, `get` 5.5%); no app function exceeds ~2%. **SQLite/drizzle-bound, not app-bound.**
- clinic/0x were not needed: `--cpu-prof` answered both questions directly (see verdicts).

## 9. Ranked slimming / maintainability plan (Phase 2/3 input — nothing deleted here)

Risk: L/M/H. **Protected** = DESIGN locked decisions (§3: plain TypeScript, SQLite+Drizzle, Biome/
Vitest tooling), migration-chain integrity, or contracts compat — owner-gated, needs design discussion.

| # | Cut / change | Files | Expected drop | Risk | Guarded by | Protected? |
|---|---|---|---|---|---|---|
| 1 | Break the server SCC at the composition root: `mcp/define.ts` must not import `services/container.ts` (type-only/registry split); lifts 212 cycle paths | container.ts, mcp/{define,registry,endpoint}.ts, runner/client.ts, services/runner-port.ts | ~0 LOC (top maintainability win) | M | server suite (sessions, MCP-over-runner) | No |
| 2 | Remove 5 grep-verified unused deps: web `@codemirror/lang-javascript`, `@codemirror/merge`, `hono`, dev `@testing-library/user-event`; providers `@decimalturn/toml-patch`; re-check keyring/node-pty/`@codeden/web` stays | 3 package.jsons | install size ↓ (small); 0 LOC | L | typecheck + web/provider suites | No |
| 3 | Audit the 9,511-line dev-only mock client against real API shapes; dedupe handoff↔review server pair (203 dup lines) + handoff/review dialogs | apps/web/src/lib/api/mock/**, apps/server/src/services/sessions/{handoff,review}.ts | mock: up to ~2–4k LOC if shape-shared; dup pair ~200 | M (mock) / L (dup) | web tests using mock; server handoff/review tests | No |
| 4 | Fix the 2 small cycles: runner `removal↔recovery`, desktop `relay↔relay-connection`; providers policy cluster (5 cycles in one folder — extract shared ps-* helpers) | listed in §5 | ~0 LOC | L–M | runner workspace tests; providers policy tests | No |
| 5 | Turn jscpd + knip into warn-only CI ratchets with generated-code exclusions (codex/protocol, drizzle, shadcn ui, fixtures by path) | new config only | prevents regrowth; ~680 unused exports become visible debt, deletable only per-file with grep proof | L | CI itself | No |
| 6 | Investigate why `index.html` preloads `thread-view` (326 kB of the 1,309 kB preload closure); tune TanStack route preload if unintentional | apps/web router/routes | first-load ↑ up to ~300 kB raw | M | entry-chunk.test + manual UX check | No |
| 7 | Phase-2 attribution: one `--sourcemap` build + source-map-explorer pass over the 331 kB entry; then a size-limit byte ratchet | build config | knowledge → entry budget | L | entry-chunk.test | No |
| 8 | **Do not cut:** Drizzle snapshots (176,580 lines) — the migration chain must stay one chain (`migration-chain.test.ts`); squashing is a migration-strategy decision, not a deletion | apps/server/drizzle/** | 0 (deferred) | H if attempted | migration-chain.test | **Yes — migrations** |
| 9 | **Do not cut blindly:** contracts schemas/barrel exports flagged by knip — zod schemas are the cross-process compat surface (server/runner/web/cli) | packages/contracts/** | 0 without compat audit | H | contracts round-trip tests | **Yes — contracts compat** |

Expected honest total from #2+#3 (the only true LOC cuts): **roughly 2–5k lines (~1% of hand-written
code)** — this codebase is already lean; the wins are structural (#1, #4 cycles; #6 first-load),
not mass deletion. The 176k drizzle + 28k generated/mock-adjacent lines are context, not debt.

### Tooling verdicts

| Tool | Verdict | Evidence (one line) |
|---|---|---|
| knip | **Adopt** (warn-only ratchet, generated excluded) | Found 5 real unused deps + 680 unused exports in one 1-pass run; false positives (18 files) are all path-spawned scripts/fixtures |
| jscpd | **Adopt** (manual/quarterly, threshold ~1%) | 0.81% duplicated, 9.4 s runtime — cheap health check; handoff/review is the only real candidate |
| madge | **Adopt for server/providers with entry-file invocation; skip for web** | Found the 288-path server SCC; but directory mode silently scans 0 files and web `@/` alias breaks it (3 files) — trial dependency-cruiser for web in Phase 2 |
| source-map-explorer | **Skip now, revisit Phase 2** | No sourcemaps emitted (0 `.map`); needs a `--sourcemap` rebuild first — only worth it to attribute the 331 kB entry (#7) |
| size-limit | **Adopt later (Phase 3)** | entry-chunk.test already guards structure in CI; a byte ratchet adds value only after Phase-2 attribution sets a sane budget |
| clinic / 0x | **Skip** | `node --cpu-prof` produced both profiles needed (§8); no gap for them to fill |
| vitest bench | **Skip** | perf-bench (#8) + targeted profiles cover the hot paths; bench would add flake/maintenance surface under load |
| biome stricter (complexity) | **Adopt as info-level ratchet** | Trial `--only=complexity/noExcessiveCognitiveComplexity` on server/src: 170 infos / 488 files — error-level would block today; unused-imports is already error-level and clean (`biome check .` passes) |

### Language assessment: keep TypeScript — yes, no native rewrite

- **Locked:** DESIGN §3 records "Plain TypeScript (strict), ESM. No Effect" as a locked decision;
  changing language needs an explicit design discussion + DESIGN update. The burden of proof is on change.
- **No measured hot spot to hand off:** storage scan is `lstat`/`open`-bound (top app function ≤2.3%),
  event ingest is drizzle/SQLite statement preparation (top app function ~2%), request serving is
  2.5 ms median in-process. A Rust/native port of any of these speeds up nothing that was measured.
- **The slow absolutes are not language costs:** session-start latency is process spawn + provider
  turn time; test/build wall-times are machine load (100% CPU, 3–4× run variance).
- **The boundary is load-bearing:** one zod schema set in `packages/contracts` types server, runner,
  web and CLI together; splitting languages splits that contract. Native modules already exist exactly
  where needed (node-pty, node:sqlite).
- **Keep/change:** keep TS everywhere; spend Phase 2/3 effort on the SCC (#1), preload closure (#6),
  and ratchets (#5) — all language-independent wins. Revisit only if a future profile shows a named
  JS function dominating CPU; none does today.

## 10. Repro commands (copy-pasteable)

```pwsh
# LOC (no cloc/tokei on this machine)
node scripts/measure-loc.mjs --json loc.json

# Biggest functions (Oxc AST via Vite parseSync; TS7 has no JS compiler API)
node scripts/measure-functions.mjs

# Duplication (no dependency added; src only, shadcn excluded)
pnpm dlx jscpd@latest apps/server/src apps/runner/src apps/web/src apps/cli/src apps/desktop/src packages/contracts/src packages/providers/src --reporters json --output "$env:TEMP\jscpd-out" --ignore "**/components/ui/**"

# Dead code (first stdout line is a vitest banner on this machine — JSON is line 2)
pnpm dlx knip --reporter json > "$env:TEMP\knip.json"

# Circular deps — ENTRY FILE required; a directory argument silently scans 0 files
pnpm dlx madge --circular --extensions ts,tsx packages/contracts/src/index.ts
pnpm dlx madge --circular --extensions ts,tsx packages/providers/src/index.ts
pnpm dlx madge --circular --extensions ts,tsx apps/server/src/index.ts     # 288 paths; add --json for analysis
pnpm dlx madge --circular --extensions ts,tsx apps/runner/src/main.ts
pnpm dlx madge --circular --extensions ts,tsx apps/cli/src/cli.ts
pnpm dlx madge --circular --extensions ts,tsx apps/desktop/src/main/main.ts
# apps/web: madge resolves only 3 files through the @/ alias — result invalid, do not quote

# Bundle + entry-chunk budget guard
pnpm --filter @codeden/web build
pnpm --filter @codeden/web exec vitest run test/entry-chunk.test.ts

# Timings (targeted; full pnpm test is load-flaky on this machine)
pnpm --filter @codeden/contracts exec vitest run test/api.test.ts
pnpm --filter @codeden/providers exec vitest run test/agent-env.test.ts
pnpm --filter @codeden/runner exec vitest run test/browser-launcher-unit.test.ts
pnpm --filter @codeden/server exec vitest run test/auto-retry.test.ts

# Hot paths (temp homes/DBs only — never the real CodeDen home)
node --import tsx apps/server/scripts/perf-bench.ts --sessions 5 --workspaces 150 --json
node --import tsx scripts/perf-startup.ts
node --import tsx scripts/perf-ingest-prof.ts
node --import tsx scripts/perf-storage-prof.ts build
node --cpu-prof --cpu-prof-dir="$env:TEMP\cpuprof" --import tsx scripts/perf-storage-prof.ts scan
node --cpu-prof --cpu-prof-dir="$env:TEMP\cpuprof" --import tsx scripts/perf-ingest-prof.ts

# Biome stricter-complexity trial (info level today)
pnpm exec biome lint --only=complexity/noExcessiveCognitiveComplexity apps/server/src
pnpm exec biome check .
```

*Phase 2 (plan) and Phase 3 (optimize) follow from these numbers in later sessions; this PR changes
no app code.*
