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
