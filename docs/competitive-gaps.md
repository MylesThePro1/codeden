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
| `pre_tool` and `turn_start` | Accepted by the schema for forward compatibility | Design row (reserved, not run) |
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

- `pre_tool` / `turn_start`: they need a blocking hook protocol (allow/deny, modified input)
  and a fail-closed rule, which is an owner decision.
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
| Tree-sitter repository map | No tree-sitter anywhere; the parsers are regex unified-diff and FTS5 trigram (§7). A bounded map now exists: `apps/server/src/services/sessions/repo-map.ts` (regex symbol outline, 400 files / 20 symbols per file / 6,000 chars / 512 KiB caps), opt-in with `repoMap: true` in `.codeden/project.json`, read in `launcher.ts`'s system prompt for agent sessions | **Built, measured, opt-in.** Measured on this 6-core box under load (0% idle): 826-1,614 ms for the default caps (47 files, 479 symbols, 5,811 chars, truncated); 450 ms at 2,000 chars (16 files); 1,654 ms at 100 files / 20,000 chars; 700 ms for `apps/server/src`; 325 ms for `packages`. Too expensive to ride every start, hence opt-in. Tree-sitter itself is a packaging decision (WASM grammar assets in the CLI bundle), not taken |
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
