# Rust port plan for CodeDen

Owner's order, in this sequence, and never out of it:

1. **Finish the merging work first.** Merge `leonvanzyl/codeden` into this fork, our open pull requests, and the useful changes recorded in [`docs/fork-intake.md`](fork-intake.md) and [`docs/upstream-review.md`](upstream-review.md). Nothing in the Rust port starts editing the TypeScript tree until that is done; the Rust work in stage 1 lives in a new top-level workspace that cannot collide with it.
2. **Rewrite CodeDen in Rust and make it good.** Keep the locked design in [`docs/DESIGN.md`](DESIGN.md) as the source of truth; the Rust port changes the implementation language and the verification posture, not the product behaviour, unless a stage explicitly says otherwise.
3. **Only then** take the open issues and pull requests reported on upstream and on the forks listed in `docs/fork-intake.md` and `docs/upstream-review.md`, and fix them in the Rust version.

This document is the plan. It is a document only: no TypeScript behaviour changes, no install, no server restart. Upstream and fork repositories are read for planning; nothing is commented on or opened against them.

The finished app is **all native Rust**: server, runner, CLI, data layer and UI. There is no Electron, no system web view and no TypeScript left in it. This supersedes, for the Rust version only, the locked decisions in `docs/DESIGN.md` §3 that name TypeScript, React/Vite and Electron; those remain the source of truth for the current TypeScript app until the port lands.

## 0. Where verification matters

Correctness rule: **formal verification where it matters, ordinary Rust everywhere else.** The pieces where a bug loses data, corrupts state or breaks the security boundary get a proof; the rest gets types, tests and review.

| Area | Method | Why |
|---|---|---|
| Agent lifecycle state machine (spawn, stream, kill, cleanup) | Kani (model checking) | State-space bugs (double-cleanup, leaked process, stuck `running`) are the expensive ones; the machine is small and finite |
| Resource accounting (tokens, spend, worktree leases, runner capacity) | Kani | Counters must never go negative, never exceed a cap, and must balance on cleanup |
| Protocol framing, parsing, session state transitions | Verus (contracts) | Every byte on the runner link and the UI socket must round-trip and reject malformed input; state transitions must satisfy pre/post conditions |
| I/O-bound code (file reads/writes, git, journal append/replay, SQLite projections, network framing) | proptest | Arbitrary bytes, paths, sizes and orderings; shrinking finds the minimal reproducer |
| Everything else (HTTP handlers, UI, orchestration glue, provider CLI shimming) | ordinary Rust, `clippy`, unit tests | Not worth proof cost; types and review carry it |

Proofs are **local only**. A single script, `scripts/verify.sh` (stage 1), runs Kani, Verus and proptest and exits non-zero on any failure. They are never wired into GitHub Actions; CI keeps running `cargo test`, `cargo clippy`, typecheck and build, which is what PR CI already does.

## 1. Verification toolchain (versions and Windows support)

Verified against each tool's own documentation, not assumed.

### Kani — model checking

* Version: **0.69.0** (release bundle, 22 Dec).
* Install: `cargo install --locked kani-verifier` then `cargo kani setup`; places `kani` and `cargo-kani` in `~/.cargo/bin` and the compiler under `~/.kani/` (or `KANI_HOME`).
* Platforms: **native `x86_64-unknown-linux-gnu`, `x86_64-apple-darwin`, `aarch64-apple-darwin` only.** Windows is not supported natively (open feature request since 2022, still open). **On Windows, run Kani under WSL2 (Ubuntu) or a dev container.** The local script detects the platform and, on native Windows, runs the Kani stage inside WSL2 (or skips with a clear non-zero "Kani unavailable" status so a broken proof is never silently green).
* Rust: 1.58+ via rustup.
* What a Kani proof establishes: for the harness's bounded inputs and unwinding bounds, no assertion, panic, overflow or (where annotated) memory-safety violation can occur on any execution path; counters and state machines are exhaustive over the modelled domain.
* What it does **not** establish: anything outside the harness bounds (input sizes, number of sessions, recursion depth); timing, scheduling or OS behaviour; correctness of code Kani does not compile (FFI, provider CLIs, the database engine); and it is not a proof about the real binary's performance. A passing harness is a statement about the Rust source under Kani's model, not a theorem about production.

### Verus — contracts

* Version: **0.2025.06.24.77d5bbe**-style weekly point release (latest from the releases page); rolling release tracks `main`.
* Platforms: **first-tier Windows x86_64 (Windows 2022), macOS 14 arm / 15 x86_64, Ubuntu 24.04 x86_64**, with prebuilt binaries. Windows is supported natively. Z3 4.16.0 is required (`VERUS_Z3_PATH` or `tools/get-z3.ps1`).
* Rust toolchain: the one Verus reports (1.86.0 at the time of writing); install via rustup on first run.
* What a Verus proof establishes: the annotated function satisfies its `requires`/`ensures` for all inputs of the stated types, and the state machine's transitions preserve the invariant, checked by Z3.
* What it does **not** establish: termination unless annotated; absence of panics unless `no_panic`/mode is used; properties of code outside the verified module; and it does not replace integration testing of the real processes.

### proptest — property testing

* Version: **1.12.0** (`proptest = "1.12.0"`).
* Platforms: all (pure Rust, Windows included).
* What it establishes: the stated property holds for a large set of generated and shrunk inputs. It is testing, not proof: a passing run is strong evidence, not a theorem, and it is the right tool for I/O-shaped code where exhaustive model checking is infeasible.

### Local verification script

`scripts/verify.sh` (bash; on Windows run under Git Bash or WSL) runs, in order:

1. `cargo fmt --check`
2. `cargo clippy --all-targets -- -D warnings`
3. `cargo test` (unit + proptest)
4. Verus: `verus --crate-type ...` over the annotated crates; fail on any verification error
5. Kani: `cargo kani` over the annotated crates; on native Windows, invoke through WSL2 (or fail loudly if unavailable)

It prints a per-stage pass/fail summary and exits non-zero on the first failure. No GitHub Actions workflow is added for it.

## 2. Proposed Rust workspace

New top-level directory, added in stage 1 so it cannot collide with the in-flight TypeScript merge:

```
rust/
  Cargo.toml            # workspace
  crates/
    codeden-contracts/  # serde types mirroring packages/contracts
    codeden-protocol/   # runner protocol framing/parsing (Verus)
    codeden-core/       # domain types, resource accounting (Kani)
    codeden-journal/    # event journal append/replay (proptest)
    codeden-store/       # SQLite + projections (proptest)
    codeden-runner/     # runner process, session host (Kani + Verus)
    codeden-server/     # Hono -> axum, orchestration, MCP
    codeden-providers/   # provider adapter trait + impls
    codeden-ui/         # native Rust UI (Slint/iced/egui), no web view
    codeden-cli/        # CLI entry
  scripts/
    verify.sh
```

External processes are not rewritten: agent CLIs (`claude`, `codex`, `opencode`, `agent`, `agy`, `kiro-cli`, `pi`) stay as the user's installed binaries; Chromium stays external over CDP; git stays external. Rust replaces Node, the server, the runner, the CLI, the data layer and the UI. The finished app is a single native Rust binary (or set of binaries) with a native UI; there is no Electron, no system web view and no TypeScript left in it.

## 3. Agent lifecycle: Kani targets

The state machine lives in `apps/runner/src/session-host.ts` (the `Hosted` struct and its transitions: start, send, steer, interrupt, compact, stop, suspend, resume, drain). The Kani harness models the *state* and the *transitions*, not the I/O.

Invariants to prove (per session, and across a small fixed set of sessions sharing a runner):

* **Spawn:** a session starts in `starting`, reaches `running` only after the agent process is recorded; `starting` cannot be skipped; a failed spawn leaves no half-registered agent.
* **Stream:** every streamed turn belongs to the currently running turn; a turn cannot be marked complete while items are still open; deltas for one item are ordered.
* **Kill:** `stop` moves to `stopped` exactly once; the agent process is ended; no further events are accepted after `stopped`; a second `stop` is a no-op, not a second end.
* **Cleanup:** on cleanup, the worktree lease is released, the checkpoint chain is not left pending, and resource counters return to the pre-spawn value (within the modelled set).
* **Resource accounting:** token and spend counters never go negative; a cap is never exceeded; a suspended session holds no turn slot; resumed counters reconcile with the journal; on kill, held leases are released exactly once (no double release, no leak).
* **Cross-session:** with N small (e.g. 2–3) sessions, killing one does not corrupt another's state or counters; the runner's global capacity counter balances.

What Kani does **not** prove here: real process termination (OS signals, timeouts, zombie reaping), journal disk I/O, provider protocol correctness, or behaviour under a crashed runner. Those are covered by proptest/integration tests and the existing runner-replacement logic in `docs/DESIGN.md` §4.2.

## 4. Protocol and session transitions: Verus targets

Targets: `packages/contracts/src/runner/*` (framing) and the runner protocol in `docs/DESIGN.md` §4.3 (commands, events, seq acks, handshake, liveness).

Contracts to verify:

* **Framing:** every message serialises and deserialises to itself (round-trip) for the defined types; a frame over the max size (16 MiB on exec link, 8 MiB MCP body) is rejected with the documented code; a truncated or malformed frame is rejected, never partially applied.
* **Parsing:** unknown fields are ignored where specified and rejected where specified; `seq` is monotonic and strictly increasing per session; acks never acknowledge a seq not sent.
* **Session state transitions:** the transition function is total over `(state, command)`; illegal transitions (e.g. `steer` with no running turn, `compact` while compacting) return the documented error instead of changing state; a transition either fully applies or leaves state unchanged (atomicity at the model level).
* **Handshake:** version mismatch routes to drain/restart; capability flags are honoured; a `welcome` missing optional fields still connects (backwards compat).
* **MCP over link:** request/response correlation by id; body chunks reassemble to the original bytes; backpressure keeps the server at most 1 MiB ahead; cancel ends the request.

What Verus does **not** prove: network timing, real socket behaviour, throughput, or that a provider CLI emits well-formed JSON. Those are integration concerns.

## 5. I/O-bound code: proptest targets

* **Journal** (`apps/runner/src/journal.ts`): append, ack, compact, replay; arbitrary record sizes and counts; batched deltas up to ~50 ms; sequence order preserved across batches; compaction never removes unacked records; replay reproduces the original event stream.
* **Store/projections** (`apps/server/src/db/*`, `apps/server/src/events/*`): event append + projection in one transaction; rebuild from log equals current projections; arbitrary event payloads round-trip through zod/serde.
* **Path and fs guards** (`isInside`, path guards, credential-file refusal): no path escapes the root through `..`, links, or case folding on Windows/macOS; writes to `.git`, agents' allow-lists and credential files are refused with the same codes on both sides of a remote runner.
* **Git wrappers** (`apps/runner/src/git/*`): argument handling, checkpoint index monotonicity, diff parsing on arbitrary output.
* **Protocol codec:** arbitrary byte streams decode to either a valid message or a typed error, never panic.
* **Classifier and permission matching** (the risk classifier, protected-path matching): arbitrary command strings never panic; matching is case-fold consistent on the platforms where the filesystem is case-insensitive.

## 6. Provider subagents: view of each agent

Capability flag `subagents` and how each provider exposes subagents. "Child threads" = runs as child sessions with their own mapper; "task cards" = reported as `subagent` items in the parent turn.

| Provider | Adapter | `subagents` capability | How subagents surface | Agent-config files discovered |
|---|---|---|---|---|
| Claude Code | `claude` | true | Child threads (native subagents) | `~/.claude/agents/*.md`, project `.claude/agents/*.md` |
| Codex | `codex` | true | Child threads | `~/.codex/agents/*.toml`, project `.codex/agents/*.toml` |
| OpenCode | `opencode` | true | Child threads | none (server-side) |
| Cursor | `cursor` (ACP) | false (opt-in via `subagents` client capability; Cursor runs them itself) | Task cards via `cursor/task` when not child sessions; child threads when it accepts the capability | none |
| Antigravity CLI | `antigravity` (ACP) | false | not exposed as child sessions | none |
| Kiro CLI | `kiro` (ACP) | false | not exposed as child sessions | none |
| Pi | `pi` (RPC) | false | not exposed as child sessions | none |
| Gemini CLI | `gemini-cli` (ACP) | inherited from ACP generic | per `agentCan(info, "subagents")` | none |
| DeepAI | `deepai` | false | none | none |
| Capy | `capy` | false | none | none |
| Freebuff | `freebuff` | false | none | none |
| Freecode | `freecode` | false | none | none |
| fx | `fx` | false | none | none |
| Grok Build | `grok` | false | none | none |
| Fake / Replay | `fake`, `replay` | true (Fake) | Child threads for deterministic tests/demos | none |

The Rust port keeps this matrix behind a `ProviderCapabilities` struct read by UI and orchestration; no branching on provider id.

## 7. Stages

Each stage is a pull request-sized unit. Stage 1 and later create code only in `rust/` (and docs) until stage 7, so they cannot collide with the merging work in `apps/` and `packages/`.

* **Stage 0 — Merge first (no Rust).** Complete the upstream merge, our open PRs, and the fork-intake items judged useful. Exit criterion: `main` is green on typecheck, lint, tests, build; `docs/fork-intake.md` and `docs/upstream-review.md` reflect what landed.
* **Stage 1 — Workspace + contracts + verify script.** Create `rust/` workspace, port `packages/contracts` to serde types with round-trip tests against the JSON fixtures, add `scripts/verify.sh`. Exit criterion: `cargo test` green, verify script runs all stages on a clean checkout.
* **Stage 2 — Protocol framing (Verus).** Implement and verify the runner protocol codec and state transitions. Exit criterion: Verus proofs green; proptest codec green.
* **Stage 3 — Data layer.** SQLite + Drizzle-equivalent schema, append-only event log, projections, rebuild-from-log. proptest for I/O. Exit criterion: migration parity with the TS schema; rebuild test green.
* **Stage 4 — Runner core.** Process host, session lifecycle state machine (Kani), journal (proptest), worktrees, checkpoints. Exit criterion: Kani harnesses green; integration smoke (Fake provider turn) green.
* **Stage 5 — Providers.** Trait + Fake and Replay first; then Claude, Codex, OpenCode; then the ACP generic client (Cursor, Antigravity, Kiro) and Pi; then the rest. Each behind capabilities. Exit criterion: Fake-provider end-to-end turn, approval, queue and checkpoint tests green.
* **Stage 6 — Server.** axum HTTP + WebSocket, orchestration, MCP, scheduler, GitHub sync, inbox, usage ledger, factory loop. The HTTP/WebSocket surface serves the native Rust client (and remote runners), not a browser. Exit criterion: native client talks to Rust server over the same contracts; existing server tests ported for core flows.
* **Stage 7 — CLI + packaging.** `codeden` binary bundling server + runner; the desktop app is the native Rust binary itself (no Electron, no installer wrapping a web app). Exit criterion: install and start works on Windows/macOS/Linux.
* **Stage 8 — Native UI.** Build the whole UI in Rust using a native GUI toolkit (no web view): Slint is the leading candidate (native rendering, Windows/macOS/Linux, no browser engine to ship), with iced/egui as alternatives to evaluate against the app's needs (chat, diff viewer, terminal, browser panel). Port every screen from `apps/web` to native widgets. Exit criterion: feature parity with the TypeScript UI for the core flows, running as a native binary.
* **Stage 9 — Verification hardening.** Expand Kani/Verus/proptest coverage to the full target lists in sections 3–5; document each proof's bounds.
* **Stage 10 — Upstream/fork issues and PRs.** Take the open issues and PRs from upstream and the forks, now that the Rust version exists, and fix them there. Exit criterion: a tracked list (in this doc or a follow-up) maps each issue to its Rust fix commit.

## 8. What each proof does not establish (summary)

* Kani proofs are bounded by harness inputs and unwinding limits; they are not proofs about unbounded production workloads.
* Verus proofs cover the annotated modules and their contracts; unannotated code, FFI and external processes are out of scope.
* proptest is probabilistic, not exhaustive.
* None of the three replaces end-to-end, real-process or real-browser testing; those remain for the core session flow, and `pnpm test`-style suites are ported to `cargo test` for the core flows only.
* Proofs run locally via `scripts/verify.sh`; they are never required to pass in GitHub Actions, and a broken proof fails the local script, not a CI job.

## 9. Subagent run for this plan

This plan was produced with six read-only architect subagents run in parallel covering: component inventory and crate map; verification toolchain and Windows support; agent lifecycle Kani targets; protocol Verus targets; provider subagent view; and the merge-stage plan from fork intake and upstream review. Their outputs were folded into sections 1–7 and 6 above. No TypeScript was changed.