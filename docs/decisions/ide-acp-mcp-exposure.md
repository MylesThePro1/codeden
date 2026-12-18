# IDE, ACP and MCP exposure: equivalence audit and slice plan

Scope: owner brief part 2 for competitive IDE/MCP exposure, folded into the baseline of
`docs/competitor-features.md`. The brief refers to **#176** for the programmatic surface:
this fork's issue *"Remote agent API: scoped tokens so external agents (Claude/Codex/ChatGPT via
your tunnel) can see and approve CodeDen work"*. Nothing here forks that surface; every
external-facing slice below depends on it.

Assumption, stated once: part 1 of the owner brief was not in this worktree, so the deltas are
folded into the survey's existing structure and this repo's current code. **VS Code stays the
first IDE slice.** Claims are marked *verified* (primary source read, date below) or
*unverified* (secondary source or not readable here).

## 1. Verdicts at a glance

| Area | CodeDen today (equivalence) | Gap | Status |
|---|---|---|---|
| **VS Code** | None. The internal MCP endpoint exists, but only accepts per-session MCP tokens minted for provider processes; the install token is refused there and MCP tokens are refused by the HTTP API (`apps/server/src/mcp/tokens.ts`) | No external token can reach CodeDen from an editor; no extension | **Priority slice**, depends on #176 |
| **ACP client (CodeDen drives agents)** | Full v1 client over stdio: prompt, cancel, permissions, modes, config options (model/effort), commands, plans, usage, subagent child sessions, suspend/resume, vendor extensions (`packages/providers/src/acp/`) | v2 surface: prompt lifecycle, background work, compaction, message/tool upserts, terminal display; v1 lifecycle `list`/`delete`/`title`/auth ops have no product use | **Lifecycle gaps closed in this change**; v2 is a staged migration |
| **ACP server (CodeDen as agent)** | None | Zed/JetBrains can't drive CodeDen over ACP | **Design only**, depends on #176 |
| **ACP Registry install** | None. Generic ACP providers exist (Cursor, Antigravity) and #241 asks for any ACP agent as a provider | No discovery/one-click install of registry agents | **Planned row**, ties into #241 |
| **Terminal threads (Zed)** | Runner-owned PTY terminals, one per session in its worktree, more on demand, survive server restarts (`docs/DESIGN.md` §terminal) | No thread identity in the sidebar, no bell→notification, no per-CLI title tracking | **Core equivalent**; UI gap, not a slice now |
| **MCP Code Mode (OpenCode 2.0)** | Lazy MCP startup + tool cache + output budgets (#92); OpenCode's native Code Mode is explicitly disabled for CodeDen's own MCP server (`codemode: false`) | No CodeDen-side script composition of MCP tools | **Planned, not trivially compatible** (see §5.4) |
| **MCP Marketplace (Cline)** | Per-provider MCP editors (native files), add/edit, connection test, "What's loaded" | No discovery or install from a registry | **Design only** (§5.5) |
| **SDK / OpenAPI** | Shared Hono RPC types with the web app; contracts zod schemas; no published SDK, no OpenAPI | Programmatic surface is #176; spec would be generated | **Planned row**, not cheap today (§5.6) |

## 2. Equivalence audit (what exists, from the code)

### 2.1 ACP client

`packages/providers/src/acp/` is a hand-typed subset of ACP v1 (`ACP_PROTOCOL_VERSION = 1`,
`protocol.ts:10`), deliberately not an SDK, so unknown update kinds and vendor fields pass
through.

Handled: `initialize` + `authenticate`; `session/new`, `session/load`, `session/prompt`,
`session/cancel`, `session/request_permission`; modes (`session/set_mode` or the `mode` config
option); model and effort config options; `available_commands_update`; `plan`; tool calls;
message and thought chunks; `usage_update`; subagent child sessions (opt-in `subagents`
capability); idle suspension; Cursor/Antigravity vendor extensions.

Closed in this change (`changes/acp-session-lifecycle.md`):

- **`session/resume` is preferred over `session/load`** when the agent advertises it, so a
  resumed session does not replay its whole history. Fallback order: resume, load, new.
- **`additionalDirectories`** goes to agents that advertise the capability (it already fed CodeDen's
  own permission policy, not the agent's workspace roots).
- **`session/close`** is sent on close when the agent advertises it, bounded to 2 s.

Not handled, with reasons:

| ACP surface | Why not | Action |
|---|---|---|
| `session/list`, `session/delete`, `session/set_title` | CodeDen's own event log is the source of truth; the agent-side session is incidental and per CodeDen session | Document; no slice |
| `auth/logout`, `auth/status` | CodeDen reuses the user's login and never holds ACP credentials | Document; no slice |
| v2 `state_update`, background list, `replay_complete` | The v2 prompt lifecycle is a redesign, not a patch (§5.1) | Staged |
| v2 message/tool/plan/terminal upserts, diff states | Same migration; our mapper is built on v1 chunk shapes | Staged |
| v2 `compaction_update` | v1 gates it behind a `session.compaction` client capability we don't advertise; v2 needs none | Small follow-up |
| Client `fs/*` and `terminal/*` methods | Deliberate: agents get CodeDen's MCP tools instead; v2 removes these methods | No gap |
| Draft `session/fork`, remote transports, MCP-over-ACP | Draft-only / not needed locally | Watch |

### 2.2 ACP server

None. CodeDen exposes two local surfaces: the HTTP API (`apps/server/src/routes/`, Hono, install
token) and the internal MCP endpoint (`/mcp`, `apps/server/src/mcp/`), whose tokens are minted
per session for provider processes. An ACP bridge that an IDE launches would be a third local
client, so it must authenticate like one - #176's scoped tokens - not with the install token and
not with a session MCP token.

### 2.3 Terminals

`apps/runner/src/pty/terminal-host.ts`: node-pty sessions owned by the runner, bounded
scrollback, xterm.js in the UI. Each session gets a terminal in its worktree; users can open
more. They survive server restarts because the runner owns them.

### 2.4 MCP

- CodeDen's own tools: `/mcp` Streamable HTTP, stateless, bearer per session.
- Lazy MCP (#92): when CodeDen owns a stdio server's lifecycle, the runner hosts it behind
  `/mcp/lazy/<session>/<server>`; `tools/list` comes from a cache without a process; the process
  starts on the first tool call and stops after five idle minutes; tool output is budgeted
  (32,000 chars per text block) with the full output stored as an artifact.
- Configuration: per-provider native files edited through the agent-config service
  (`apps/server/src/services/agent-config/mcp.ts`), with test and loaded-state views.
- No CodeDen-side code-mode layer, no registry browsing.

## 3. Competitor findings (primary sources)

| Product | Feature | CodeDen today | Gap / verdict |
|---|---|---|---|
| Zed | External Agents over ACP, installed from the ACP Registry; also **Terminal Threads** for any CLI/TUI agent, grouped in the Threads Sidebar and scoped to project/worktree (`zed.dev/docs/ai/external-agents`, `/terminal-threads`, accessed 2026-12-16, *verified*) | ACP client (v1) already; terminals are worktree-scoped | We drive ACP agents; we are not yet an ACP agent. Terminal-thread UI is a small gap |
| Zed | ACP v2 client behind the `acp-beta` flag (ACP v2 proposal RFD, implementations checked 2026-11-20, *verified*) | v1 client | v2 migration is a real gap; Zed already has a v2 client to test against |
| JetBrains | AI Assistant 2026.3 supports ACP: registry install, custom agents in `~/.jetbrains/acp.json`, MCP server forwarding (`jetbrains.com/help/ai-assistant/acp.html`, accessed 2026-12-16, *verified*) | Not an ACP agent | Same server-side gap as Zed; two major clients now speak ACP |
| VS Code | Native MCP support for Copilot, with a Customization Marketplace (Preview) for discovery; ACP only through extensions (`code.visualstudio.com/docs/copilot/customization/mcp-servers`, 2026-12-15; `agentclientprotocol.com/get-started/clients`, *verified*) | No external token reaches `/mcp` | **First slice**: VS Code's MCP path needs no ACP server, only #176 tokens |
| OpenCode 2.0 | MCP servers default to Code Mode: `@opencode/codemode` is a minimal JS-like interpreter (psychoscript) that turns MCP servers/OpenAPI into scriptable functions; `codemode: false` exposes tools directly (`npmjs.com/package/@opencode/codemode` v2.5.1 README; `opencode.ai/docs/mcp-servers`, accessed 2026-12-16, *verified*) | Code mode disabled for CodeDen's own server, by design | Planned, not trivially compatible (§5.4) |
| Cline | MCP Marketplace: browse a curated registry and one-click install, Cline clones/sets up/updates the MCP settings itself (`github.com/cline/mcp-marketplace` README; Cline docs, *verified*) | MCP editors + test only | Design a safer install (§5.5) |
| ACP Registry | Curated agents that support authentication; clients fetch `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json` and install (`agentclientprotocol.com/get-started/registry`, accessed 2026-12-16, *verified*) | No install path | Planned row with #241 |
| MCP Registry | Official community registry for MCP servers, API freeze v0.1 (2025-10-24), preview since 2025-09-08 (`github.com/modelcontextprotocol/registry`, *verified*) | No reading of it | We can read it; we should not host one |

## 4. Slice plan (ranked; VS Code first)

| # | Slice | Status | Why | Effort | Risk → safeguard | Depends |
|---|---|---|---|---|---|---|
| 1 | **VS Code: thin extension / MCP exposure** | First slice built: `apps/vscode` (issue #283) | VS Code is the biggest IDE surface and already speaks MCP; the extension uses the existing REST API | S–M | External token leaks → #176's scoped, hashed, revocable tokens; the extension keeps its token in VS Code SecretStorage and never reads one from disk | #176 for MCP exposure |
| 2 | **ACP client lifecycle** | **Done in this change** | Resume without replay, workspace roots, clean close | S | Older agents fall back to `session/load`/`session/new` exactly as before | - |
| 3 | **CodeDen as ACP agent** (Zed, JetBrains) | Design only | Turns every ACP client into a CodeDen client; JetBrains and Zed both ship it | M | Forking #176's auth surface → use #176 tokens only; ACP stays a transport adapter | #176 |
| 4 | **ACP v2 client migration** | Staged | Zed has a v2 client; v2 is Preview and consolidates the protocol | M–L | Rewriting the turn lifecycle in one go → stage it (lifecycle → updates → prompt lifecycle) with v1 fallback | - |
| 5 | **ACP Registry install** | Planned row | One-click agents for CodeDen's own ACP client, the inverse of #3 | S–M | Running registry code → install is a user-approved command, never silent | #241 |
| 6 | **MCP Marketplace** | Design only | Discovery over today's editors | M | Supply chain → registry is read-only metadata; install is user-approved; no hosted registry | - |
| 7 | **MCP Code Mode** | Planned, evaluated | Context bloat is real with many MCP tools | M–L | Hiding tool identities from approvals → per-call hook into the approval broker before any prototype | #92 |
| 8 | **OpenAPI / SDK** | Planned row | Programmatic users need a surface | S for the #176 surface; M for all JSON routes | Publishing an incomplete spec → generate from contracts and mark experimental | #176 |
| 9 | **Terminal threads UI** | No core gap | Worktree scoping and persistence already match | S | Scope creep → only title + bell notification if ever wanted | - |

## 5. Deep dives

### 5.1 ACP v2: what changed and what it means for our client

ACP v2 is **Preview**, not final: the v2 docs still say it is not frozen, and implementers are
told to support v1 and v2 side by side, negotiating per connection
(`agentclientprotocol.com/protocol/v2/migration`, accessed 2026-12-16). Our client sends
`protocolVersion: 1`; a v2 agent may answer 1 if it still supports v1, and we reject anything
that isn't exactly 1 (`process.ts:73-81`). Migrating means adding a v2 handler beside the v1 one,
not replacing it.

The deltas that matter for this scope:

1. **Session lifecycle.** v2 keeps `session/new`, makes `session/list`, `session/resume` and
   `session/close` baseline, keeps `session/delete` optional, and removes `session/load`
   (`session/resume` with `replayFrom: {type: "start"}` replaces it). `session/fork` is draft
   only. Resume without `replayFrom` must not replay; replay ends with `replay_complete`.
2. **Prompt lifecycle.** The `session/prompt` response acknowledges insertion with `messageId`
   and no longer ends the turn. Foreground progress and the stop reason move to `state_update`
   (`running`, `idle`, `requires_action`, `unknown`). Our turn ends on the prompt response
   today, so this is the deepest change in our session adapter.
3. **Background work.** `state_update.background` lists terminals, tool calls and child
   sessions that outlive the foreground turn; tool calls gain `paused`, and `tool_call_update`
   /`terminal_update` can advertise `cancel`, enabling `tool_call/cancel` and `terminal/cancel`.
   `session/cancel` leaves background work running; `session/close` stops it.
4. **Subagent state.** `subagent_update` is baseline in v2 (no client capability), and
   `session_message`/`session_message_chunk` report messages between sessions. Our v1 subagent
   handling already maps `subagent_spawned`/`subagent_state_update`; renames and message
   updates are the delta.
5. **Compaction state.** `compaction_update` and `compaction_summary_chunk` remain, with no
   client capability in v2 (v1 gated them behind `session.compaction`). We handle neither
   today; a compaction divider is the small follow-up.
6. **Everything else.** Tool calls become one upsert, messages gain whole-message upserts and
   required IDs, diffs become file states plus an optional git patch, plans become
   `plan_update`, modes become config options, client filesystem/terminal methods are removed,
   and capabilities become one object with object support markers.

Recommended staging, each with the v1 path still working:

- **Stage 0 (this change):** v1 lifecycle ops.
- **Stage 1:** negotiate v2 when the agent offers it, for a read-only subset: session setup,
  `state_update` → turn end, `replay_complete`, compaction, message/tool upserts.
- **Stage 2:** background list and per-item cancel, surfaced as existing background cards.
- **Stage 3:** full prompt lifecycle (insertion ack, held prompts, `requires_action`), then flip
  the default. Testing can use Zed's `acp-beta` client only for the server side; as a client we
  test against the fake agent, extended with v2 shapes.

### 5.2 CodeDen as an ACP agent (design; aligned with #176, not forking it)

Goal: Zed or JetBrains starts a CodeDen ACP process and drives CodeDen sessions from its own
agent panel, while CodeDen keeps its event log, worktrees, approvals, factory and UI.

Shape:

- **Entry point.** A stdio ACP server (`codeden acp`) launched by the IDE, speaking ACP v1
  first (both editors are primarily v1 clients today; Zed's v2 client is behind a flag). The
  process is a bridge, not a second server: it talks to the local CodeDen HTTP API.
- **Auth.** The bridge must not use the install token, and cannot use a per-session MCP token
  (those are minted for provider processes and refused by the HTTP API). It gets a **#176
  scoped token** (`read` to watch, `control` to prompt/approve), stored by the user in the
  bridge's own config or created through the IDE's setup flow. If #176's surface can't express
  what ACP needs (per-session scoping, MCP access), that is a change to #176's design, not a
  parallel token type here.
- **Mapping.**

  | ACP (agent side) | CodeDen |
  |---|---|
  | `session/new` (cwd) | Create a session in that project/worktree, or refuse if cwd is outside a known project |
  | `session/list` | The project's sessions (read scope) |
  | `session/resume` | Reattach to a session; no replay unless `replayFrom` is asked |
  | `session/close` | Stop the session's turn, keep it resumable |
  | `session/delete` | Archive by default; permanent delete only if #176 grants it |
  | `session/prompt` | Send a message (control) |
  | `session/cancel` | Interrupt (control) |
  | `session/request_permission` | Existing approval requests, answered by the user in either UI |
  | `elicitation/create` | User questions (`ask_user`) |
  | `session/update` | CodeDen agent events (message/thought chunks, tool calls, plan, usage, subagent child sessions) |

- **What not to do.** No ACP-specific approval rail (use the existing one), no new session
  store (the event log is the source of truth), no ACP-driven factory authority beyond the
  token's scope.
- **Slice when #176 lands:** attach + prompt + stream + approvals on one project, read/control
  scopes only. Creating and deleting sessions come later. This is an adapter over existing
  services, so effort is M, not L. No code in this change: a bridge now would have to invent
  its own token surface, which is exactly what #176 owns.

### 5.3 Terminal threads (Zed) equivalence

Zed's Terminal Threads are terminals managed as sidebar threads: grouped by project, scoped to
the current worktree, with title updates from the CLI and bell-driven notifications
(`zed.dev/docs/ai/terminal-threads`, accessed 2026-12-16).

| Dimension | Zed | CodeDen |
|---|---|---|
| Scope | Project/worktree | Session's worktree (each session gets one, more on demand) |
| Ownership | Zed owns the terminal surface; the CLI owns auth/config/tools | Runner owns the PTY (survives server restarts); the user's shell owns auth/config |
| Sidebar identity | One thread per terminal, grouped by project | Terminal drawer per session; no thread entry |
| Titles from CLI | Yes (terminal title escape sequences) | xterm.js may surface a title, but it isn't used for navigation |
| Bell notifications | Yes, when not focused | No bell→notification mapping |
| Config isolation | CLI's own config/MCP; Zed's agent settings don't apply | Same: terminals inherit the user's environment without CodeDen's variables |

Verdict: the **core is equivalent** - a CLI agent runs in a terminal scoped to the worktree,
with its own config and credentials, and nothing CodeDen-specific leaks in. The gap is thread
presentation and notification. That is UI convenience, not core, so no slice now; if wanted it
is S (title from xterm's title event, bell → existing notification rail).

### 5.4 MCP Code Mode: evaluation row

Verified facts (OpenCode's own docs/package): Code Mode is the default for MCP servers in
OpenCode 2.0; `@opencode/codemode` is a minimal interpreter for a JavaScript-like language
(psychoscript), not arbitrary JS; tools become namespaced functions (`tools.context7.resolve(...)`)
with a `search(...)` builtin; the host sets limits (`timeoutMs`, `maxToolCalls`, `maxOutputBytes`,
no defaults); it can also turn OpenAPI 3.x operations into tools; `codemode: false` exposes a
server's tools directly.

Where it would fit CodeDen's rails: a CodeDen-side code mode is an MCP server we inject into a
session, exposing `search` and `execute` tools. `execute` would call the same per-session MCP
endpoints the lazy host already serves (#92), so:

- tool discovery reuses the lazy cache (`tools/list` without starting processes);
- tool calls reuse the lazy host's start-on-first-call and idle stop;
- output limits reuse the MCP output budgets (32k chars per block) and the artifact store.

What makes it **not trivially compatible**:

1. **Approvals.** A script hides which tool ran with which arguments. CodeDen's guarantee is
   that each MCP action is judged by its own identity and arguments, and OpenCode's Code Mode
   is exactly why `codemode: false` is set for CodeDen's server. A prototype needs a
   per-call hook into the approval broker before any tool executes, not just a final script
   approval.
2. **An interpreter.** We would need a sandboxed interpreter we trust on Windows (the same
   reason the existing survey deferred it). We should not depend on a competitor's package for
   a core execution path.
3. **Data flow.** Tool results cross into a script; secrets, file contents and untrusted MCP
   output would sit in program memory and logs. Output truncation and redaction must be part of
   the design, not an afterthought.

Verdict: **planned, not prototyped**. Revisit when (1) has a clean design - for example every
host call suspends the script and asks CodeDen like a normal tool call. The narrow experiment
that is cheap today: on the OpenCode provider only, turn Code Mode on for the user's own MCP
servers and observe (their permissions are OpenCode's); CodeDen's own server stays direct.

### 5.5 MCP Marketplace: design

Source of the design: Cline's marketplace (curated registry, one-click install where Cline
itself clones and writes the settings) and the official MCP Registry (a public API, not a
marketplace UI). CodeDen's version keeps the supply chain visible.

- **Registry config in settings.** `Settings.mcp.registry = { url: string | null, enabled:
  boolean }` in `<home>/settings.json`, default off; the official registry URL is offered as a
  preset, not forced. Any MCP-registry-API-compatible endpoint works. CodeDen never hosts one.
- **Read path.** The server fetches `{url}/v0/servers` with a timeout and caches the list
  (e.g. one hour), showing name, description, version, transport and package/remote data. The
  registry is untrusted input: no HTML, no auto-linking, bounded fields.
- **Install path.** Never autonomous:
  1. *Remote server:* user picks the provider/scope, sees the diff of the native config file
     (the existing `McpServerDiffRequest`), approves, then the existing upsert writes it.
     Credentials go through the existing secret/headers flow.
  2. *Local stdio server:* the UI shows the exact command. **Install = a user-approved session
     command** (or a prefilled terminal), run in a session the user chooses; CodeDen does not
     execute registry code itself. Afterwards the normal discovery/test flow adds the server.
- **Trust signals.** Publisher namespace (the registry verifies namespaces), version, and a
  clear "third-party code" warning. Ratings/download counts are not a safety signal.
- **Equivalence.** The editors, test connection and loaded view already cover management; the
  marketplace is discovery only. The server-preset catalogue (one shape: local stdio + remote
  HTTP, shared by web and Minecraft sessions) and the per-agent tool rules are in
  `docs/competitive-gaps.md` §MCP.

### 5.6 SDK / OpenAPI

Today the web app uses the Hono RPC types from the server route chain; request/response shapes
live in `@codeden/contracts`; external auth is the install token. #176 is the programmatic
surface (scoped external tokens), and an SDK without it would be premature.

OpenAPI generation is **not cheap today**: routes are chained inline Hono handlers, path params
and streaming endpoints included, and only request schemas are registered (`zValidator` via
`jsonBody`/`queryOf`). There is no central route table to walk, and many endpoints stream SSE or
WebSockets, which OpenAPI 3.1 describes poorly. Two rows:

- **Cheap row (S):** hand-write an OpenAPI 3.1 document for the #176 surface only (token
  creation, status, sessions, inbox, approvals, messages), generated from contracts with
  `z.toJSONSchema` in a script, published under `docs/`.
- **Full row (M):** introduce a declarative route registry (or `@hono/zod-openapi`) so every
  JSON endpoint declares params/body/response, then generate the spec and a typed client in CI.
  Not before #176 settles the external surface.

OpenCode is the reference for the full version: its server publishes an OpenAPI 3.1 document
(217 operations, 632 schemas) and generated clients from it (`opencode.ai/docs/build/api`,
accessed 2026-12-16).

### 5.7 VS Code slice (priority)

Facts: VS Code supports MCP servers natively for its agents (user/workspace configuration,
`Chat: Open Customizations` → MCP Servers), has a Customization Marketplace in preview, and has
**no native ACP client** - ACP reaches VS Code only through extensions (ACP Client, ACP
Patchbay, ACP Pro, Exo, Multicoder, Poolside Assistant). CodeDen's MCP endpoint exists, but the
token model blocks external callers.

Recommended first slice, in order:

1. **REST extension (built in this change).** `apps/vscode` is a thin VS Code extension over the
   existing HTTP API: connect/status, projects and sessions from `/api/snapshot`, open a session
   in the web UI, send a message, and approve/deny from the inbox. The token lives in VS Code
   SecretStorage; settings hold only the server URL. It works as far as the API does today and
   gets scoped tokens from #176 when they land.
2. **MCP exposure (needs #176).** VS Code's agent reads MCP servers natively; once #176 can mint
   an external token the extension can write CodeDen's MCP endpoint into VS Code's MCP
   configuration. No new protocol server and no second token type.
3. **ACP client extension.** Once CodeDen-as-ACP-agent exists, a VS Code extension that is a
   thin ACP client gives the full CodeDen experience inside VS Code. VS Code's ACP extensions
   already exist, so our own extension can wait.
4. **Webview embed (fallback).** Open the CodeDen web UI in a webview pointed at localhost with
   a scoped token. Low integration value; useful only for remote/phone-like use.

JetBrains reuses the same transport: a plugin against the same REST API, or, since JetBrains AI
Assistant is already an ACP client, CodeDen-as-ACP-agent with no bespoke plugin. The plan is
recorded in `docs/competitive-gaps.md` §6.

The extension is in `apps/vscode`; packaging (VSIX) and the MCP part wait for #176.

## 6. Verification log

| Claim | Source | Status |
|---|---|---|
| ACP v2 is Preview, supports v1 alongside | agentclientprotocol.com v2 migration/overview, 2026-12-16 | Verified |
| v2 lifecycle: new/list/resume/close baseline, delete optional, fork draft | v2 overview + migration | Verified |
| v2 background list, paused status, cancel capabilities | v2 migration / background-work RFD | Verified |
| v2 subagents baseline without client capability | v2 migration / subagents page | Verified |
| Compaction updates need no client capability in v2 | v2 migration | Verified |
| Zed has a v2 client behind `acp-beta` | v2 proposal RFD, checked 2026-11-20 | Verified (may have moved since) |
| Zed Terminal Threads scope/ownership | zed.dev/docs/ai/terminal-threads, 2026-12-16 | Verified |
| JetBrains ACP client, registry, MCP forwarding | jetbrains.com/help/ai-assistant/acp.html (2026.3), 2026-12-16 | Verified |
| VS Code MCP support; ACP only via extensions | code.visualstudio.com docs 2026-12-15; ACP clients page | Verified |
| OpenCode Code Mode is the MCP default; package shape | npm @opencode/codemode 2.5.1 README; opencode.ai/docs/mcp-servers | Verified |
| Cline marketplace installs by cloning/configuring itself | cline/mcp-marketplace README; Cline docs | Verified |
| ACP Registry is curated and client-installable | agentclientprotocol.com/get-started/registry | Verified |
| Official MCP Registry API is public (v0.1 frozen) | github.com/modelcontextprotocol/registry README | Verified |
| #176's exact API surface (endpoints, scopes, MCP access) | Fork issue text only | **Unverified** - the issue describes scopes `read`/`control` and the tunnel model, not concrete routes |
| Cursor/Antigravity ACP agents advertise resume/close | Their CLIs, not probed here | **Unverified** - capability-gated, so no behavior change if absent |
| OpenCode 2.0 release date | Docs say V2; the package is 2.5.1 | **Unverified** date; the feature is verified |
| JetBrains ACP v2 client status | Not stated in the help page | **Unverified** |

## 7. Sources

- Agent Client Protocol: v1 and v2 overview, session setup, migration, subagents, ACP v2
  proposal RFD, registry (`agentclientprotocol.com`, accessed 2026-12-16).
- Zed: `zed.dev/docs/ai/external-agents`, `zed.dev/docs/ai/terminal-threads` (accessed 2026-12-16).
- JetBrains: `jetbrains.com/help/ai-assistant/acp.html`, AI Assistant 2026.3 (accessed 2026-12-16).
- VS Code: `code.visualstudio.com/docs/copilot/customization/mcp-servers` (2026-12-15).
- OpenCode: `opencode.ai/docs/mcp-servers`, `opencode.ai/docs/build/api`,
  `npmjs.com/package/@opencode/codemode` v2.5.1 (accessed 2026-12-16).
- Cline: `github.com/cline/mcp-marketplace`, Cline MCP docs.
- MCP Registry: `github.com/modelcontextprotocol/registry`.
- This repo: `packages/providers/src/acp/`, `apps/runner/src/mcp/lazy-host.ts`,
  `apps/server/src/mcp/`, `apps/server/src/services/agent-config/mcp.ts`, `docs/DESIGN.md` §4.4,
  §7.2, §8.3, §11, `docs/competitor-features.md` and `docs/competitive-gaps.md`.
