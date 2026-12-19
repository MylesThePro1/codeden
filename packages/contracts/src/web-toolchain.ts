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

/**
 * One project's web toolchain report: the named overall state, the framework and package
 * manager it found, one row per pipeline stage, deploy markers and the reasons behind the
 * verdict. Probes read files only - no installs, downloads, builds or dev servers - and the
 * report is cached per project folder until refreshed.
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
