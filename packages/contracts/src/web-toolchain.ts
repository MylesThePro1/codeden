import { z } from "zod";
import { PackageManager } from "./api";

/**
 * A web framework family named from a project's dependencies and config files.
 *
 * The order is the detection priority, because frameworks nest: a Next.js app also depends
 * on React, a SvelteKit app on Svelte, a Nuxt app on Vue. Detection reports the first match,
 * so a meta-framework always wins over the library it builds on. `none` means the folder has
 * a `package.json` but names no known framework (a plain Vite site, or a Node script that is
 * not a web app at all).
 */
export const WebFrameworkId = z.enum([
  "next",
  "nuxt",
  "sveltekit",
  "astro",
  "angular",
  "remix",
  "qwik",
  "solid",
  "preact",
  "svelte",
  "vue",
  "react",
  "none",
]);
export type WebFrameworkId = z.infer<typeof WebFrameworkId>;

/** The pipeline stages a web project is detected on (the toolchain matrix's rows). */
export const WebToolchainStageId = z.enum([
  "dev",
  "build",
  "test",
  "lint",
  "typecheck",
  "e2e",
  "accessibility",
]);
export type WebToolchainStageId = z.infer<typeof WebToolchainStageId>;

/**
 * What a stage has:
 * - `configured`: the project names it itself, in a `package.json` script;
 * - `inferred`: no script, but the framework or a detected tool provides the command;
 * - `missing`: nothing names it.
 */
export const WebStageState = z.enum(["configured", "inferred", "missing"]);
export type WebStageState = z.infer<typeof WebStageState>;

/** One stage: its state, the command it would run and what named it. */
export const WebToolchainStage = z.object({
  id: WebToolchainStageId,
  state: WebStageState,
  /**
   * The shell command the stage would run, or null when missing. A script reads
   * `<package manager> run <name>`; an inferred command goes through the package manager's
   * exec (`pnpm exec`, `npx`, `yarn`, `bunx`), so it runs the project's own installed tool.
   */
  command: z.string().nullable(),
  /** The tool the stage is detected to use (`vitest`, `playwright`, `axe`, ...), or null. */
  runner: z.string().nullable(),
  /** Where the answer came from: script names, dependency names, config files. */
  evidence: z.array(z.string().min(1)),
});
export type WebToolchainStage = z.infer<typeof WebToolchainStage>;

/**
 * The combined verdict of a web toolchain probe:
 * - `ready`: a package.json, a way to run the app (dev or build) and a test stage;
 * - `partial`: a package.json, but one of those is missing (or only framework shapes exist);
 * - `unavailable`: no package.json (or an unreadable one), or not one stage is named.
 */
export const WebToolchainState = z.enum(["ready", "partial", "unavailable"]);
export type WebToolchainState = z.infer<typeof WebToolchainState>;

/**
 * A named finding behind a report, with a human detail. Codes are stable so the UI and
 * tests can switch on them; details carry script names and paths.
 */
export const WebToolchainReasonCode = z.enum([
  "project-dir-missing",
  "package-json-missing",
  "package-json-invalid",
  "framework-not-detected",
  "dev-server-missing",
  "build-missing",
  "test-missing",
  "e2e-runner-missing",
  "accessibility-guard-missing",
]);
export type WebToolchainReasonCode = z.infer<typeof WebToolchainReasonCode>;

export const WebToolchainReason = z.object({
  code: WebToolchainReasonCode,
  /** One line, e.g. `no test script and no test runner dependency`. */
  detail: z.string().min(1).max(500),
});
export type WebToolchainReason = z.infer<typeof WebToolchainReason>;

/** The framework detection: the family and the markers that named it. */
export const WebFrameworkProbe = z.object({
  id: WebFrameworkId,
  /** Marker files and dependency names found, e.g. `package.json (next)`, `next.config.ts`. */
  evidence: z.array(z.string().min(1)),
});
export type WebFrameworkProbe = z.infer<typeof WebFrameworkProbe>;

/**
 * A deploy or build target named by a marker file in the project. Detection only names what
 * it sees; deploying is a user-run command, never something CodeDen does on its own.
 */
export const WebDeployTarget = z.enum(["vercel", "netlify", "cloudflare", "firebase", "docker"]);
export type WebDeployTarget = z.infer<typeof WebDeployTarget>;

/** The front-end library layers detected from a project's manifest. */
export const WebLibraryCategory = z.enum([
  "animation",
  "3d",
  "charts",
  "forms",
  "typography",
  "icons",
  "images",
  "state",
  "data",
]);
export type WebLibraryCategory = z.infer<typeof WebLibraryCategory>;

/** One library found in a layer, with the manifest entry that named it. */
export const WebLibraryProbe = z.object({
  category: WebLibraryCategory,
  /** Package name found, e.g. `motion`, `three`, `recharts`. */
  name: z.string().min(1),
  evidence: z.array(z.string().min(1)).min(1),
});
export type WebLibraryProbe = z.infer<typeof WebLibraryProbe>;

/** Design-to-code tools this slice can name. */
export const DesignToCodeTool = z.enum(["figma"]);
export type DesignToCodeTool = z.infer<typeof DesignToCodeTool>;

/**
 * - `configured`: the project's `.mcp.json` registers the tool's MCP server;
 * - `not-configured`: nothing registers it there, and `reason` names what was looked for.
 */
export const DesignToCodeState = z.enum(["configured", "not-configured"]);
export type DesignToCodeState = z.infer<typeof DesignToCodeState>;

export const DesignToCodeReasonCode = z.enum([
  "mcp-config-missing",
  "mcp-config-invalid",
  "figma-server-missing",
  "figma-server-not-http",
]);
export type DesignToCodeReasonCode = z.infer<typeof DesignToCodeReasonCode>;

/**
 * Whether the project is wired to a design-to-code MCP server. Detection reads the project's
 * `.mcp.json` only (user-scope servers in `~/.claude.json` are not probed); CodeDen never
 * handles the tool's login - the MCP client signs in, and tokens stay in its own config.
 */
export const DesignToCodeProbe = z.object({
  tool: DesignToCodeTool,
  state: DesignToCodeState,
  reason: DesignToCodeReasonCode.nullable(),
  /** What was found, e.g. `.mcp.json (figma: http https://mcp.figma.com/mcp)`. */
  evidence: z.array(z.string().min(1)),
  /** Whether a Code Connect config (`figma.config.json`) is in the project. */
  codeConnect: z.boolean(),
});
export type DesignToCodeProbe = z.infer<typeof DesignToCodeProbe>;

/**
 * - `none`: no DTCG token source;
 * - `authored`: DTCG JSON tokens are in the project;
 * - `build`: tokens plus Style Dictionary, so a build step can generate CSS variables,
 *   Tailwind themes and native outputs.
 */
export const DesignTokensState = z.enum(["none", "authored", "build"]);
export type DesignTokensState = z.infer<typeof DesignTokensState>;

/** The design-token source a project has, and whether a generator is installed. */
export const DesignTokensProbe = z.object({
  state: DesignTokensState,
  /** DTCG token files found, relative to the project folder (bounded scan). */
  files: z.array(z.string()),
  styleDictionary: z.boolean(),
  evidence: z.array(z.string()),
});
export type DesignTokensProbe = z.infer<typeof DesignTokensProbe>;

/** Deepest object nesting `isDtcgTokens` walks before giving up. */
const DTCG_MAX_DEPTH = 8;

/**
 * Whether a parsed JSON value looks like a DTCG token tree: some object in it carries
 * `$value` (a token) or `$type` (a typed group). Bounded by depth, so a huge document
 * costs no more than `DTCG_MAX_DEPTH` levels of walking.
 */
export function isDtcgTokens(value: unknown, depth = 0): boolean {
  if (depth > DTCG_MAX_DEPTH || typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.some((entry) => isDtcgTokens(entry, depth + 1));
  const record = value as Record<string, unknown>;
  if ("$value" in record || "$type" in record) return true;
  return Object.values(record).some((entry) => isDtcgTokens(entry, depth + 1));
}

/**
 * One project's web toolchain report: the named overall state, the framework and package
 * manager it found, one row per pipeline stage, the design-to-code and design-token probes,
 * the front-end library layers, deploy markers and the reasons behind the verdict. Probes
 * read files only - no installs, downloads, builds or dev servers - and the report is cached
 * per project folder until refreshed.
 */
export const WebToolchainReport = z.object({
  projectId: z.string(),
  projectName: z.string(),
  /** The project folder that was probed. */
  dir: z.string(),
  state: WebToolchainState,
  framework: WebFrameworkProbe,
  packageManager: PackageManager.nullable(),
  /** One entry per stage id, in `WebToolchainStageId` order. */
  stages: z.array(WebToolchainStage),
  designToCode: DesignToCodeProbe,
  designTokens: DesignTokensProbe,
  /** Libraries found per layer, in `WebLibraryCategory` order. */
  libraries: z.array(WebLibraryProbe),
  deployTargets: z.array(WebDeployTarget),
  reasons: z.array(WebToolchainReason),
  /** When the probes last ran (epoch ms). */
  checkedAt: z.int(),
  /** Whether this answer came from the cache rather than fresh probes. */
  cached: z.boolean(),
});
export type WebToolchainReport = z.infer<typeof WebToolchainReport>;

/** `GET /api/toolchain/web`: one report per project (or the one asked for). */
export const WebToolchainResponse = z.object({
  reports: z.array(WebToolchainReport),
});
export type WebToolchainResponse = z.infer<typeof WebToolchainResponse>;
