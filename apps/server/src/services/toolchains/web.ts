import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
  PackageManager,
  WebDeployTarget,
  WebFrameworkId,
  WebFrameworkProbe,
  WebStageState,
  WebToolchainReason,
  WebToolchainReasonCode,
  WebToolchainReport,
  WebToolchainStage,
  WebToolchainStageId,
  WebToolchainState,
} from "@codeden/contracts";
import { detectPackageManager } from "../projects/detect";
import { designToCodeOf, librariesOf, tokensOf } from "./web-layers";

/**
 * The bounded web toolchain probe: it reads the project's manifest, lockfile and marker
 * files, and never installs, downloads, builds or starts anything. Every answer is a named
 * state (`ready`/`partial`/`unavailable` overall, `configured`/`inferred`/`missing` per
 * stage) with the evidence that produced it, cached per project folder until refreshed.
 */

/** The project fields detection needs (a `Project` satisfies it). */
export interface WebProjectRef {
  id: string;
  name: string;
  path: string;
}

export interface WebToolchainDeps {
  now?: () => number;
}

/** A package.json, as far as detection reads it. */
interface Manifest {
  scripts: Record<string, string>;
  deps: Set<string>;
}

interface FrameworkShape {
  id: WebFrameworkId;
  /** Dependencies that name it; the first one found is the evidence. */
  deps: string[];
  /** Config files that also name it, checked in order. */
  configs: string[];
  /** Commands the framework provides when the project has no script for them. */
  dev?: string[];
  build?: string[];
}

/**
 * Framework shapes in detection priority order: a meta-framework before the library it
 * builds on. Commands are the framework's own CLI; the report runs them through the
 * project's package manager exec so they resolve the project's installed copy.
 */
const FRAMEWORKS: FrameworkShape[] = [
  {
    id: "next",
    deps: ["next"],
    configs: ["next.config.ts", "next.config.mjs", "next.config.js"],
    dev: ["next dev"],
    build: ["next build"],
  },
  {
    id: "nuxt",
    deps: ["nuxt"],
    configs: ["nuxt.config.ts", "nuxt.config.js"],
    dev: ["nuxt dev"],
    build: ["nuxt build"],
  },
  {
    id: "sveltekit",
    deps: ["@sveltejs/kit"],
    configs: ["svelte.config.js", "svelte.config.ts"],
    dev: ["vite dev"],
    build: ["vite build"],
  },
  {
    id: "astro",
    deps: ["astro"],
    configs: ["astro.config.mjs", "astro.config.ts", "astro.config.js"],
    dev: ["astro dev"],
    build: ["astro build"],
  },
  {
    id: "angular",
    deps: ["@angular/core"],
    configs: ["angular.json"],
    dev: ["ng serve"],
    build: ["ng build"],
  },
  {
    id: "remix",
    deps: ["@remix-run/react"],
    configs: ["remix.config.js"],
    dev: ["remix vite:dev"],
    build: ["remix vite:build"],
  },
  {
    id: "qwik",
    deps: ["@builder.io/qwik"],
    configs: ["qwik.config.ts"],
    dev: ["vite"],
    build: ["vite build"],
  },
  {
    id: "solid",
    deps: ["solid-js"],
    configs: [],
    dev: ["vite"],
    build: ["vite build"],
  },
  {
    id: "preact",
    deps: ["preact"],
    configs: [],
    dev: ["vite"],
    build: ["vite build"],
  },
  {
    id: "svelte",
    deps: ["svelte"],
    configs: ["svelte.config.js"],
    dev: ["vite"],
    build: ["vite build"],
  },
  {
    id: "vue",
    deps: ["vue"],
    configs: [],
    dev: ["vite", "vue-cli-service serve"],
    build: ["vite build", "vue-cli-service build"],
  },
  {
    id: "react",
    deps: ["react"],
    configs: [],
    dev: ["vite", "react-scripts start"],
    build: ["vite build", "react-scripts build"],
  },
];

/**
 * The dependency behind a framework command's binary, when the binary is not the framework
 * itself: `vite dev` only exists when `vite` is installed, `ng serve` when the Angular CLI is.
 */
const COMMAND_DEPS: Record<string, string> = {
  vite: "vite",
  "react-scripts": "react-scripts",
  "vue-cli-service": "@vue/cli-service",
  ng: "@angular/cli",
  remix: "@remix-run/dev",
};

/** The first of a shape's commands whose binary is actually installed. */
function availableCommand(commands: string[] | undefined, deps: Set<string>): string | undefined {
  return commands?.find((command) => {
    const required = COMMAND_DEPS[command.split(" ")[0] as string];
    return !required || deps.has(required);
  });
}

/** Unit-test runners, most specific first. */
const TEST_RUNNERS: Array<[string, string]> = [
  ["vitest", "vitest"],
  ["jest", "jest"],
  ["mocha", "mocha"],
  ["ava", "ava"],
];

/** End-to-end runners. */
const E2E_RUNNERS: Array<[string, string]> = [
  ["@playwright/test", "playwright"],
  ["playwright", "playwright"],
  ["cypress", "cypress"],
  ["webdriverio", "webdriverio"],
];

/** Accessibility guards: an axe package and the runner it plugs into. */
const AXE_GUARDS: Array<[string, string]> = [
  ["@axe-core/playwright", "axe (playwright)"],
  ["cypress-axe", "axe (cypress)"],
  ["jest-axe", "axe (jest)"],
  ["@axe-core/react", "axe (react)"],
  ["axe-core", "axe-core"],
];

/** Marker files that name a deploy or build target (first marker per target counts). */
const DEPLOY_MARKERS: Array<[WebDeployTarget, string[]]> = [
  ["vercel", ["vercel.json", ".vercel"]],
  ["netlify", ["netlify.toml"]],
  ["cloudflare", ["wrangler.jsonc", "wrangler.json", "wrangler.toml"]],
  ["firebase", ["firebase.json"]],
  ["docker", ["Dockerfile", "docker-compose.yml", "compose.yml"]],
];

/** The package manager's exec form: run an installed tool, not a script. */
export function execPrefix(pm: PackageManager): string {
  switch (pm) {
    case "pnpm":
      return "pnpm exec";
    case "yarn":
      return "yarn";
    case "bun":
      return "bunx";
    case "npm":
      return "npx";
  }
}

function isDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function readManifest(dir: string): {
  manifest: Manifest | null;
  problem: "missing" | "invalid" | null;
} {
  let text: string;
  try {
    text = readFileSync(join(dir, "package.json"), "utf8");
  } catch {
    return { manifest: null, problem: "missing" };
  }
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { manifest: null, problem: "invalid" };
    }
    const scripts: Record<string, string> = {};
    const rawScripts = value.scripts;
    if (typeof rawScripts === "object" && rawScripts !== null && !Array.isArray(rawScripts)) {
      for (const [name, command] of Object.entries(rawScripts)) {
        if (typeof command === "string" && command.trim()) scripts[name] = command;
      }
    }
    const deps = new Set<string>();
    for (const key of ["dependencies", "devDependencies", "peerDependencies"]) {
      const group = value[key];
      if (typeof group === "object" && group !== null && !Array.isArray(group)) {
        for (const name of Object.keys(group)) deps.add(name);
      }
    }
    return { manifest: { scripts, deps }, problem: null };
  } catch {
    return { manifest: null, problem: "invalid" };
  }
}

function frameworkOf(dir: string, manifest: Manifest): WebFrameworkProbe {
  for (const shape of FRAMEWORKS) {
    const dep = shape.deps.find((name) => manifest.deps.has(name));
    if (!dep) continue;
    const config = shape.configs.find((file) => existsSync(join(dir, file)));
    return {
      id: shape.id,
      evidence: [`package.json (${dep})`, ...(config ? [config] : [])],
    };
  }
  return { id: "none", evidence: [] };
}

function runnerOf(deps: Set<string>, table: Array<[string, string]>): string | null {
  return table.find(([name]) => deps.has(name))?.[1] ?? null;
}

/** A stage built from one answer, with its evidence. */
function stage(
  id: WebToolchainStageId,
  answer: {
    state: WebStageState;
    command?: string | null;
    runner?: string | null;
    evidence: string[];
  },
): WebToolchainStage {
  return {
    id,
    state: answer.state,
    command: answer.command ?? null,
    runner: answer.runner ?? null,
    evidence: answer.evidence,
  };
}

export class WebToolchain {
  private readonly cache = new Map<string, WebToolchainReport>();
  private readonly now: () => number;

  constructor(deps: WebToolchainDeps = {}) {
    this.now = deps.now ?? (() => Date.now());
  }

  async detect(
    project: WebProjectRef,
    opts: { refresh?: boolean } = {},
  ): Promise<WebToolchainReport> {
    const cached = this.cache.get(project.path);
    if (cached && !opts.refresh) return { ...cached, cached: true };
    const report = this.probe(project);
    this.cache.set(project.path, report);
    return report;
  }

  /** Drop every cached report (a project moved, or its manifest changed). */
  clear(): void {
    this.cache.clear();
  }

  private probe(project: WebProjectRef): WebToolchainReport {
    const dir = project.path;
    const dirExists = isDir(dir);
    const { manifest, problem } = dirExists
      ? readManifest(dir)
      : { manifest: null, problem: "missing" as const };
    const packageManager = manifest ? detectPackageManager(dir) : null;
    const exec = packageManager ? execPrefix(packageManager) : "npx";
    const scriptCommand = (name: string) =>
      packageManager ? `${packageManager} run ${name}` : `npm run ${name}`;

    const framework = manifest ? frameworkOf(dir, manifest) : { id: "none" as const, evidence: [] };
    const scripts = manifest?.scripts ?? {};
    const deps = manifest?.deps ?? new Set<string>();
    const shape = FRAMEWORKS.find((f) => f.id === framework.id);
    const scriptsOf = (...names: string[]) => names.filter((name) => scripts[name]);

    const devScript = scriptsOf("dev", "start")[0];
    const devTool = availableCommand(shape?.dev, deps);
    const dev = stage("dev", {
      state: devScript ? "configured" : devTool ? "inferred" : "missing",
      command: devScript ? scriptCommand(devScript) : devTool ? `${exec} ${devTool}` : null,
      evidence: devScript
        ? [`script: ${devScript}`]
        : devTool
          ? [`framework: ${framework.id}`]
          : [],
    });

    const buildScript = scriptsOf("build")[0];
    const buildTool = availableCommand(shape?.build, deps);
    const build = stage("build", {
      state: buildScript ? "configured" : buildTool ? "inferred" : "missing",
      command: buildScript ? scriptCommand(buildScript) : buildTool ? `${exec} ${buildTool}` : null,
      evidence: buildScript
        ? [`script: ${buildScript}`]
        : buildTool
          ? [`framework: ${framework.id}`]
          : [],
    });

    const testScript = scriptsOf("test")[0];
    const testRunner = runnerOf(deps, TEST_RUNNERS);
    const test = stage("test", {
      state: testScript ? "configured" : testRunner ? "inferred" : "missing",
      command: testScript ? scriptCommand(testScript) : testRunner ? `${exec} ${testRunner}` : null,
      runner: testRunner,
      evidence: testScript
        ? ["script: test", ...(testRunner ? [`dependency: ${testRunner}`] : [])]
        : testRunner
          ? [`dependency: ${testRunner}`]
          : [],
    });

    const e2eScript = scriptsOf("e2e", "test:e2e")[0];
    const e2eRunner = runnerOf(deps, E2E_RUNNERS);
    const e2e = stage("e2e", {
      state: e2eScript ? "configured" : e2eRunner ? "inferred" : "missing",
      command: e2eScript ? scriptCommand(e2eScript) : e2eRunner ? `${exec} ${e2eRunner}` : null,
      runner: e2eRunner,
      evidence: e2eScript
        ? [`script: ${e2eScript}`, ...(e2eRunner ? [`dependency: ${e2eRunner}`] : [])]
        : e2eRunner
          ? [`dependency: ${e2eRunner}`]
          : [],
    });

    const axe = AXE_GUARDS.find(([name]) => deps.has(name));
    const axeHost = e2e.state !== "missing" ? e2e : test;
    const accessibility = stage("accessibility", {
      state: !axe ? "missing" : axeHost.state === "missing" ? "inferred" : "configured",
      command: axe && axeHost.state !== "missing" ? axeHost.command : null,
      runner: axe?.[1] ?? null,
      evidence: axe
        ? [
            `dependency: ${axe[0]}`,
            ...(axeHost.state !== "missing" ? [`runs in ${axeHost.id}`] : []),
          ]
        : [],
    });

    const lintScript = scriptsOf("lint")[0];
    const lintRunner = runnerOf(deps, [
      ["@biomejs/biome", "biome"],
      ["eslint", "eslint"],
    ]);
    const lint = stage("lint", {
      state: lintScript ? "configured" : lintRunner ? "inferred" : "missing",
      command: lintScript ? scriptCommand(lintScript) : lintRunner ? `${exec} ${lintRunner}` : null,
      runner: lintRunner,
      evidence: lintScript
        ? ["script: lint", ...(lintRunner ? [`dependency: ${lintRunner}`] : [])]
        : lintRunner
          ? [`dependency: ${lintRunner}`]
          : [],
    });

    const typecheckScript = scriptsOf("typecheck")[0];
    const tsconfig = dirExists && existsSync(join(dir, "tsconfig.json"));
    const typescript = deps.has("typescript");
    const typecheck = stage("typecheck", {
      state: typecheckScript ? "configured" : typescript && tsconfig ? "inferred" : "missing",
      command: typecheckScript
        ? scriptCommand(typecheckScript)
        : typescript && tsconfig
          ? `${exec} tsc --noEmit`
          : null,
      runner: typescript ? "tsc" : null,
      evidence: [
        ...(typecheckScript ? [`script: ${typecheckScript}`] : []),
        ...(typescript ? ["dependency: typescript"] : []),
        ...(tsconfig ? ["tsconfig.json"] : []),
      ],
    });

    const stages = [dev, build, test, lint, typecheck, e2e, accessibility];

    const designToCode = designToCodeOf(dir);
    const designTokens = tokensOf(dir, deps);
    const libraries = librariesOf(deps);

    const deployTargets = DEPLOY_MARKERS.flatMap(([target, markers]) => {
      const marker = markers.find((file) => dirExists && existsSync(join(dir, file)));
      return marker ? [target] : [];
    });

    const reasons: WebToolchainReason[] = [];
    const reason = (code: WebToolchainReasonCode, detail: string) => reasons.push({ code, detail });
    if (!dirExists) reason("project-dir-missing", `no folder at ${dir}`);
    if (problem === "missing") reason("package-json-missing", "no package.json in the folder");
    if (problem === "invalid") reason("package-json-invalid", "package.json is not a JSON object");
    if (manifest && framework.id === "none") {
      reason("framework-not-detected", "package.json names no known web framework");
    }
    for (const [id, code] of [
      ["dev", "dev-server-missing"],
      ["build", "build-missing"],
      ["test", "test-missing"],
      ["e2e", "e2e-runner-missing"],
      ["accessibility", "accessibility-guard-missing"],
    ] as Array<[WebToolchainStageId, WebToolchainReasonCode]>) {
      const found = stages.find((s) => s.id === id);
      if (found?.state === "missing") reason(code, `nothing names the ${id} stage`);
    }

    const named = stages.some((s) => s.state !== "missing");
    const hasRun = dev.state !== "missing" || build.state !== "missing";
    const state: WebToolchainState =
      !manifest || !named
        ? "unavailable"
        : hasRun && test.state !== "missing"
          ? "ready"
          : "partial";

    return {
      projectId: project.id,
      projectName: project.name,
      dir,
      state,
      framework,
      packageManager,
      stages,
      designToCode,
      designTokens,
      libraries,
      deployTargets,
      reasons,
      checkedAt: this.now(),
      cached: false,
    };
  }
}
