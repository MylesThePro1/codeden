import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checksOf, parseProjectConfig } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyStarterSnippet,
  detectProjectType,
  projectTypeChecksWarning,
  projectTypeSuggestion,
  starterProjectConfig,
} from "../src/services/projects/project-type";
import { removeTree } from "./support/remove-tree";

/** Marker-only fixture trees (no real builds), #103. */
let dir: string;

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(dir, "case-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

const PKG = (scripts: Record<string, string>, extra: object = {}) =>
  JSON.stringify({ name: "app", scripts, ...extra });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-project-type-"));
});

afterEach(async () => {
  await removeTree(dir);
});

describe("detectProjectType", () => {
  it("classifies each type from its markers, naming the evidence", () => {
    expect(
      detectProjectType(
        tree({ "build.gradle.kts": "", gradlew: "", "src/main/resources/paper-plugin.yml": "" }),
      ),
    ).toMatchObject({
      type: "minecraft-paper",
      evidence: ["src/main/resources/paper-plugin.yml", "build.gradle.kts"],
    });
    expect(detectProjectType(tree({ "pom.xml": "", "plugin.yml": "" }))).toMatchObject({
      type: "minecraft-paper",
    });
    expect(detectProjectType(tree({ "fabric.mod.json": "{}" }))).toMatchObject({
      type: "minecraft-mod",
      evidence: ["fabric.mod.json"],
    });
    expect(
      detectProjectType(tree({ "src/main/resources/META-INF/neoforge.mods.toml": "" })),
    ).toMatchObject({ type: "minecraft-mod" });
    expect(detectProjectType(tree({ "electron-builder.yml": "" }))).toMatchObject({
      type: "launcher",
      evidence: ["electron-builder.yml"],
    });
    expect(detectProjectType(tree({ "src-tauri/tauri.conf.json": "{}" }))).toMatchObject({
      type: "launcher",
    });
    expect(
      detectProjectType(
        tree({ "package.json": PKG({ dev: "vite" }, { devDependencies: { electron: "^1" } }) }),
      ),
    ).toMatchObject({ type: "launcher", evidence: ["package.json (electron)"] });
    expect(detectProjectType(tree({ "package.json": PKG({ test: "vitest" }) }))).toMatchObject({
      type: "web",
      evidence: ["package.json"],
    });
  });

  it("resolves ambiguity: plugin marker beats bare web, launcher beats web, mod beats paper", () => {
    const paperAndWeb = tree({
      "build.gradle": "",
      "paper-plugin.yml": "",
      "package.json": PKG({ dev: "vite", test: "vitest" }),
    });
    expect(detectProjectType(paperAndWeb)?.type).toBe("minecraft-paper");
    const launcherAndWeb = tree({
      "electron-builder.yml": "",
      "package.json": PKG({ dev: "vite", test: "vitest" }),
    });
    expect(detectProjectType(launcherAndWeb)?.type).toBe("launcher");
    const modAndPaper = tree({
      "build.gradle": "",
      "fabric.mod.json": "{}",
      "paper-plugin.yml": "",
    });
    expect(detectProjectType(modAndPaper)?.type).toBe("minecraft-mod");
  });

  it("returns null with no markers, and for a bare package.json without dev/test", () => {
    expect(detectProjectType(tree({}))).toBeNull();
    expect(detectProjectType(tree({ "README.md": "hi" }))).toBeNull();
    expect(detectProjectType(tree({ "package.json": PKG({ build: "tsc" }) }))).toBeNull();
    // A plugin marker without a JVM build file is not enough.
    expect(detectProjectType(tree({ "plugin.yml": "" }))).toBeNull();
  });
});

describe("starterProjectConfig templates (#103)", () => {
  it("gives Paper compileJava+test, mod test+check, both capped at 1 build", () => {
    const paper = tree({ "build.gradle.kts": "", gradlew: "", "paper-plugin.yml": "" });
    const paperDetected = detectProjectType(paper);
    if (!paperDetected) throw new Error("paper not detected");
    expect(starterProjectConfig(paper, paperDetected)).toMatchObject({
      checks: ["./gradlew compileJava", "./gradlew test"],
      maxConcurrentBuilds: 1,
    });

    const mod = tree({ "build.gradle": "", gradlew: "", "fabric.mod.json": "{}" });
    const modDetected = detectProjectType(mod);
    if (!modDetected) throw new Error("mod not detected");
    expect(starterProjectConfig(mod, modDetected)).toMatchObject({
      checks: ["./gradlew test", "./gradlew check"],
      maxConcurrentBuilds: 1,
    });
  });

  it("gives launcher typecheck+test+package smoke, and web its script checks, per lockfile pm", () => {
    const launcher = tree({
      "electron-builder.yml": "",
      "pnpm-lock.yaml": "",
      "package.json": PKG({ dev: "vite", typecheck: "tsc", test: "vitest" }),
    });
    const launcherDetected = detectProjectType(launcher);
    if (!launcherDetected) throw new Error("launcher not detected");
    expect(starterProjectConfig(launcher, launcherDetected)).toMatchObject({
      setup: ["pnpm install"],
      devServer: "pnpm run dev",
      checks: [
        "pnpm run typecheck",
        "pnpm test",
        "pnpm run package # TODO: replace with your package smoke command",
      ],
    });

    const web = tree({
      "package.json": PKG({ dev: "vite", typecheck: "tsc", test: "vitest", build: "vite build" }),
      "package-lock.json": "",
    });
    const webDetected = detectProjectType(web);
    if (!webDetected) throw new Error("web not detected");
    expect(starterProjectConfig(web, webDetected)).toMatchObject({
      setup: ["npm install"],
      devServer: "npm run dev",
      checks: ["npm run typecheck", "npm test", "npm run build"],
    });
  });

  it("every template round-trips parseProjectConfig with no problems", () => {
    const cases: Array<Record<string, string>> = [
      { "build.gradle": "", "paper-plugin.yml": "" },
      { "fabric.mod.json": "{}", "build.gradle": "" },
      { "electron-builder.yml": "", "package.json": PKG({ dev: "x" }) },
      { "package.json": PKG({ test: "vitest" }) },
    ];
    for (const files of cases) {
      const root = tree(files);
      const detected = detectProjectType(root);
      if (!detected) throw new Error("not detected");
      const { config, problems } = parseProjectConfig(
        JSON.stringify(starterProjectConfig(root, detected)),
      );
      expect(problems).toEqual([]);
      expect(config?.checks.length).toBeGreaterThan(0);
    }
  });

  it("accepts the #104 Minecraft smoke check shape beside a template's command checks", () => {
    const root = tree({ "build.gradle": "", "paper-plugin.yml": "" });
    const detected = detectProjectType(root);
    if (!detected) throw new Error("not detected");
    const starter = starterProjectConfig(root, detected);
    const smoke = {
      minecraft: { preset: "paper", jar: "server/paper.jar", eula: true, expectLog: ["Done ("] },
      timeoutSec: 900,
    };
    const { config, problems } = parseProjectConfig(
      JSON.stringify({ ...starter, checks: [...(starter.checks as string[]), smoke] }),
    );
    expect(problems).toEqual([]);
    expect(checksOf(config).at(-1)).toMatchObject({ minecraft: { eula: true } });
  });
});

describe("suggestion gating", () => {
  it("offers a suggestion only for a detected type with no checks yet", () => {
    const root = tree({ "build.gradle": "", "paper-plugin.yml": "" });
    expect(projectTypeSuggestion(root)).toMatchObject({ type: "minecraft-paper" });

    mkdirSync(join(root, ".codeden"), { recursive: true });
    writeFileSync(
      join(root, ".codeden", "project.json"),
      JSON.stringify({ checks: ["make test"] }),
    );
    expect(projectTypeSuggestion(root)).toBeNull();

    // A broken file is a problem to show, not something to scaffold over.
    writeFileSync(join(root, ".codeden", "project.json"), "{ checks: [] }");
    expect(projectTypeSuggestion(root)).toBeNull();
  });

  it("never suggests for a folder with no markers", () => {
    expect(projectTypeSuggestion(tree({ "README.md": "hi" }))).toBeNull();
  });

  it("doctor warns on detected-type-without-checks and stays silent otherwise", () => {
    const root = tree({ "build.gradle": "", "paper-plugin.yml": "" });
    expect(projectTypeChecksWarning(root)).toContain("Paper plugin");
    expect(projectTypeChecksWarning(root)).toContain("paper-plugin.yml");
    expect(projectTypeChecksWarning(tree({ "README.md": "hi" }))).toBeNull();
    mkdirSync(join(root, ".codeden"), { recursive: true });
    writeFileSync(
      join(root, ".codeden", "project.json"),
      JSON.stringify({ checks: ["make test"] }),
    );
    expect(projectTypeChecksWarning(root)).toBeNull();

    // Checks in a file CodeDen can't use never run: still a warning, naming why.
    writeFileSync(join(root, ".codeden", "project.json"), JSON.stringify({ checks: "nope" }));
    expect(projectTypeChecksWarning(root)).toContain("can't be used");
  });
});

describe("applyStarterSnippet", () => {
  const file = (root: string) => join(root, ".codeden", "project.json");
  const SNIPPET = JSON.stringify({
    setup: ["./gradlew --version"],
    checks: ["./gradlew test"],
    maxConcurrentBuilds: 1,
  });

  it("creates .codeden/project.json verbatim when missing, and is idempotent", () => {
    const root = tree({ "build.gradle": "", "paper-plugin.yml": "" });
    const config = applyStarterSnippet(root, SNIPPET);
    expect(checksOf(config)).toEqual([{ command: "./gradlew test" }]);
    const once = readFileSync(file(root), "utf8");
    expect(parseProjectConfig(once).problems).toEqual([]);
    applyStarterSnippet(root, SNIPPET);
    expect(readFileSync(file(root), "utf8")).toBe(once);
  });

  it("keeps existing keys verbatim and fills only what is missing", () => {
    const root = tree({ "build.gradle": "", "paper-plugin.yml": "" });
    mkdirSync(join(root, ".codeden"), { recursive: true });
    writeFileSync(file(root), JSON.stringify({ setup: ["my setup"], defaultProvider: "claude" }));
    const config = applyStarterSnippet(root, SNIPPET);
    expect(config.setup).toEqual(["my setup"]);
    expect(config.defaultProvider).toBe("claude");
    expect(checksOf(config)).toEqual([{ command: "./gradlew test" }]);
  });

  it("refuses to overwrite existing checks without replaceChecks, and replaces with it", () => {
    const root = tree({ "build.gradle": "", "paper-plugin.yml": "" });
    mkdirSync(join(root, ".codeden"), { recursive: true });
    const before = JSON.stringify({ checks: ["make test"] });
    writeFileSync(file(root), before);
    expect(() => applyStarterSnippet(root, SNIPPET)).toThrow(
      expect.objectContaining({ code: "project_checks_exist" }),
    );
    expect(readFileSync(file(root), "utf8")).toBe(before);

    const config = applyStarterSnippet(root, SNIPPET, { replaceChecks: true });
    expect(checksOf(config)).toEqual([{ command: "./gradlew test" }]);
  });

  it("refuses an invalid snippet and an invalid existing file, writing nothing", () => {
    const root = tree({ "build.gradle": "", "paper-plugin.yml": "" });
    expect(() => applyStarterSnippet(root, "{ checks: [] }")).toThrow(
      expect.objectContaining({ code: "invalid_project_type_snippet" }),
    );
    expect(() => applyStarterSnippet(root, JSON.stringify({ checks: "nope" }))).toThrow(
      expect.objectContaining({ code: "invalid_project_type_snippet" }),
    );

    mkdirSync(join(root, ".codeden"), { recursive: true });
    writeFileSync(file(root), "{ broken");
    expect(() => applyStarterSnippet(root, SNIPPET)).toThrow(
      expect.objectContaining({ code: "project_config_invalid" }),
    );
    expect(readFileSync(file(root), "utf8")).toBe("{ broken");
  });
});
