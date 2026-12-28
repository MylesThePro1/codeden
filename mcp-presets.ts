import { z } from "zot";

/**
 * The MCP preset catalogue (`docs/competitive-gaps.md` §MCP): known servers the Add MCP server
 * dialog can be filled from, one registration shape for every session type. The catalogue lives
 * here rather than in the web app, so every surface reads the same list; the web app renders it,
 * the server serves it.
 *
 * A preset holds no secret: environment and header *names* only. Values are the user's, entered
 * by them and kept where their provider keeps them. Two transports only — a local stdio command
 * and a hosted HTTPS endpoint; SSE is deprecated by MCP and is never a preset. Every row's
 * registration is re-read from the vendor's own page before it ships (`verifiedAt`); a row
 * without a verified registration stays in the docs, not here.
 */

/** Groups the catalogue is presented in. */
export const McpPresetCategory = z.enum([
  "source-control",
  "databases",
  "cloud",
  "observability",
  "design",
  "knowledge",
]);
export type McpPresetCategory = z.infer<typeof McpPresetCategory>;

/**
 * How a preset connects. `env`/`headers` name the variables or headers a server wants; the
 * values are never part of a preset.
 */
export const McpPresetRegistration = z.discriminatedUnion("transport", [
  z
    .object({
      transport: z.literal("stdio"),
      command: z.string().trim().min(1).max(200),
      args: z.array(z.string().max(200)).max(20).default([]),
      /** Environment variable names the server reads (names only, never values). */
      env: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    })
    .strict(),
  z
    .object({
      transport: z.literal("http"),
      url: z.string().url().startsWith("https://"),
      /** Header names a token travels in (names only, never values). */
      headers: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    })
    .strict(),
]);
export type McpPresetRegistration = z.infer<typeof McpPresetRegistration>;

/** What the user supplies before the server connects. */
export const McpPresetAuth = z.enum(["none", "oauth", "api-key", "vendor-login"]);
export type McpPresetAuth = z.infer<typeof McpPresetAuth>;

/** One catalogue row. `name` is what the server is saved under; a provider may reserve names. */
export const McpPreset = z
  .object({
    /** Stable slug; also the sort key. */
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "lower-case slug"),
    category: McpPresetCategory,
    /** The MCP server name it is saved under (never one the provider reserves for itself). */
    name: z.string().regex(/^[A-Za-z0-9_.-]+$/, "a valid MCP server name"),
    /** What the row is called in the list. */
    label: z.string().trim().min(1).max(64),
    /** One line on what the server does and what it needs. */
    description: z.string().trim().min(1).max(300),
    /** The vendor's own page this registration was read from. */
    docsUrl: z.string().url().startsWith("https://"),
    registration: McpPresetRegistration,
    auth: McpPresetAuth,
    classification: z.enum(["preset-implemented", "external-service"]),
    /** Date the registration was last read from `docsUrl`; a row never ships without one. */
    verifiedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();
export type McpPreset = z.infer<typeof McpPreset>;

/** `GET /api/agent-config/mcp-presets`. */
export const McpPresetListResponse = z.object({ presets: z.array(McpPreset) });
export type McpPresetListResponse = z.infer<typeof McpPresetListResponse>;

/** Date every registration below was re-read from its vendor page. */
const VERIFIED_AT = "2026-12-27";

/**
 * The catalogue. Registrations verified from the vendor's own pages on the date above; the
 * sources are `docsUrl` per row. Keep the list short: each row is a promise that its command or
 * URL works exactly as written.
 */
export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: "github",
    category: "source-control",
    name: "github",
    label: "GitHub",
    description:
      "GitHub's hosted server: issues, pull requests and repository tools. Sign in when it first connects, or add your own PAT as an Authorization header.",
    docsUrl: "https://github.com/github/github-mcp-server",
    registration: { transport: "http", url: "https://api.githubcopilot.com/mcp/", headers: [] },
    auth: "oauth",
    classification: "external-service",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "supabase",
    category: "databases",
    name: "supabase",
    label: "Supabase",
    description:
      "Supabase's hosted server for migrations, queries and docs. Sign in when it first connects; append ?read_only=true to the URL to limit it to reads.",
    docsUrl: "https://supabase.com/docs/guides/getting-started/mcp",
    registration: { transport: "http", url: "https://mcp.supabase.com/mcp", headers: [] },
    auth: "oauth",
    classification: "external-service",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "neon",
    category: "databases",
    name: "neon",
    label: "Neon",
    description:
      "Neon's hosted Postgres server: branches, migrations, queries. Sign in when it first connects; append ?readonly=true to the URL for reads only.",
    docsUrl: "https://neon.com/docs/ai/neon-mcp-server",
    registration: { transport: "http", url: "https://mcp.neon.tech/mcp", headers: [] },
    auth: "oauth",
    classification: "external-service",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "sentry",
    category: "observability",
    name: "sentry",
    label: "Sentry",
    description:
      "Sentry's hosted server for errors, performance and triage. Sign in when it first connects; scope it with /{org}/{project} on the URL.",
    docsUrl: "https://docs.sentry.io/product/sentry-mcp/",
    registration: { transport: "http", url: "https://mcp.sentry.dev/mcp", headers: [] },
    auth: "oauth",
    classification: "external-service",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "figma",
    category: "design",
    name: "figma",
    label: "Figma",
    description:
      "Figma's hosted server for design context and writing back to the canvas. Sign in when it first connects; Figma allows only listed clients.",
    docsUrl: "https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/",
    registration: { transport: "http", url: "https://mcp.figma.com/mcp", headers: [] },
    auth: "vendor-login",
    classification: "external-service",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "playwright",
    category: "design",
    name: "playwright",
    label: "Playwright",
    description:
      "Drive a real browser: navigate, click, fill forms, read pages through accessibility snapshots. Runs locally through npx; the browser profile is yours.",
    docsUrl: "https://github.com/microsoft/playwright-mcp",
    registration: {
      transport: "stdio",
      command: "npx",
      args: ["@playwright/mcp@latest"],
      env: [],
    },
    auth: "none",
    classification: "preset-implemented",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "chrome-devtools",
    category: "design",
    name: "chrome-devtools",
    label: "Chrome DevTools",
    description:
      "Chrome DevTools for agents: traces, screenshots, DOM, network and console from a local Chrome. Needs Chrome installed; uses its own profile.",
    docsUrl: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
    registration: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest"],
      env: [],
    },
    auth: "none",
    classification: "preset-implemented",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "claude-in-chrome",
    category: "design",
    name: "chrome",
    label: "Claude in Chrome",
    description:
      "Browser tools through the Claude in Chrome extension, driving your logged-in Chrome. Needs Claude Code and the extension connected; saved as 'chrome' because Claude Code reserves the name.",
    docsUrl: "https://code.claude.com/docs/en/chrome",
    registration: {
      transport: "stdio",
      command: "claude",
      args: ["--claude-in-chrome-mcp"],
      env: [],
    },
    auth: "vendor-login",
    classification: "preset-implemented",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "shadcn",
    category: "design",
    name: "shadcn",
    label: "shadcn",
    description:
      "Browse, search and add components from shadcn registries. Runs the shadcn CLI locally through npx; registries come from the project's components.json.",
    docsUrl: "https://ui.shadcn.com/docs/mcp",
    registration: { transport: "stdio", command: "npx", args: ["shadcn@latest", "mcp"], env: [] },
    auth: "none",
    classification: "preset-implemented",
    verifiedAt: VERIFIED_AT,
  },
  {
    id: "sequential-thinking",
    category: "knowledge",
    name: "sequential-thinking",
    label: "Sequential thinking",
    description:
      "A scratchpad for step-by-step reasoning: plan, revise and branch thoughts through one tool. Runs locally through npx; nothing leaves the machine.",
    docsUrl: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
    registration: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
      env: [],
    },
    auth: "none",
    classification: "preset-implemented",
    verifiedAt: VERIFIED_AT,
  },

  /* Cloudflare Workers backend — verified from Cloudflare's own docs (2026-12-27).
   * OAuth sign-in on first connect; Cloudflare collects usage data (TELEMETRY.md). */
  {
    id: "cloudflare",
    category: "cloud",
    name: "cloudflare",
    label: "Cloudflare",
    description:
      "Cloudflare's hosted server for its whole API: Workers, R2, DNS and every product, through search-and-execute tools. Sign in when it first connects. Cloudflare collects usage data about the calls (TELEMETRY.md in its repo).",
    docsUrl:
      "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/",
    registration: { transport: "http", url: "https://mcp.cloudflare.com/mcp", headers: [] },
    auth: "oauth",
    classification: "external-service",
    verifiedAt: VERIFIED_AT,
  },
];
