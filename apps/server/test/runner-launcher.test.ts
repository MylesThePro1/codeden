import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultRunnerLaunch,
  runnerBundleOrigin,
  runnerLaunchProblem,
} from "../src/runner/launcher";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "codeden-runner-launch-"));
  dirs.push(dir);
  return dir;
}

function write(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the runner bundle lookup", () => {
  it("uses runner.js next to the server code in an installed package", () => {
    const here = join(tempDir(), "node_modules", "codeden", "dist");
    write(join(here, "runner.js"));
    expect(runnerBundleOrigin(here)).toBe("package");
    expect(defaultRunnerLaunch([], here)?.args[0]).toBe(join(here, "runner.js"));
  });

  it("never treats an installed package as a checkout", () => {
    const root = tempDir();
    write(join(root, "pnpm-workspace.yaml"));
    write(join(root, "apps", "runner", "src", "main.ts"));
    const here = join(root, "node_modules", "codeden", "dist");
    expect(defaultRunnerLaunch([], here)).toBeUndefined();
    expect(runnerLaunchProblem(here)).toContain("installed codeden package");
  });

  it("finds the bundle in a packaged desktop app, mine.N builds included", () => {
    const here = join(tempDir(), "CodeDen.app", "Contents", "Resources", "app", "dist");
    write(join(here, "runner.js"));
    expect(runnerBundleOrigin(here)).toBe("desktop");
    expect(defaultRunnerLaunch([], here)?.args[0]).toBe(join(here, "runner.js"));
  });

  it("reports a desktop app without its bundle instead of searching outside it", () => {
    const root = tempDir();
    write(join(root, "pnpm-workspace.yaml"));
    write(join(root, "apps", "runner", "src", "main.ts"));
    const here = join(root, "resources", "app", "dist");
    expect(defaultRunnerLaunch([], here)).toBeUndefined();
    expect(runnerLaunchProblem(here)).toContain("desktop app");
  });

  it("runs the source only from a checkout, and prefers its bundle", () => {
    const root = tempDir();
    write(join(root, "pnpm-workspace.yaml"));
    write(join(root, "apps", "runner", "src", "main.ts"));
    const here = join(root, "apps", "server", "src", "runner");
    expect(runnerBundleOrigin(here)).toBe("checkout");
    const fromSource = defaultRunnerLaunch(["--fake"], here);
    expect(fromSource?.args).toContain(join(root, "apps", "runner", "src", "main.ts"));
    expect(fromSource?.args).toContain("--fake");

    write(join(here, "runner.js"));
    expect(defaultRunnerLaunch([], here)?.args[0]).toBe(join(here, "runner.js"));
  });

  it("says nothing was found when the location is unknown", () => {
    const here = tempDir();
    expect(runnerBundleOrigin(here)).toBe("unknown");
    expect(runnerLaunchProblem(here)).toContain("no runner bundle");
  });
});
