# Competitive gaps by scope

The owner's competitive briefs, one section per owner scope. This file starts with the
IDE/MCP exposure scope; other scopes append their own sections. The ACP/IDE audit and slice
plan behind this section is `docs/decisions/ide-acp-mcp-exposure.md`.

Coordination as of 2026-12-16: the reach session (worktree `1a2e5349`) holds the shared
`competitive-gaps.md` with its reach audit but no MCP section yet, and no `AgentProfile` entity
is landed, so the per-agent tool rules below wait on its row. The web session (`665c515e`) has
no MCP preset work in its tree yet, so the one-shape registration contract below is the
proposal to align on rather than a coordination result.

## MCP (IDE/MCP exposure scope)

Sources are primary (vendor docs or the server's own repository), read on 2026-12-16 when
marked *verified*. Everything else is **unverified**: the row names the server and where its
docs live, but no endpoint or package is asserted. A preset ships only from a verified row.

### Equivalence audit (file:line)

The brief's claims were checked in this fork before cataloguing anything. Three are real and
one is stale in the useful direction: the MCP surfaces exist, the preset *catalogue* does not.

| Brief's claim | What this fork has (evidence) | Status |
|---|---|---|
| #92 lazy MCP exists | `LazyMcpHost` (`apps/runner/src/mcp/lazy-host.ts:80-84`: starts on first tool call, stops after an idle spell, proxies only `tools/list` and `tools/call`), the route (`apps/runner/src/runner.ts:408`), the capability flags (`packages/contracts/src/provider.ts:110` `mcpLazyStart`, `:118` `mcpOutputBudget`), the 32,000-char per-block budget (`packages/contracts/src/tool-output.ts:20`) and `docs/DESIGN.md:883` | Verified |
| ACP client exists | Generic v1 client (`packages/providers/src/acp/index.ts:1-4`), protocol version 1 (`.../protocol.ts:10`), session adapter (`.../session.ts:52`), Cursor and Antigravity adapters built on it | Verified; v2 surface is partial (`docs/decisions/ide-acp-mcp-exposure.md` §5.1) |
| PM/orchestrator MCP tools exist | `apps/server/src/mcp/tools/pm/index.ts:23`, `.../orchestrator/index.ts:6`, factory tools (`.../factory/index.ts`), filtered by the caller's role (`apps/server/src/mcp/registry.ts:54-56`) | Verified |
| Per-provider MCP injection | `SessionOptions.mcpServers` (`packages/contracts/src/provider.ts:465`), ACP conversion (`packages/providers/src/acp/config.ts`), OpenCode inline config (`.../opencode/config.ts:12-21`), Claude/Codex native config paths | Verified |
| Remote HTTP presets | `McpServerSpec` accepts stdio, http and sse (`packages/contracts/src/agent-config.ts:190-209`); ACP passes HTTP servers when the agent advertises it; the lazy host is stdio-only | Shape verified; no preset catalogue |
| Streamable HTTP + OAuth | The internal endpoint is Streamable HTTP (`apps/server/src/mcp/endpoint.ts:38-45`); no CodeDen-owned MCP OAuth flow exists (the only `oauth` is `oauth: false` for OpenCode's header auth, `packages/providers/src/opencode/config.ts:32-40`) | Streamable HTTP verified; OAuth is a provider-owned gap |

### 0. One registration shape

Every MCP preset, for CodeDen web sessions and Minecraft project sessions alike, is the same
metadata plus exactly one registration:

```ts
// packages/contracts, provider-neutral: the web app and every session type read the same list.
type McpPresetRegistration =
  | { transport: "stdio"; command: string; args: string[]; env: string[] } // env NAMES only
  | { transport: "http"; url: string; headers: string[] };                // header NAMES only

interface McpPreset {
  id: string;                 // stable: "github", "supabase", "playwright"
  category: McpPresetCategory;
  name: string;
  description: string;
  docsUrl: string;
  registration: McpPresetRegistration;
  auth: "none" | "oauth" | "api-key" | "vendor-login";
  classification: "preset-implemented" | "documented-manual" | "external-service";
  verifiedAt: string | null;   // null until the registration is read from a primary source
}
```

- **Two transports only:** local stdio and remote HTTP. SSE is deprecated by MCP and is never
  a preset (`McpServerSpec` still accepts it for user-written configs).
- **No secrets in a preset:** env and header *names* only. Values are entered by the user and
  stay where the provider keeps them (its native config, or CodeDen's existing secret rail).
- **Same list everywhere:** the catalogue lives in `@codeden/contracts`/the server, not in the
  web app, so a CodeDen session and a Minecraft project session see identical presets.
- Classification:
  - **preset-implemented** - CodeDen ships it in the catalogue (one click in the MCP editor).
    Today only CodeDen's own MCP server is built in; first-batch candidates are noted below.
  - **documented-manual** - no preset; the exact registration is documented and the user adds
    it through the existing editor.
  - **external-service** - a vendor-hosted service (remote HTTP, OAuth/API key). CodeDen
    documents the URL and never hosts or bundles it.

### 1. Preset catalogue by category

Legend: *Class* per §0. *Registration* is asserted only when verified; otherwise
`unverified` with the docs home. `stdio:…` means the command runs on the user's machine.

| Category | Preset | Class | Registration | Auth |
|---|---|---|---|---|
| Source control | GitHub | external-service | `http https://api.githubcopilot.com/mcp/` (*verified*, github/github-mcp-server README) | OAuth, or PAT via `Authorization` header |
| Source control | GitLab | documented-manual | unverified - gitlab.com MCP docs | PAT / OAuth |
| Source control | Bitbucket | documented-manual | unverified - Atlassian MCP docs | API token |
| Source control | Gitea | documented-manual | unverified - community server | API token |
| Databases | Postgres | documented-manual | `stdio` - unverified package; connection string via env name only | connection string |
| Databases | Supabase | external-service | `http https://mcp.supabase.com/mcp` (*verified*, supabase.com/docs/guides/getting-started/mcp) | OAuth or PAT; `project_ref`, `read_only`, `features` params |
| Databases | Neon | external-service | `http https://mcp.neon.tech/mcp` (*verified*, neon.com/docs/ai/neon-mcp-server) | OAuth or API key; `readonly`, `projectId`, `category` params |
| Databases | DBHub | documented-manual | `stdio` - unverified package; universal DB gateway | DSN via env name |
| Databases | MySQL | documented-manual | `stdio` - unverified package | connection string |
| Databases | Mongo | documented-manual | `stdio` - unverified official package | connection string |
| Databases | Redis | documented-manual | `stdio` - unverified official package | URL via env name |
| Cloud | AWS | documented-manual | `stdio` - unverified awslabs servers | AWS profile / env names |
| Cloud | GCP | documented-manual | `stdio` - unverified | gcloud login |
| Cloud | Azure | documented-manual | `stdio @azure/mcp` - unverified | `az login` |
| Cloud | Vercel | external-service | unverified - vercel.com MCP docs | OAuth |
| Cloud | Terraform | documented-manual | `stdio`/docker - unverified HashiCorp server | Terraform token |
| Cloud | Kubernetes | documented-manual | `stdio` - unverified server | kubeconfig |
| Cloud | Docker | documented-manual | `stdio` via Docker MCP Toolkit - unverified | Docker socket (high risk) |
| Observability | Sentry | external-service | `http https://mcp.sentry.dev/mcp` (*verified*, docs.sentry.io/product/sentry-mcp); optional `/{org}/{project}` | OAuth; local `sentry mcp` uses the CLI login (*verified*) |
| Observability | Grafana | documented-manual | `stdio` - unverified official server | service-account token |
| Observability | Datadog | external-service | unverified - datadoghq.com MCP docs | API + app key |
| Observability | New Relic | external-service | unverified | user API key |
| Observability | PagerDuty | external-service | unverified | API token |
| Project mgmt | Linear | external-service | unverified - linear.app/docs MCP page | OAuth |
| Project mgmt | Jira | external-service | unverified - Atlassian remote MCP | OAuth |
| Project mgmt | Asana | external-service | unverified | OAuth / PAT |
| Project mgmt | Notion | external-service | unverified - developers.notion.com MCP docs | OAuth |
| Design | Figma | external-service | unverified; **owned by the web session**, not this scope | vendor login |
| Design | Playwright | documented-manual | `stdio npx @playwright/mcp@latest` (*verified*, github.com/microsoft/playwright-mcp) | none; browser profile |
| Design | Chrome DevTools | documented-manual | `stdio npx -y chrome-devtools-mcp@latest` (*verified*, github.com/ChromeDevTools/chrome-devtools-mcp) | none; Chrome install |
| Design | Puppeteer | documented-manual | `stdio` - unverified server | none |
| Search / knowledge | Context7 | external-service | unverified - `https://mcp.context7.com/mcp` appears in OpenCode's docs example only | none / API key |
| Search / knowledge | Firecrawl | external-service | unverified | API key |
| Search / knowledge | Web search | external-service | provider-dependent (Brave, Tavily, Exa, …); no single registration | API key |
| Search / knowledge | Wikipedia | documented-manual | `stdio` - unverified community server | none |
| Search / knowledge | Sequential thinking | documented-manual | `stdio npx -y @modelcontextprotocol/server-sequential-thinking` - unverified here (official reference server) | none |
| AI | Naive MCP | external-service | unverified - the brief names it; no matching server found | unknown |
| AI | OpenAI MCP | external-service | unverified - no single official OpenAI MCP server confirmed | unknown |
| AI | Anthropic MCP | external-service | unverified - Anthropic publishes SDK/connector docs, not one server | unknown |

Recommended first preset batch once the catalogue exists: the no-secret local servers
(Playwright, Chrome DevTools, sequential thinking) and the hosted OAuth servers (Supabase,
Neon, Sentry, GitHub). Each needs its registration re-read from the vendor page at ship time
(`verifiedAt` set), never copied from this table's unverified rows.

### 2. MCP client ergonomics: per-agent tool rules

Goal: an agent profile decides which MCP tools an agent may see and call, so a "reviewer"
profile can have read-only GitHub tools while a "builder" gets more, without editing each
provider's config.

```ts
// The MCP part of an agent profile. The profile entity itself is the reach session's
// agent-profiles row; this only fixes the MCP field shape.
mcpTools: z
  .array(
    z.object({
      server: z.string(),                       // MCP server name, or "*"
      tools: z.array(z.string()).default(["*"]), // tool-name globs
      effect: z.enum(["allow", "deny"]),
    }),
  )
  .default([]);
```

- **Semantics:** no rules means today's behaviour (every tool of the session's servers). The
  last matching rule wins, the same convention as OpenCode's permission rules and CodeDen's
  own allow lists. A `deny` beats an earlier `allow`.
- **Enforced twice:** at list time (the tool is not listed to the agent) and at call time (the
  MCP endpoint refuses it with a clear error), so a cached tool name cannot bypass a rule.
- **Server-level mount:** an allow rule for a server with `tools: []` mounts the server with no
  tools; no rule for a server leaves it unmounted only if the profile says so (a later
  `allow` with an empty list is the explicit "none").
- **No trust in the model:** the resolved profile id travels in the MCP token claims, so the
  endpoint enforces the rules without reading the transcript.
- **Coordination:** the reach session owns the `AgentProfile` entity, its UI and its
  resolution per session. This section only defines the MCP field and the two enforcement
  points; nothing is implemented until that row lands.

### 3. Protocol rows

#### OpenAPI 3.1 spec + SDK for CodeDen (design; aligned with #176)

- **Today:** the web app consumes Hono RPC types from the server route chain; shapes live in
  `@codeden/contracts`; external auth is the install token. No spec, no SDK.
- **Design:** #176 defines the external programmatic surface (scoped tokens). Generate an
  OpenAPI 3.1 document for that surface only from the contracts schemas (`z.toJSONSchema`),
  publish it as a versioned artifact, and generate a TypeScript SDK from it. Full JSON-route
  coverage waits for a declarative route registry (or `@hono/zod-openapi`); streaming and
  WebSocket endpoints are out of scope for the spec.
- **Why not now:** routes are inline chained Hono handlers with no central route table; a
  full spec today would be hand-maintained and drift. The #176-only spec is the cheap row.
- **Guard:** do not invent a second external API beside #176; the spec documents #176.

#### Webhook ingest/emit (design; no second trigger system)

- **Existing rails:** automations already have event triggers
  (`AutomationEventName`: `pr.merged`, `issue.opened`, …) fed by GitHub sync, plus the inbox
  and notification paths.
- **Ingest:** `POST /api/hooks/:source/:hookId`, authenticated by a per-hook secret (hashed at
  rest) and the source's signature where it signs (constant-time compare, timestamp/replay
  window, body-size cap). It normalizes the forge/chat payload into an existing automation
  event (extending `AutomationEventName` with e.g. `chat.message`) or an inbox item. It never
  schedules, retries or loops - the automation dispatcher already does.
- **Emit:** an automation action (or an existing notification) posts to a configured webhook,
  and only if the reach scope does not already own outbound integration. No new event bus.
- **Guard:** webhook payloads are untrusted input. They never auto-run; the existing
  issue-trust/triage rules decide what a message may make an agent do.

#### gRPC

Documented **not applicable** unless evidence appears: CodeDen's own API is local-first
HTTP/JSON plus WebSocket, and MCP is stdio or Streamable HTTP. No client in the brief needs
gRPC. Revisit only with a concrete client that cannot speak HTTP.

### 4. Priority in this scope

1. **VS Code MCP exposure** (needs #176) - see `docs/decisions/ide-acp-mcp-exposure.md` §5.7.
2. Preset catalogue: no-secret local presets first, then hosted OAuth servers.
3. Per-agent MCP tool rules, after the reach session's agent-profiles row.
4. Protocol rows: OpenAPI/SDK on the #176 surface; webhooks after #176/reach scopes settle;
   gRPC not applicable.

### 5. Verification log

| Claim | Source | Status |
|---|---|---|
| GitHub remote MCP is `https://api.githubcopilot.com/mcp/` | github/github-mcp-server README (via `gh api`) | Verified 2026-12-16 |
| Supabase MCP is `https://mcp.supabase.com/mcp` (local `http://localhost:54321/mcp`) | supabase.com/docs/guides/getting-started/mcp | Verified 2026-12-16 |
| Neon MCP is `https://mcp.neon.tech/mcp` (SSE retired) | neon.com/docs/ai/neon-mcp-server | Verified 2026-12-16 |
| Sentry MCP is `https://mcp.sentry.dev/mcp`, OAuth | docs.sentry.io/product/sentry-mcp | Verified 2026-12-16 |
| Playwright MCP is `npx @playwright/mcp@latest` (stdio) | github.com/microsoft/playwright-mcp | Verified 2026-12-16 |
| Chrome DevTools MCP is `npx -y chrome-devtools-mcp@latest` (stdio) | github.com/ChromeDevTools/chrome-devtools-mcp | Verified 2026-12-16 |
| Every other registration in §1 | Not read from a primary source in this session | **Unverified** - verify before shipping a preset |
| #176's token surface | Fork issue text only | **Unverified** - see the decision doc |
| Agent-profile entity | Does not exist in this repo yet; the reach session owns it | **Unverified** here |

### 6. IDE transport: VS Code now, JetBrains next

One transport for every IDE: the local CodeDen HTTP API (`/api`) with a bearer token, and the
UI WebSocket when live updates are added. An IDE plugin owns no server and defines no second
token model; #176 supplies scoped tokens, and until then a local user can paste the install
token for testing (stored in the IDE's secret storage, never read from disk by the plugin).

| IDE | Slice | Status |
|---|---|---|
| VS Code | `apps/vscode` (TypeScript, `tsc`, CommonJS): connect/status, projects/sessions tree from `/api/snapshot`, open in web UI, send message, approve/deny inbox approvals | First slice, issue #283 |
| JetBrains | Same REST transport in a JetBrains plugin, or no plugin at all: JetBrains AI Assistant is already an ACP client (verified, 2026.3), so CodeDen-as-ACP-agent covers it | Documented plan; the ACP server depends on #176 |
| Zed | Already an ACP client for external agents; CodeDen-as-ACP-agent is the plan | `docs/decisions/ide-acp-mcp-exposure.md` §5.2 |

Terminal-threads equivalence (Zed's terminal-backed threads vs CodeDen's worktree-scoped runner
PTYs) is in `docs/decisions/ide-acp-mcp-exposure.md` §5.3: the core is equivalent; the gap is
thread presentation and bell notifications, not capability.

## Competitive gaps: extensibility, subagents, memory, tooling and security

Fork `MylesThePro1/codeden` only. This is the equivalence audit the brief asked for first,
with `file:line` evidence in this checkout, then what this branch actually builds. Competitor
claims are the brief's rows (and `docs/competitor-features.md`); they are not re-verified
against the competitors' docs here.

Legend:

- **Equivalent**: CodeDen already does it, with evidence.
- **Partial**: some of it exists; the missing part is named.
- **Gap**: nothing does it. A **design row** means it is documented, not built, and says why.
- **Built here**: this branch adds it, with tests.

### 1. Equivalence audit of the brief's claims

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

### 2. Skills and plugins

#### Audit

| Capability | Evidence | Status |
|---|---|---|
| Provider-native skills listed, switched, and shown in `/` | `apps/server/src/services/agent-config/catalog.ts:165` (`listSkills`), `skills-service.ts:54`, `packages/contracts/src/agent-config-skills.ts:15`; switch semantics are each provider's own setting | Equivalent (it is the providers' own files) |
| `/` menu merges file skills, custom commands and the provider's report | `apps/server/src/services/agent-config/slash-commands.ts:114` (`mergeSlashCommands`) | Equivalent |
| Project-level skills in a CodeDen-owned folder | Nothing read `.codeden/skills` before this branch | **Built here**: `apps/server/src/services/agent-config/project-skills.ts`, contract `packages/contracts/src/project-skill.ts` |
| Plugin manifest with loader validation | Nothing in the tree defined a plugin | **Built here**: `packages/contracts/src/plugin.ts`, `apps/server/src/services/plugins/plugin-loader.ts` |
| Marketplace | None | Design row |
| Self-improving skills | None; memory entries are staged for review | Design row |

#### What this branch builds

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

#### Design rows

- **Marketplace**: no hosted registry. A user installs a plugin by putting it under
  `.codeden/plugins/` (or running a documented `git clone`), and CodeDen validates it and shows
  what it contributes; explicit approval before any plugin hook or tool runs; a license field
  and a lockfile entry for updates. Acceptance for that future issue: install/update/uninstall
  are user-run, a plugin cannot run anything before approval, and a license is recorded.
- **Self-improving skills**: the memory flush could propose a `skill_suggestion` entry, but
  only as a staged, inbox-visible proposal; never a silent write into `.codeden/skills`. No
  code yet.

### 3. Hooks

#### Audit

| Capability | Evidence | Status |
|---|---|---|
| Provider-native hook editing (Claude's settings files) | `packages/contracts/src/agent-config-hooks.ts:6`; the Settings → Agents hooks tab | Equivalent (CodeDen edits the provider's own file) |
| CodeDen-owned hooks on agent-loop events | None before this branch | **Built here**: `hooks` in `.codeden/project.json`, `apps/runner/src/workspace/hooks.ts:24`, `apps/server/src/services/sessions/hooks-loop.ts:48` |
| `post_tool` and `turn_end` command hooks with audit cards | None before | **Built here** |
| Blocking `pre_tool` command hooks | None before | **Built here** for Claude Code and Pi (below); other providers say they can't enforce them |
| `turn_start` | Accepted by the schema for forward compatibility | Design row (reserved, not run) |
| Timeouts on a load-aware policy | #175 is not in this base (see §1) | Gap, design row |
| Read-only sessions cannot escalate through a hook | Roles/levels were already read-only in the launcher (`apps/server/src/services/sessions/launcher.ts:713`) | **Built here**: `hooksAllowed` refuses orchestrator/PM, `read_only` autonomy and plan mode |

#### What this branch builds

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

#### Blocking `pre_tool` hooks

The command gets `{ event, toolName, input, cwd, sessionId }` as JSON on stdin. Exit 0 lets the
call go on to the usual permission checks (a hook never skips an approval); exit 2 blocks it and
gives its bounded stderr to the agent. A hook that can't answer (timeout, start failure, any
other exit code) only warns, unless it sets `"required": true`, which blocks. Matching hooks run
in order until one blocks; with none matching nothing is spawned. They are read from the
project's own folder when the agent starts, run on the runner with the same process rules as
other hooks, and never run for read-only sessions, plan mode or a call CodeDen already refused.

The command runs in the session's folder, where the agent can edit files. Keep a rule's script in
the project's own folder and call it through `CODEDEN_PROJECT_DIR`, the path of that folder:
`node "$CODEDEN_PROJECT_DIR/rules/check.js"` (`%CODEDEN_PROJECT_DIR%` on Windows), with
`"required": true`. The variable is not set in sandboxes that work in their own clone. It gives no
protection to a session that works directly in the project's folder.

If `.codeden/project.json` is invalid and may hold `pre_tool` rules, agent sessions refuse to start
and say what to fix.

| Provider | Enforced | Why |
|---|---|---|
| Claude Code | Yes | The SDK `PreToolUse` hook sees every call, CodeDen's MCP tools and subagents included |
| Pi | Yes | CodeDen's gate extension sends every `tool_call` and blocks without an allow |
| OpenCode | No, not yet | Its plugin `tool.execute.before` could, but CodeDen has no channel from that server to the hook and it is unverified against the real binary |
| Codex, ACP agents, others | No | They ask CodeDen only about the calls they choose to |

A project with `pre_tool` hooks gets one warning in a session whose provider can't enforce them.

#### Security notes (for the strict review)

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

#### Design rows

- `turn_start`, and `pre_tool` rewriting a call's input.
- Load-aware hook timeouts: take them from #175's policy once it lands, not from a local
  factor. Acceptance: a hook's timeout follows the machine's load, and a timed-out hook is
  still never retried.

### 4. Persistent memory

#### Audit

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

#### Design rows

- **Hard delete**: an entry can be retracted today; a real delete would drop the row (and its
  event history is append-only, so the event stays). Acceptance: the UI offers delete, the
  entry is gone from every list and the next session's note.
- **Mid-session recall**: a tool that reads durable memory on demand. Acceptance: bounded,
  read-only, and never injects it as an instruction.
- **Owner memory**: `~/.codeden/memory/USER.md`-style, behind the same policy gate.

### 5. Subagent architecture (keystone)

#### Audit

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

#### Architecture decision (documented, not rebuilt)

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

### 6. Devin rows

| Row | CodeDen equivalent | Status |
|---|---|---|
| Knowledge base | Per-project durable memory (§4) and the PM's notes; no global, searchable knowledge base | Partial, design row (on the memory layer) |
| Playbooks | Now: project skills plus plugin manifests (§2). A playbook would be an ordered skill/plugin composition with triggers | Design row |
| Code Scans | `delegate_task` gives bounded parallel children; code checks run per session. No scan orchestration and no SARIF output | Design row (parallel agents → SARIF) |
| Standalone PR review | Review with another agent exists (`apps/server/src/services/sessions/review.ts`), beyond the factory's reviewer | Equivalent, audited |
| DeepWiki | Nothing; it is a P3 row | Design row only |

No Devin code is copied; these are restated ideas.

### 7. LSP and tree-sitter

#### Audit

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

#### Slice: documented pattern instead of code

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

### 8. Diagnostics read-model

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

### 9. Search and vision capability rows

Only what exists; no fake tools.

| Capability | Evidence | Real count |
|---|---|---|
| Images in | `ProviderCapabilities.images` (`packages/contracts/src/provider.ts:38`) | 4 of 6 adapters: antigravity, claude, codex, opencode |
| Web search | Provider-native tools mapped by each adapter: `packages/providers/src/claude/mapper.ts:317`, `codex/items.ts:209`, `opencode/items.ts:225` | 3 adapters map one; cursor and antigravity do not report it |
| In-session browser | `browser.*` runner commands (`apps/runner/src/browser/`) | CodeDen-owned, all providers |
| CodeDen's own web-search tool | None | 0 |

Vision is the provider's own capability (CodeDen passes images through); there is no OCR or
vision pipeline of CodeDen's own, and this branch does not invent one.

### 10. Security and compliance classification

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

### 11. Counts and what is left

- The design rows are filed as fork issue #284, with per-gap acceptance. The per-gap decisions are recorded in [decisions/284-extensibility-gaps.md](decisions/284-extensibility-gaps.md): the diagnostics read-model is built; the rest are accepted in direction, rejected for now, or left to the owner.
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

### 12. Deep-dive deltas (part 2)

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

#### 12.1 Subagent architecture: the decision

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

#### 12.2 Devin rows, against the verified docs

| Devin row | What its docs say | CodeDen mapping | Decision |
|---|---|---|---|
| Knowledge base | Org-scoped notes with triggers, auto-generated from `CLAUDE.md`/`AGENTS.md`/rules files, migrating to Skills in a `knowledge` plugin | Per-project durable memory (#84, §4) plus project skills (§2); no org scope, no triggers | Build on the memory layer, not a parallel one. Design row |
| Playbooks | Reusable shared prompts attached to sessions, now moving to Skills | Project skills and plugin manifests are the composition unit; a playbook is an ordered skill composition with parameters | Design row |
| Code Scans | A scan is a session plus child sessions; findings grouped (unassigned/assigned/PR open); fix sessions open PRs; automations and an API | `delegate_task` gives bounded parallel children; factory triage already routes findings; no scan orchestration, no SARIF export | Design row: parallel agents → prioritized findings → SARIF, shared with factory triage |
| Standalone PR review | Devin Review exists (`devin_review_manage`) | A review-with-another-agent service exists (`apps/server/src/services/sessions/review.ts`), the factory reviewer reviews factory PRs, and PR feedback wakes sessions on CI failures | Partial: no first-class auto-review of an arbitrary PR. Audit row |
| DeepWiki | Generated repo wiki (architecture diagrams, source links) steered by `.devin/wiki.json` (`repo_notes`, `pages`: at most 30 pages, 100 notes, 10,000 chars each) | Nothing | P3 design row only |

#### 12.3 Quality rows (coordinate, don't duplicate)

| Row | Owner | This document's row |
|---|---|---|
| LSP | This brief | §7: no LSP rails; detection + the hooks pattern documented |
| OS-level sandboxing | Linux session `c6e7944d` owns Landlock detection/docs | Here: runner enforcement is a design candidate. The runner starts every agent, check and hook process through `ProcessSupervisor` (`apps/runner/src/process/supervisor.ts:62`), so a per-platform profile (Landlock/seccomp on Linux, Seatbelt on macOS, WSL2 caveat on Windows) would be applied at spawn. Docker sandboxes already exist (`apps/server/src/execution/sandboxes.ts:43`). Security decision, design row |
| Undo/redo | Rewind #87 shipped | Equivalence: in-place rewind with a code/conversation split and safety checkpoints (`apps/server/src/services/sessions/rewind.ts:129`, `:367`). There is no redo stack; a redo is a design row at most |
| Benchmarks | P2 | Docs row only: no benchmark harness or published scores in this tree. Nothing built |

#### 12.4 Cheap gap closed: subagent definitions

`packages/contracts/src/subagent.ts` defines `.codeden/agents/<name>.md`: strict front matter
(`name`, `description`, `provider`, `model`, `tools`, `autonomy`, `worktree`) and the body as the
prompt. `autonomy` is a cap, never a grant (the lower of it and the parent's), `tools` empty
inherits the parent's, and a path can't escape anything because there are no paths.
`apps/server/src/services/agent-config/subagent-definitions.ts` loads the folder, keeps the
valid ones and reports the rest. Tests: `packages/contracts/test/subagent.test.ts`,
`apps/server/test/subagent-definitions.test.ts`.

What it does not do: invoke one with `@`, start a session from it, or enforce the tool list at
runtime. Those are the next issue's acceptance, not this slice's.

### 13. Everything else (part 3)

Equivalence first, then the smallest honest slice. External claims this brief cites (Harbor,
the 2026 vector-retrieval study, `agentmemory`, `codebase-memory-mcp`) are **unverified here**:
no primary source was read in this pass, so their rows are marked that way and nothing is built
on them.

#### 13.1 Layer 3 context engineering

| Item | What exists (evidence) | Decision |
|---|---|---|
| Tree-sitter repository map | No tree-sitter anywhere; the parsers are regex unified-diff and FTS5 trigram (§7). A bounded map now exists: `apps/server/src/services/sessions/repo-map.ts` (per-language regex extractors for TS/JS, Python, Go, Rust, Java, and Kotlin plus cs/rb/php with comment stripping, 400 files / 20 symbols per file / 6,000 chars / 512 KiB caps), opt-in with `repoMap: true` in `.codeden/project.json` and opt-in `repoMapMode: "ranked"` (centrality + recency ranking before truncation; default `"outline"`), read in `launcher.ts`'s system prompt for agent sessions and on demand via `repo_map` | **Built, measured, opt-in.** Measured on this 6-core box under load (0% idle): 826-1,614 ms for the default caps (47 files, 479 symbols, 5,811 chars, truncated); 450 ms at 2,000 chars (16 files); 1,654 ms at 100 files / 20,000 chars; 700 ms for `apps/server/src`; 325 ms for `packages`. Too expensive to ride every start, hence opt-in. Tree-sitter itself is a packaging decision (WASM grammar assets in the CLI bundle), not taken |
| Hybrid search (BM25 + vector + graph) / semantic index | BM25-ish: FTS5 trigram (`apps/server/src/db/schema-search.ts:6`, `services/search/trigrams.ts:7`). No vector store, no embeddings, no graph index | **Evaluate, don't build.** A measured design row first: index cost on this box (the repo map's measurement above is the first data point: reading a few hundred files already costs ~1 s under load), incremental re-index by content hash, local-only. The brief's caveat (a 2026 study of 11 runtimes finding none use vector retrieval) is unverified here; it supports measuring first either way |
| Call graph / impact analysis | None. Symbols are outlined, not linked | Design row. A tree-sitter or SCIP index is the prerequisite; no parser dependency today |
| Change-aware test selection | Project checks run after a turn (`checks-loop.ts`), with no change detection: all checks run. The hooks rail (§3) can run a command after a matching tool call, but nothing maps edits to tests | Design/slice row: a `post_tool` hook can already run an affected-tests command; mapping changed files to tests needs a parser or a test-runner convention. Ties to #105/#238 (checks lane), never replaces it |
| JIT context assembly | Session start assembles the prompt once (`launcher.ts` `systemPrompt`): memory note, project skills index, optional repo map, token-saver note | **Documented pattern, already the architecture**: the additions are all bounded, ordered before the variable turn text, and none is fetched mid-turn. A JIT fetch tool is a design row |

Ordering note for prompt caching (§13.3): stable content should come first. The current order is
base prompt, memory, skills index, repo map, token-saver note, then the turn's text, which is
already stable-prefix-first.

#### 13.2 Memory specifics

The durable layer is #84 (§4). These are the fields a fuller memory product would add; all are
design rows unless marked.

| Item | Mapping |
|---|---|
| Auto-capture hooks | Would extend the hooks events: a `turn_end` hook already exists; a memory capture would be a `post_tool`/`turn_end` hook plus the staged-entry writer, never a silent durable write |
| Structured facts vs raw paste | `MemoryEntry.kind` (`decision`, `fact`, `open_thread`, `file_pointer`) and its 4,000-char cap are the structured shape; raw transcript is never stored, only `inputChars`/`outputChars` |
| Three-stream recall | Design target over the same entries: FTS5 text + optional local embeddings + a graph of entities. No stream is built |
| Token-budgeted injection | **Equivalent**: `memoryNote` caps at 20 entries and 4,000 chars (`memory-service.ts:489`) |
| MCP memory server shape (`memory_context`/`search`/`save`) | Design row: a preset on the existing MCP rails, aligned with the `ide-mcp` session shape |
| SQLite FTS5 + optional local embeddings (all-MiniLM class, on-device) | Design row. FTS5 is already the search substrate; no embedding runtime is in the tree, and none is added |
| Knowledge graph (files/functions/decisions) | Design row, shares the parser gap with §13.1 |
| ADR records | Design row: a `decision` memory entry is the seed; a dedicated ADR file format is not built |
| Governance (delete/expire/override) | Partial: edit/approve/reject exist; hard delete, expiry and override are design rows (§4) |
| Per-agent scoped memory views | Design row; ties to scoped MCP tokens (#176). One project's memory is read by every session in it today |

#### 13.3 Prompt caching and cost

| Item | Mapping |
|---|---|
| Cache hit-rate visibility | Design row. `ProviderCapabilities` has no cache flag; usage contracts have no cache fields (`packages/contracts/src/usage.ts`). Honest where the API doesn't expose it |
| Stable-prefix prompt structuring | **Documented** (§13.1 ordering note). No code change needed now |
| Per-task cost attribution | **Equivalent at the ledger level**: the usage ledger is one row per turn with provider, model, project and turn kind (`apps/server/src/db/schema-usage.ts:11`, `packages/contracts/src/usage.ts:6`); session work keys give PR/session attribution. A per-PR rollup is a read-model design row (§13.7) |
| Budget alerts | **Equivalent**: the factory budget meter reads the ledger (`docs/DESIGN.md:941`) |
| Model routing by complexity | Design only here; coordinate the model-provider-layer session `8f87733e` and routers `97f15ef7` |
| Tool search | **Equivalent**: lazy MCP startup already defers tool loading (#92, `docs/DESIGN.md` §7.1; `apps/runner/src/mcp/lazy-host.ts`) |

#### 13.4 Evals

Harbor (SWE-bench Pro/Terminal-Bench), custom eval sets, transcript grading, A/B configs and
regression alerts are a **design section, nothing built**. No benchmark score is claimed
anywhere in this document without a run.

The smallest honest slice: the factory's builder and reviewer outcomes (verdicts, revise
rounds, merge results) are a weak eval signal that already exists in the event log and the
factory tables. Its limits are real: one repository, one user, no held-out set, no ground truth,
and a passing merge is not a correctness proof. Acceptance for a future issue: a read-only
report over those outcomes, labelled as a weak signal, and no score presented as a benchmark.

#### 13.5 Security depth

Extends §10.

| Item | Mapping |
|---|---|
| SAST in the loop | Design row. Semgrep/CodeQL detection plus bounded tool feedback would ride the hooks rail; nothing is installed |
| SCA / dependency pinning / new-package approval | Design row. The lockfile is pinned (`pnpm-lock.yaml`); no approval gate exists. Coordinate the factory CLI-hardening work (#209), don't duplicate it |
| Secret scanning before PR | **Coordination row**: the factory's Gitleaks work (#205) is the owner; CodeDen also has the shared redactor (`redactAndCount`) and guarded credential files (§10). No second scanner here |
| Egress allowlisting, filesystem scoping, command allowlists | Design rows tied to the classifier and the egress policy (§10). Executor enforcement is honest to flag: the runner currently runs hooks/checks with its own user's rights, so these are policy on top, not a sandbox |
| Policy-as-code format | Design row: one file format for egress, tools and package rules, validated like `project.json` |
| Prompt-injection / PII / excessive-agency detection | **Documented as planned.** Detector quality is unproven; no fake detector is shipped |
| SBOM (CycloneDX/SPDX from lockfiles) | Cheap docs row: `pnpm licenses list` already reports the dependency licenses, and a CycloneDX generator is an external tool. No SBOM is committed here |
| License compliance | Docs row: `pnpm licenses list` is the existing rail; a CI check is a future slice |

#### 13.6 Orchestration depth

Extends §5 and §12.1.

| Item | Mapping |
|---|---|
| DAG scheduler vs the factory queue | The factory queue already runs items with dependencies (see `docs/software-factory.md` pipeline stages). A general DAG scheduler is a design row; the factory queue is the current equivalence |
| Job schema + state machine | Design row. Factory item stages are the current state machine (`packages/contracts/src/factory-api.ts:109`) |
| Tool gateway audit | The runner's command dispatch (`apps/runner/src/commands.ts`) is a de-facto gateway: every tool/process crosses it with contracts. Marked as an audit row, no new gateway |
| CI agent lane | **Equivalent**: #105 / PR #238 is the checks-in-merge-gate lane; the CI checks are the authority |
| Selective human-review dashboards | The inbox already risk-tiers (needs-you vs failure, approvals, questions). A dashboard over it is a gap row, not a new system |
| Agent health monitoring (stuck turns) | Partial: idle/last-activity tracking exists for suspension; stuck-turn detection is a row related to #685 |
| Merge-conflict agent, work stealing | Design rows, flagged as **owner decisions** if they become architectural |

#### 13.7 Analytics

Agent performance, cost, productivity, ROI and CSV/JSON export are a **read-model design** over
the data that already exists: the event log, the usage ledger (`schema-usage.ts:11`), factory
item step times (`step-times.ts`) and session work keys. Single-user, local framing: no team,
seat or org analytics. This is the same read-model family as §8's diagnostics row; the acceptance
there applies (counts cheap, percentiles only with coverage labels, export as JSON/CSV of the
same rows). Nothing is built here beyond §8's audit.

### Competitive reach: fork audit, slices and decisions

Audit date: 2026-12-16, on commit `271de45a` of this fork. "Equivalence" here means the
capability exists and works in this fork, not that the code is the same. Every claim below was
checked in this worktree (`file:line`) or through the fork's/upstream's issue state; the ranked
feature survey lives in [competitor-features.md](competitor-features.md) and is not repeated.
Nothing in this document was posted upstream, and no account or credential was created.

Summary: of the seven "already shipped" claims in the brief, four are verified in this tree
(goal mode, rewind/queue/steer, image attach, `delegate_task`). Remote servers and Bitbucket
Cloud landed on main while this branch was open; the remaining in-flight claims are
GitLab/Gitea and scoped tokens. One gap is built here: the read-only Azure DevOps slice.

#### 1. Equivalence audit

| Brief's claim | What this fork has (evidence) | Status |
|---|---|---|
| GitLab #609, BitBucket #697, Gitea #682 | Bitbucket Cloud landed on main (#263): a `bitbucket` project kind and the Bitbucket service. GitHub and Bitbucket are the wired forges; GitLab and Gitea have no code (fork [#187](https://github.com/MylesThePro1/codeden/issues/187), [#191](https://github.com/MylesThePro1/codeden/issues/191), both open, as are upstream #609/#682). The project model has `github`, `bitbucket` and `local` kinds (`packages/contracts/src/entities/project.ts`), still no generic forge kind. | Bitbucket verified; GitLab/Gitea in flight |
| #647 remote servers | Landed on main while this branch was open: the desktop app saves other CodeDen servers (`apps/desktop/src/main/remote-servers.ts`, `remote-windows.ts`, `remote-health.ts`), with tokens in the OS keychain, never in the saved file or a log. The old same-machine-only path is `connection.ts:36-48`. | Verified (was in flight) |
| #176 scoped tokens | [#176](https://github.com/MylesThePro1/codeden/issues/176) is open. Remote devices sign in with the network password and a 90-day device session (`docs/remote-access.md:107-111`); agents already get role-scoped MCP tokens (`docs/DESIGN.md:46`), but external agents have no scoped token. | In flight |
| #85 goal mode merged | Closed as done. `Session.goal` (`packages/contracts/src/entities/session.ts:183`), the verifier loop (`apps/server/src/services/sessions/goal-loop.ts`), docs in `docs/DESIGN.md`. | Verified |
| #87 rewind/queue/steer merged | Closed as done. In-place rewind (`apps/server/src/services/sessions/rewind.ts:31`), the queued-message outbox (`apps/server/src/services/sessions/outbox.ts`), steering a running turn (`packages/contracts/src/workbench.ts:62-64`, `session.steer` in `packages/contracts/src/runner/commands.ts:251`). | Verified |
| Image attach (#119/#235/#236) | Pasted and dropped images become composer attachments (`apps/web/src/components/composer/composer-box.tsx:155`, `attachments.tsx:56`), and the clipboard read path is capability-gated (`apps/web/src/lib/platform.ts:89`). All three PRs are merged in the fork. | Verified |
| `delegate_task` | The agent tool (`apps/server/src/mcp/tools/delegate-task.ts:13`) and its service (`apps/server/src/services/delegate/delegate-service.ts:72`), with grouped results, schema checks and stall signals. | Verified |

Already covered elsewhere, not gaps: Docker/Upstash runners ([remote-runners.md](remote-runners.md)),
the phone/tablet UI over network access ([remote-access.md](remote-access.md)), and the factory
loop ([software-factory.md](software-factory.md)).

#### 2. Forges: Azure DevOps

#### Where it stands

GitHub and Bitbucket Cloud are wired into the product today (`docs/DESIGN.md:547` predates
Bitbucket), and the project model has those two forge kinds plus `local`. The issue-tracker
seam has since landed
([#180](https://github.com/MylesThePro1/codeden/issues/180), upstream #720; #346): one
`IssueTracker` port per tracker with capability flags, a `TrackerRegistry`, and
PRs/checks/reviews staying with the code host. Its Phase 2 projection (`tracker_issues`, a
nullable `projects.tracker`) is still ahead. Azure work items now plug into that seam
([#265](https://github.com/MylesThePro1/codeden/issues/265)), but the project kind still stays
`local`.

#### The slice built here

- **Detection** (`packages/contracts/src/forges.ts`, wired into
  `apps/server/src/services/projects/detect.ts`): `dev.azure.com`, legacy
  `*.visualstudio.com`, Azure DevOps Server (on-prem, including `/tfs/<collection>`), and
  `ssh.dev.azure.com:v3/...`. `ProjectDetection.forge` reports it without reclassifying the
  project.
- **Auth**: a PAT in the OS keychain under `azure.token` through the existing secrets API
  (`packages/contracts/src/api.ts`, `apps/server/src/services/forges/azure/auth.ts`). It is read
  per request and sent only as an HTTP Basic header. It never appears in a URL, file, event,
  log or response; tests check the URL and the header.
- **Client** (`apps/server/src/services/forges/azure/client.ts`): REST with `api-version=7.1`,
  project-scoped (`_apis/git`, `_apis/build`) and collection-scoped (`_apis/wit`) URLs, so
  cloud and on-prem share one code path. A sign-in page (203/HTML), 401 or 403 becomes
  `azure_not_connected` and forgets the cached PAT; 429/503 becomes `azure_rate_limited` from
  `Retry-After`.
- **Read path** (`service.ts`, `rows.ts`): repositories, pull requests with builds rolled up
  as checks, work items as issues, and a builds summary, returned in the existing
  `GithubPr`/`GithubIssue`/`GithubChecksSummary` shapes so the seam can adopt them.
- **Work-item tracker** (`apps/server/src/services/tracker/azure-issue-tracker.ts`): the Azure
  adapter of the `IssueTracker` seam, resolved by `TrackerRegistry` from the project's
  `origin` remote. It reads, creates, comments on, tags and closes work items; its capability
  flags are honest (labels, comments, state reasons and native PR linking on; hierarchy,
  phases, dependencies, checklists and priority off). Work-item writes use Azure JSON Patch
  and the same PAT-bearing client.
- **Background sync and projection** (`apps/server/src/services/forges/azure/sync.ts`):
  Azure projects sync on the same schedule and pacing as GitHub, projecting PRs, work items
  and bounded changes into the shared tables so the data survives restart.
- **Web projection** (`apps/web/src/components/github/project-github.tsx`,
  `apps/server/src/services/github/github-service.ts`): a local project with an Azure
  `origin` shows its synced work items and pull requests, with the Azure repository named in
  the project header. When the Azure PAT is configured, PR rows open the shared details dialog
  (files, checks, reviews and merge); without one the synced items stay visible with a
  connection notice, and Bitbucket stays read-only.
- **Pull-request writes** (`service.ts`, `routes/forges.ts`): create a PR, list and post PR
  comments, and complete a PR (plain JSON PATCH with `lastMergeSourceCommit` and
  `completionOptions`); branch refs are normalized to `refs/heads/...`.
- **Routes**: `GET /api/forges/azure/status`, `/projects/:id` (detected remote),
  `/projects/:id/repositories`, `/pull-requests`, `/work-items`, `/builds`, the PR-write
  `POST .../pull-requests`, `GET`/`POST .../pull-requests/:number/comments` and
  `POST .../pull-requests/:number/merge`, plus the tracker-backed `/projects/:id/issues`
  list, read, create, comment and update (`apps/server/src/routes/forges.ts`).
- **Tests**: `packages/contracts/test/forges.test.ts` (URL forms, credentials stripped,
  round-trips) and `apps/server/test/azure-devops.test.ts` (fake Azure fixtures: PAT header
  and URL, not-connected before and after a 401, rate limit, PR/build/issue mapping, on-prem URL
  building). `apps/server/test/azure-tracker.test.ts` runs the shared `IssueTracker` contract
  suite against the Azure adapter, checks registry resolution and that the PAT stays in the
  Authorization header. `apps/server/test/azure-pr-writes.test.ts` covers PR create, comments,
  merge, branch normalization and the PAT staying out of URLs and responses.

#### Phase 2 server seam ([#265](https://github.com/MylesThePro1/codeden/issues/265))

- **Issue writes through the seam**: Azure-backed projects now route `getIssue`,
  `createIssue`, `commentOnIssue`, `labelIssue` and `setIssueState` to the project's
  `IssueTracker` (capability-gated), mapping `TrackerIssue`/`TrackerIssueDetails` back to the
  existing `GithubIssue`/`GithubIssueDetails` shapes. Triage stays unsupported with a clear
  409.
- **PR reads and writes**: `getPrDetails`, `getPrDiff`, `getPrStatus`, `requestMerge` and
  `mergePr` work for Azure projects. Details carry the description, detailed merge state and
  changed files from the PR's latest iteration; Azure's change list has no per-file line
  counts or patch text, so additions/deletions stay 0 and patches stay null (honest, not
  invented). Reviews remain votes only.
- **Evidence attach**: files publish to the `codeden/evidence` branch through Azure's Git push
  API (creating the branch on first use) and one comment lands on the target PR or work item.
  The PAT stays only in REST `Authorization` headers.
- **Session PRs**: `create_pull_request` pushes the session branch through its runner and
  creates or updates the Azure PR, linking it on the session.
- **Work queue and factory status**: Azure projects contribute their synced issues and PRs to
  the work queue and are labelled `azure`; the factory panel reports tracker `azure`. The
  Azure remote is stored in the existing project JSON column, so it survives restart without
  a migration.
- **Web write UI**: with an Azure PAT configured, PR rows open the same details dialog as
  GitHub (files, checks, reviews and merge; conflicting Azure PRs disable merge with a pointer
  to Azure DevOps). Bitbucket stays read-only. The project kind itself still stays `local`
  with `azureDevOps` until the projection migration lands.

#### Remaining capability gaps

- No inline review threads; PR comments are not read as tracker commenters, and there is no
  web UI yet for creating Azure PRs or posting PR/work-item comments (the agent tools do).
- The factory and PR feedback stay GitHub-only; the project kind stays `local` until the
  tracker projection migration lands.
- PR diffs have no patch text or per-file line counts because Azure's change listing does not
  supply them.

Other forges stay with their own work: Bitbucket is a service on main, and GitLab/Gitea are
tracked in #187/#191. This slice adds one Azure adapter; it does not re-implement them.

#### 3. SSH tunnelling and headless

**Headless already works; there is no cheap gap to close.**

- `codeden serve` is a foreground server with no browser and no sign-in URL in the logs
  (`apps/cli/src/args.ts:10`; service mode in `apps/cli/src/commands.ts:56`, `146`, `155`).
- `--no-open` exists for the default command too (`args.ts:39`, `commands.ts:83`, `155`), and
  `status`, `stop`, `password` and `network` run without the UI (`apps/cli/src/commands.ts:47-67`).
- The phone/tablet UI over LAN or VPN is documented (`docs/remote-access.md:24-50`), with HTTPS
  through Tailscale Serve for notifications and dictation (`:92-105`) and signed-in device
  management (`:107-109`).

**SSH path (documented, not daemonised).** The user's own SSH client forwards the loopback port:
`ssh -L 4317:127.0.0.1:4317 me@host`, then open `http://127.0.0.1:4317`. That is the same stance
as #176: CodeDen ships endpoint and configuration guidance, no tunnel daemon and no relay.
[remote-access.md](remote-access.md) now has the recipe.

**Real gap: a runner on an SSH-reachable machine.** `RunnerBackendId` has no `ssh`
(`packages/contracts/src/runners.ts:20`); the exec link exists
(`docs/remote-runners.md:193`) and an SSH exec link is the recommended first transport for
machines the server can't exec into (`:232`). Tracked in
[#276](https://github.com/MylesThePro1/codeden/issues/276). Desktop remote-server access
(#200/#647) landed on main separately, so only the runner transport is left here.

#### 4. Thread lifecycle and composer

| Item | Status | Evidence / slice |
|---|---|---|
| Pin, snooze | **Gap** | Projects pin (`packages/contracts/src/entities/project.ts:92`, `project-menu.tsx:33`); a session's only snooze is the provider-limit one (`session.ts:136`). Planned in [#266](https://github.com/MylesThePro1/codeden/issues/266), with a session projection, one migration and the sidebar menu. |
| Side chats | **Gap** | No side-chat concept (`rg -i "side.?chat"` finds nothing). The thread model has `parentThreadId` (`apps/server/src/db/schema-core.ts:173-180`), so a child thread is the natural shape. Planned; no slice yet. |
| `@thread`, model, `#` PR mentions | **Partial** | `@thread <query>` attaches another session and `@` mentions files (`apps/web/src/components/composer/trigger.ts:18-33`, `use-suggestions.ts:58-76`). Models come from the provider's `/` command list, not a dedicated trigger; `#` (PR/issue) mentions do not exist. |
| Stash | **Exists** | Workbench git bar: Stash changes (optional message), Stashes list (message, short SHA, relative time), Apply, Pop and Drop. Runner `git.stash` command and `GET/POST /api/sessions/:id/git/stashes` / `/git/stash`. Archive checks count stashes before deleting a sandbox (`docs/remote-runners.md:141`). |
| Inline review comments | **Exists** | Hover/drag a line, comment, send them to the agent as one message (`docs/workbench.md:69-72`, `apps/web/src/components/workbench/diff-review.tsx`). |
| Branch compare / commits view | **Partial** | Compare with another session exists (`docs/workbench.md:61`, `diff-compare.tsx`); the git bar shows branch, ahead/behind and uncommitted count (`git-bar.tsx:36-37`), but there is no commit log view. |
| File editor / tree | **Exists** | The workbench file tree and editor (`docs/workbench.md`, `apps/server/src/routes/session-files.ts`). |
| Image paste | **Exists** | `composer-box.tsx:155` (paste), `attachments.tsx:56` (read into attachments), `platform.ts:89` (clipboard images where the browser allows it). Nothing to build. |
| Push-hook prompts | **Gap** | `git.push` runs the user's hooks (`apps/runner/src/git/ops.ts:149-159`); there is no way to answer a hook's prompt, and agents run with `CI=true`. A hook that asks can hang the push until its timeout. Documented, not changed: hooks are the user's configuration. |
| Provider usage limits, pooled | **Partial** | Each provider's windows are shown as it reports them (`docs/usage-and-costs.md:56-58`), and a session's limited state is its own (`session.ts:124`). There is no one pooled, all-provider view. Planned. |
| Per-provider accounts / env instances | **Gap** | Sessions don't share provider state (`docs/agent-execution.md:72`), but there is no way to run two accounts of one provider side by side. Planned. |
| Stacked PRs | **Partial** | The factory understands merges stacked on an unverified main (`apps/server/src/services/factory/progress.ts:172-182`); there is no stacked-PR authoring or navigation in the UI. Planned. |

Priority for the next slice: pin/snooze (contained in the sidebar and the session projection),
then `#` PR mentions if the composer work is cheap, then stacked PRs (needs a data model). The
web-ux session owns the thread view; none of this touches it.

#### 5. Decisions

#### 5.1 Native mobile apps

- **What works now:** the web UI installs to the home screen as a PWA on both platforms
  (`docs/remote-access.md:36-41`). Over plain `http` a phone gets no push notifications and no
  microphone (`:82-90`); Tailscale Serve's HTTPS unlocks both (`:92-94`).
- **Option A, PWA improvements (recommended now):** keep one UI, add nothing native. Cheapest,
  no store, no signing, no account. Its ceiling is push notifications when the app is closed
  and a real app icon/share integration.
- **Option B, Expo/React Native shell:** a thin native shell around the same web UI, plus
  native push and secure storage for a scoped token. It depends on #176: a phone must hold a
  scoped agent token, never the install token. Cross-ref the iOS session for iOS specifics.
- **Option C, a native rewrite:** rejected for now; it forks the UI and the maintenance.

App-store realities (for Option B): Apple review and privacy labels, code signing and
provisioning, APNs/FCM credentials, and a paid developer account. This fork creates no account
and submits nothing without the owner.

**Decision:** A now; B only when push notifications are the deciding need and #176 is merged.
Revisit trigger: the owner wants closed-app notifications or an app-store icon, or #176 lands.

#### 5.2 Hosted relay / cloud execution

**Wontfix by design.** CodeDen is local-first (DESIGN §1), the #176 stance is no hosted relay or
infrastructure, and the remote-runners design rejects a relay both sides dial
(`docs/remote-runners.md:232`, option c). What exists instead:

- the user's own VPN or Tailscale for the UI (`docs/remote-access.md:43-50`), or an `ssh -L`
  tunnel (§3 above);
- Docker or Upstash Box runners for execution off the laptop (`docs/remote-runners.md`), with
  the server still yours;
- the desktop app and the CLI on the user's own computer (agent-on-PC).

Revisit trigger: the owner explicitly reverses §1 or asks for a hosted CodeDen service; or a
phone-only workflow (no reachable computer) becomes a requirement. Until then, no relay code,
no hosted endpoint, no cloud account.

#### 5.3 Messaging integrations

Discord/Slack/Telegram for notices and approvals, tracked in
[#272](https://github.com/MylesThePro1/codeden/issues/272). The scoped tokens it needed are in
(#176, PR #317): a bot acts with its own labelled token, never the install token, and the owner
creates the bot in their own workspace (this fork creates no accounts and ships no bot).

**Shipped:** outbound notices. Settings › Notifications › Chat bridge posts each inbox item that
waits on a person to the owner's Discord or Slack webhook or Telegram bot; the secret is in the
OS keychain and the bridge is managed on the computer only ([chat-bridge.md](chat-bridge.md)).
**Still open:** buttons and inbound commands inside the chat, which belong to the owner's bot,
built on the `control` token's `resolve_approval` / `answer_question` tools; and other services
(Teams, email, push).

#### 5.4 Diagnostics

`codeden doctor` already checks the installation and prints the fix for each problem
(`docs/troubleshooting.md:3-31`, `apps/cli/src/doctor.ts`). Diagnostics for skills, hooks, MCP
servers and setup belong to the extensibility session; this document cross-refs it rather than
adding a second diagnostics surface.

#### 6. Named gaps at a glance

| Gap | Issue | Blocked by |
|---|---|---|
| Azure DevOps inline review threads, PR/comment creation UI, first-class project kind | [#265](https://github.com/MylesThePro1/codeden/issues/265) | tracker projection migration for a first-class project |
| Session pin/snooze | [#266](https://github.com/MylesThePro1/codeden/issues/266) | none |
| Messaging bridge | [#272](https://github.com/MylesThePro1/codeden/issues/272) | #176 done; notices shipped, chat-side buttons and inbound in the owner's bot |
| SSH runner transport | [#276](https://github.com/MylesThePro1/codeden/issues/276) | none |
| GitLab, Gitea | #187, #191 | their sessions and the seam |
| Native mobile shell | this document §5.1 | #176, owner's app-store decision |
| Hosted relay | this document §5.2 | wontfix by design |
| Side chats, stash view, `#` mentions, pooled limits, multi-account providers, stacked PRs | this document §4 | planned; no issue yet |

The DX/UX deep-dive items (hunk review, per-tool permissions, follow mode, profiles, watch
mode, `/init`, local-model detection) and its P3 decision rows are in §7. Connections are
mapped in §8, and config depth, onboarding and feedback-loop surfaces in §9.

No upstream issue, PR or comment was posted from this work.

#### 7. DX/UX deep-dive (owner brief part 2)

Same method as §1: the fork column is checked in this worktree, and the reference column was
verified from the product's own docs on 2026-12-16 for every load-bearing row (Zed, OpenCode,
Aider, Claude Code, Devin, Cursor, Cline). Kilo Code was not load-bearing for any row, so its
claims were not used. "Cheap" below means one service and one view, no new provider capability.

#### P0

| Item | Fork today | Reference (primary source) | Delta and next step |
|---|---|---|---|
| Per-hunk accept/reject | The diff viewer parses hunks (`apps/web/src/lib/diff-review.ts:62-84`, `diff-line-picker.ts`) and has line comments and file-level restore from checkpoints/rewind (`docs/workbench.md:69-72`, `apps/server/src/services/sessions/rewind.ts:31`). There is no accept/reject of one hunk. | Zed's Agent Panel reviews edits in a multi-buffer diff and accepts or rejects individual hunks (or the batch); `agent.single_file_review` shows the same controls per file (https://zed.dev/docs/ai/agent-panel). | Real gap, not cheap: the patch is parsed in the web app and restore is file-level, so a hunk apply needs a server-side "apply these hunks" operation plus per-hunk review state. Planned; no issue yet. |
| Per-tool permissions | Autonomy levels plus a risk classifier with tool and command rules (`packages/providers/src/policy/risk.ts`, `targets.ts`, `assessment.ts`), remembered approvals, and each agent's own allow-list (`agent-permissions.ts`). No user-facing per-tool allow/deny/confirm matrix, and `UpdateSessionRequest` has no permission patch. | OpenCode: ordered `allow`/`ask`/`deny` rules per tool, with resource patterns such as bash command globs (https://opencode.ai/docs/permissions/). Zed: tool permissions allow/deny/confirm (https://zed.dev/docs/ai/tools). | The classifier is arguably stricter than a per-tool matrix, but the owner cannot configure it per tool. Medium slice (settings + approval pipeline); planned. |
| Project rules files | Memory loads `AGENTS.md`, `CLAUDE.md`, `.claude/rules/` and Codex's `AGENTS.md` (`docs/agent-config.md:13-14`, `apps/server/src/services/agent-config/discovery.ts:154`). `.cursor/rules` and `.clinerules` are not in the catalog. | Cursor: `.cursor/rules/*.mdc` (https://cursor.com/docs/rules). Cline: `.clinerules/`, `.cline/rules/`, `.cursorrules`, `AGENTS.md` (https://docs.cline.bot/customization/cline-rules). | Documented in `docs/agent-config.md` ("Rules files from other tools"): CodeDen does not read, show or edit other tools' rule files; a provider CLI that reads them itself still applies them. No code slice. |

#### P1

| Item | Fork today | Delta |
|---|---|---|
| Follow mode | No "follow the agent's file" in the editor or diff panel. | Zed jumps the editor to each file the agent touches (https://zed.dev/docs/ai/agent-panel). Planned; touches the workbench/thread view (web-ux session's files), so coordinate first. |
| Agent profiles | No profile object for CodeDen agents. Native provider profiles exist in config files (e.g. Codex `[profiles.fast]`), but tool/MCP availability is per session/provider, not per named profile. | Planned; ties to "providers off" and MCP presets. Needs a contracts entity and a projection. |
| Slash commands, custom commands | Exists through the provider: Claude `.claude/commands/**/*.md` (user and project) and OpenCode `.opencode/commands/` are listed, with the provider expanding named arguments such as `$ARGUMENTS`/`$N` (`apps/server/src/services/agent-config/slash-commands.ts:19-63`, `docs/DESIGN.md:891`; Claude docs https://code.claude.com/docs/en/commands). CodeDen's own actions (goal, plan, review) are composer controls, not slash commands. | Partial: no CodeDen-side command registry with named args. Low value while every provider already has one; documented, no slice. |
| `@` file/agent references | `@` files and `@thread` sessions exist (`apps/web/src/components/composer/trigger.ts:18-33`); there is no `@agent` and no `@model` (models come from the `/` command list). | Partial; `@agent` would need a session/delegate target. Planned with profiles. |
| Image paste | Exists: paste is read in the composer (`composer-box.tsx:155`) and clipboard images are capability-gated (`platform.ts:89`). | None. |
| File browser, changed files, search index | File tree and editor exist (`docs/workbench.md`), changed files are in the diff panel, and transcript search is FTS5. There is no code-symbol index (the competitor survey defers a repo map, §4 there). | Partial; no gap worth a slice now. |
| Inline review comments | Exists (`docs/workbench.md:69-72`). | None. |
| Mid-thread model switching | Exists between turns: the model picker writes `Session.model/effort/speed` and the runner applies them before the next turn (`apps/server/src/services/sessions/reconfigure.ts:68-104`). A running turn keeps its model (deliberate). | Equivalent for the supported case. |
| Branch compare / commits view | Compare with another session exists; the git bar shows branch, ahead/behind and uncommitted count (`git-bar.tsx:36-37`). There is no commit log view. | P2; the compare half is done. |
| `/init` AGENTS.md generator | No CodeDen-side `/init`. A Claude session may see Claude's own `/init` through the provider's reported command list, but that is one provider. | Cheap candidate: read the repo, draft `AGENTS.md`, show a diff before writing (the agent-config editors already do diff-before-save). Planned. |
| Watch mode | No file watcher on a session worktree. The runner has none; only automation sources and browser screencast watch anything. | Aider's `--watch-files` reacts to `AI!` comments in watched files (https://aider.chat/docs/usage/watch.html). P2: if built, it must be opt-in, debounced and capped (one watcher per watched session, no recursive node_modules), and it would run in the runner next to the worktree. Design first. |

#### Distribution

| Item | Fork today | Disposition |
|---|---|---|
| Linear/Jira ticket assignment | No tracker code beyond GitHub and Azure DevOps. The `IssueTracker` design (#180/#720) has `setLabels`, `setStatus`, `link` and capability flags that map onto Jira/Linear; #217 is the #699 evaluation. | Document the mapping only; no new tracker in this fork. |
| Perforce hosting | No support (`rg -i perforce` finds nothing). | Docs row only: CodeDen works with git; Perforce would need a workspace provider, not a remote parser. Not planned. |
| CLI/headless full mode | `codeden serve` and `--no-open` exist (§3). | Covered. |
| Local models (Ollama, LM Studio, llama.cpp) | First-class through model-provider templates: Ollama (`127.0.0.1:11434`), LM Studio (`127.0.0.1:1234`) and vLLM are `openai-compatible` local templates, found by a bounded localhost probe (`apps/server/src/services/model-providers/templates.ts:255-279`, `probe.ts` `probeLocalTemplate`); routers landed too (#290/#291). llama.cpp works through the same OpenAI-compatible shape. | **Exists** for detection and setup. Don't build a second provider registry here. |
| Messaging | See §5.3 (#272). | Planned, blocked on #176. |

#### P3 decision rows (no work)

- **Oncall/incident mode:** deferred. Automations, schedules, the inbox and the Control page cover the pieces; an incident-rotation product (paging, escalation) is out of scope for a local-first harness.
- **`/handoff` local → cloud:** partially exists as a workspace move to Upstash Box (`docs/workspace-lifecycle.md:26`): the workspace is backed up and restored, but the provider session restarts. No `/handoff` command; deferred, and the Box path is the documented answer.
- **Devin Bots persistent agents:** deferred. CodeDen's persistent agents are the orchestrator and PMs (long-lived sessions), and the factory leads work; there is no separate "bot" entity (https://docs.devin.ai/work-with-devin/bots).
- **DeepWiki:** deferred. CodeDen has the Memory tree, docs and transcript search but no automatically generated repository wiki (https://docs.devin.ai/work-with-devin/deepwiki). If wanted, it is a factory/agent task, not a new index.

#### Sources checked

- Zed Agent Panel and tool permissions: https://zed.dev/docs/ai/agent-panel, https://zed.dev/docs/ai/tools
- OpenCode permissions: https://opencode.ai/docs/permissions/
- Aider watch mode: https://aider.chat/docs/usage/watch.html
- Claude Code commands and skills: https://code.claude.com/docs/en/commands, https://code.claude.com/docs/en/skills
- Cursor rules: https://cursor.com/docs/rules
- Cline rules: https://docs.cline.bot/customization/cline-rules
- Devin Bots and DeepWiki: https://docs.devin.ai/work-with-devin/bots, https://docs.devin.ai/work-with-devin/deepwiki

#### 8. Connections

Every way CodeDen reaches (or is reached by) another system, adapted from the owner brief's
connection map (§17), with the status of each edge in this fork. The classifications:

- **CLI-detection**: a bounded presence probe (`--version`) plus the agent running the CLI in
  its terminal, whose commands go through the existing approval classifier. No SDK is bundled
  and no account is automated.
- **MCP preset**: an MCP server entry the user can add from a preset catalog. The catalog and
  its mechanics belong to the ide-mcp session; this document only classifies what fits.
- **Docs-only**: a row explaining the path (the user's own CLI, tunnel or account) with no
  CodeDen code.

No row below creates an account, stores a credential in plaintext, or bundles a vendor SDK.

```mermaid
flowchart LR
  Browser["Browser or phone (PWA)"] -- "LAN, VPN, Tailscale, ssh -L" --> Server
  Desktop["Desktop app"] -- "same machine (remote: #200)" --> Server
  Ext["External agent"] -. "#176 scoped token" .-> Server
  Chat["Chat bot"] -. "#272" .-> Server
  Server <--> Runner["Runner (home or sandbox)"]
  Runner <--> Providers["Agent providers"]
  Providers <--> Models["Local models"]
  Server <--> Forges["Code hosts"]
  Server <--> Trackers["Trackers"]
  Server <--> CI["CI systems"]
  Providers <--> Ops["Cloud, DB, observability"]
```

| Edge | Status | Evidence |
|---|---|---|
| Browser/phone → server | **Exists** over LAN/VPN, Tailscale Serve HTTPS, or `ssh -L` | `docs/remote-access.md:24-105`; §3 above |
| Desktop → server | **Exists**: same machine, or a saved remote server with its token in the keychain | `apps/desktop/src/main/remote-servers.ts`; `connection.ts:36-48` for the local attach |
| External agent → server | **Gap**: password device sessions exist, scoped agent tokens don't | #176; `docs/remote-access.md:107-111` |
| Chat bot → server | **Gap** | #272; §5.3 |
| Server ↔ runner | **Exists** for loopback, Docker exec and Upstash Box; SSH missing | `docs/remote-runners.md:193`; #276 |
| Runner ↔ provider | **Exists** | `packages/providers` |
| Provider ↔ local models | **Exists**: local templates (Ollama, LM Studio, vLLM) are probed, and routers route to configured endpoints (#291) | §7 distribution |
| Server ↔ code hosts | **Partial**: GitHub and Bitbucket Cloud full, Azure PR read/write with files/diff (no reviews/patches), GitLab/Gitea in flight | §2; #187/#191 |
| Server ↔ trackers | **Partial**: GitHub Issues and Azure DevOps work items behind the seam; other trackers not yet | #180/#217/#720 |
| Server ↔ CI | **Partial**: GitHub Actions checks read by the factory loop | `docs/software-factory.md`; `apps/server/src/services/github/sync.ts` |
| Provider ↔ cloud/DB/observability | **Docs-only / MCP preset**: the user's CLIs and servers | the tables below |

#### Trackers beyond Linear/Jira

All through the `IssueTracker` seam (#180/#720), docs-level until it lands: its migration
renames `github_issues` to `tracker_issues` and adds a nullable `projects.tracker`; an adapter
declares capability flags, and the UI/factory read flags rather than tracker names.

| Tracker | Seam category | Mapping notes |
|---|---|---|
| Asana | Issue tracker with projects and sections | Tasks are issues, sections are phases, tags are labels, comments exist; no native PR linking (a task can hold a PR URL). |
| Notion | Issue tracker over a database | Pages in a database are issues, properties are labels/status; comments exist but are weak; no phases or native PR linking. |
| Trello | Issue tracker with lists | Cards are issues, lists are status/phases, labels and comments exist; no PR linking. |

None is implemented in this fork. The seam's contract suite decides what each adapter must
support once slice 1 lands.

#### CI/CD connections

GitHub Actions is the only CI the factory reads, through the same PR checks projection it
already uses (`apps/server/src/services/github/sync.ts`); agents also run `gh run view
--log-failed` when a check fails (`docs/github.md:62`). Triggering is the agent's `gh` (or a
workflow dispatch through the terminal), with approval.

| CI | Trigger | Read logs | Diagnose / auto-fix | Classification |
|---|---|---|---|---|
| GitHub Actions | `gh workflow run`, push (factory raises PRs) | Checks projection + `gh run view` | Factory checks loop (exists) | **Built** for read/diagnose; trigger via CLI |
| GitLab CI | `glab`, push | `glab ci`, job traces | Agent reads the log; no auto-fix rail | **MCP preset / docs-only** |
| CircleCI | `circleci`, push | CLI/API logs | Agent; no auto-fix rail | **MCP preset / docs-only** |
| Jenkins | `jenkins-cli`, API | Console log | Agent; no auto-fix rail | **MCP preset / docs-only** |
| Buildkite | `buildkite-agent`, API | Job log | Agent; no auto-fix rail | **MCP preset / docs-only** |
| Travis | `travis`, API | Job log | Agent; no auto-fix rail | **MCP preset / docs-only** |

The auto-fix loop stays where the factory rails already are (GitHub PRs); other CIs get
diagnosis by the agent, never a new merge/auto-fix rail in this fork.

#### Cloud, database and observability

For every row: the agent can run the vendor's CLI in its terminal today (approval-classified),
but CodeDen probes none of them at setup or in `doctor`, and no vendor SDK is bundled. A row is
**CLI-detection candidate** when a bounded `--version` probe is cheap and useful; **MCP preset**
when the read path is better as a server (ide-mcp owns the catalog); **docs-only** otherwise.

| Group | Row | Classification |
|---|---|---|
| Cloud/infra | AWS (`aws`) | CLI-detection candidate; commands via approval |
| | GCP (`gcloud`) | CLI-detection candidate |
| | Azure (`az`) | CLI-detection candidate (the forge PAT is separate, §2) |
| | Vercel (`vercel`) | CLI-detection candidate |
| | Netlify (`netlify`) | CLI-detection candidate |
| | Cloudflare (`wrangler`) | CLI-detection candidate |
| | Railway, Render, Fly (`flyctl`), Heroku | CLI-detection candidate |
| | Docker | **Built**: the Docker sandbox backend detects it (`docs/remote-runners.md` §5.2) |
| | Kubernetes (`kubectl`) | CLI-detection candidate; context switching is risky, approval stays |
| | Terraform | CLI-detection candidate; plan/apply is a high-risk command, approval stays |
| Database | SQLite | **Built** as a workspace file; no connection needed |
| | Postgres, MySQL, Mongo, Redis | MCP preset preferred (read-only introspection); else the client CLI via terminal |
| | Supabase, Neon | MCP preset or their CLI |
| | BigQuery | CLI (`bq`/`gcloud`) or MCP preset |
| | Elasticsearch | MCP preset or `curl`/CLI |
| Observability | Sentry, Datadog, Grafana, New Relic, Honeycomb | MCP preset where an official server exists; else docs-only |
| | PagerDuty, LaunchDarkly | MCP preset or docs-only |
| | OpenTelemetry | Docs-only: an exporter setting for the user's app, not a CodeDen connection |

Credentials for any of these follow the existing rule: the user's own login or an OS keychain
secret, never a plaintext file or a transcript.

#### Messaging additions

| Channel | Disposition |
|---|---|
| Microsoft Teams | Same design as Slack/Discord/Telegram (#272): webhook or bot, scoped token from #176 for approvals; no account created here. |
| iMessage | **External/manual, not planned.** Apple ships no bot API; a Mac can drive Messages with AppleScript, which needs a signed-in Mac, automation permission and a fragile UI, and it would run messages as the user. Point people at a webhook, email or push service instead. (Devin's bots are a hosted product with their own messaging surfaces; CodeDen has no bot entity, §7 P3.) |
| Email ticket triage | **Gap, docs-only for now.** CodeDen sends no email and reads no mailbox (`mailto` links and git identity are the only email today). Triage would need an inbound mailbox (IMAP or a provider webhook) and credentials in the keychain; an MCP email server (ide-mcp) is the lighter path. |
| Push notifications | **Partial.** Desktop native notifications exist; the web UI has opt-in browser notifications while the page is open (`docs/orchestration.md:171`) but no service worker or push subscription. A PWA could add web push over HTTPS without #176; a native shell needs a scoped token (#176) and is the mobile decision in §5.1. No push service ships in this fork. |

#### Perforce

**Enterprise docs row: unavailable, planned only.** Perforce (Helix Core) is a
centralized VCS driven by `p4`, not a REST forge, so it doesn't fit `ForgeRemote` (a remote URL
parser) or the issue-tracker seam. Supporting it would mean a workspace provider that maps
`p4` workspaces, syncs and shelved changes onto sessions and checkpoints, and it has no public
API surface like GitHub's. Not built, not scheduled; teams on Perforce should keep CodeDen on a
git mirror or a git-backed project.

#### 9. Config depth, onboarding and feedback loops (owner brief part 3)

Equivalence first: what the fork already does is listed before any gap. Nothing here is
implemented in this PR; the rows say what exists, what is a design row and which session owns
the missing mechanics.

#### Rules and configuration depth

| Item | Fork today | Disposition |
|---|---|---|
| `AGENTS.md` support per agent | Memory marks `AGENTS.md` **All agents** (`docs/agent-config.md:17`), and Codex reads it natively; the catalog shows and edits it for Claude and Codex (`apps/server/src/services/agent-config/catalog.ts:45-59`). Each provider CLI decides how it loads it (Claude through an import or where no `CLAUDE.md` applies). | **Partial.** One shared file, no per-agent override matrix. |
| Per-directory hierarchical `AGENTS.md` | Nested `AGENTS.md`/`CLAUDE.md` files are discovered (`apps/server/src/services/agent-config/discovery.ts:154`, `docs/agent-config.md:14`). | **Exists.** |
| Inheritance (global → project → directory) and precedence | All memory files are loaded together; the provider defines precedence. CodeDen documents the order (`docs/agent-config.md`, "Rules files from other tools"). | **Partial.** Documented, not enforced by CodeDen. |
| Rule-conflict detection | None. The only conflicts are editing ones (a file changed since it was loaded, `apps/server/src/services/agent-config/files.ts:117`); two rule files saying opposite things are not checked. | **Gap / design row.** A conflict view would compare loaded rules per provider, which needs the provider's own parse rules; not cheap. |
| Per-agent overrides | None. A profile with its own rules/MCP/tools does not exist (ties the agent-profiles row in §7). | **Gap.** Needs the profiles entity first. |
| Rule templates for project types | None. Starter checks and project templates are the starter-checks work (#103/#237); this audit only records the dependency. | **Design row**, coordinate #103/#237. |
| Rule versioning | The rules are files in the repository, so git is the version history. CodeDen keeps no separate copy. | **Exists (row).** |
| Rule testing via evals | No eval harness for rules in this fork. | **Cross-ref extensibility session**, no build here. |

#### Onboarding and UX

| Item | Fork today | Disposition |
|---|---|---|
| `/init` generator | No CodeDen-side `/init`; a provider's own `/init` may appear when it reports the command. | **Gap**, cheap candidate (§7 P1). |
| Setup wizard | Exists: three steps, "Check your tools", "Voice & notifications", "First project" (`apps/web/src/routes/setup.tsx:21`), backed by the setup checks. | **Exists.** |
| Template projects | None: adding a project starts from a folder or a clone (`apps/server/src/services/projects/project-service.ts:117`), with no template gallery. | **Design row.** |
| Guided first tasks | None: setup ends at the first project, with no checklist of tasks inside it. | **Design row.** |
| In-app searchable docs | None: the docs are Markdown in the repository; the UI has no docs viewer or search. Command palette entries are actions, not documentation. | **Gap.** |
| Command palette and keyboard shortcuts | Exists: `mod+k` palette (`apps/web/src/components/shell/command-palette.tsx`), 22 shortcuts grouped General/Navigation/Panels/Composer (`apps/web/src/lib/shortcuts.ts:34-56`), `?` opens the list. | **Exists.** Audit finds no missing core action; the gap is documentation (above). |
| Notification center and activity feed | The Inbox is the notification center (`docs/orchestration.md:171`), with toasts, opt-in browser notifications and desktop notifications. `/api/activity` is a status read-model for the desktop app (`apps/server/src/routes/api.ts:81`, `ActivitySummary` in `packages/contracts/src/desktop.ts:19`), not a user-facing feed. | **Partial, status surfaces only.** The diagnostics read-model belongs to the extensibility session; do not duplicate it. |
| Multi-window | The web UI is multi-tab/window by nature; the desktop app owns one window (`apps/desktop/src/main/window.ts:43`). | **Equivalence for web; partial for desktop.** |

#### Feedback loops (UX surface)

| Item | Fork today | Disposition |
|---|---|---|
| Correction capture | No product surface for "that answer was wrong, here is the correction". The only correction loop is `delegate_task`'s schema-correction turn (`apps/server/src/services/delegate/delegate-text.ts:60`). | **Design row** on the extensibility session's memory/feedback data; no separate data model here. |
| Session replay / annotation UI | No replay or annotation. The transcript is searchable and checkpoints restore code, but there is no timeline replay or comment-on-turn surface. | **Design row**, same ownership. |

No new issue was filed for these: the design rows depend on the extensibility session's data model and on #103/#237 for templates, so they are recorded here as cross-refs rather than as parallel work.

## GPU acceleration (platform compute)

The full audit, named states and matrix are in `docs/gpu.md`; this is the one-row summary.
CodeDen is a harness, so model inference belongs to the agents and local servers it drives, and
its own GPU-relevant compute is voice:

- **Local Whisper** is already GPU-capable: Vulkan on Windows/Linux, Metal on macOS, with a
  per-model child-process check and a CPU fallback (`apps/server/src/services/voice/local/gpu-check.ts`).
- **Local Kokoro** runs on ONNX Runtime's CPU build; Settings → Voice can request CUDA/CoreML
  and it falls back to the CPU when the runtime has no such provider
  (`apps/server/src/services/voice/local-tts/local-tts-service.ts`).
- **Memory has no embeddings** (§13.1), so there is nothing to accelerate there today.
- **Ollama, LM Studio, vLLM, SGLang and llama.cpp** own their GPU offload; CodeDen only connects
  to them (`docs/model-providers.md`).
- **The System panel** reads only `nvidia-smi` (`apps/server/src/services/system-usage.ts:144`).

Detection is `GET /api/system/gpu`, Settings → Hardware and a `codeden doctor` row; it returns
named states (`no-gpu`, `gpu-no-driver`, `gpu` with the CUDA version and unified memory) and
never installs a driver, a CUDA library or a runtime.
