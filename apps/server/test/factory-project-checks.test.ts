import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkLabel } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { BuildLanes } from "../src/services/sessions/build-lanes";
import {
  MachinePressureMonitor,
  type MachinePressureReading,
} from "../src/services/sessions/machine-pressure";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * The project's own checks in the factory's merge gate (#105, `FactoryTuning.projectChecks`):
 * frozen from the main checkout when the builder starts, run through check.run, and shown on
 * the Tests merge check with a failing command named.
 */

let env: FactoryEnv;
afterEach(() => env?.close());

const { item, tick, enable, verifying, review, backlogItem, openPr } = factorySteps(() => env);

/** Write the project's `.codeden/project.json` in its main checkout. */
function projectJson(body: Record<string, unknown>): void {
  mkdirSync(join(env.project.path, ".codeden"), { recursive: true });
  writeFileSync(join(env.project.path, ".codeden", "project.json"), JSON.stringify(body));
}

async function start(
  opts: { mode?: "off" | "in-addition" | "instead"; audit?: string; checks?: unknown[] } = {},
): Promise<void> {
  env = createFactoryEnv();
  projectJson({ ...(opts.checks ? { checks: opts.checks } : {}) });
  await enable("software_factory", {
    tuning: {
      projectChecks: opts.mode ?? "off",
      ...(opts.audit ? { auditCommand: opts.audit } : {}),
    },
  });
}

/** The item's Tests merge check, once the gate recorded one. */
const testsCheck = (id: string) => item(id).checks.find((c) => c.name === "tests");

const pass = (output = "ok") => ({
  exitCode: 0,
  timedOut: false,
  cancelled: false,
  durationMs: 1200,
  output,
  truncated: false,
});

/** Wait for `check` (a background check run finishes outside the tick). */
async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("project checks in the merge gate (#105)", () => {
  it("is byte-identical to today when off: no checks run, the audit does", async () => {
    await start({ audit: "pnpm audit --prod", checks: ["pnpm test"] });
    const { id } = await verifying();
    review(id);
    await tick();
    expect(env.checkRuns).toEqual([]);
    expect(item(id).projectChecks).toEqual([]);
    expect(env.execs.map((e) => [e.command, ...e.args])).toContainEqual([
      "pnpm",
      "audit",
      "--prod",
    ]);
    expect(["watching", "merged"]).toContain(item(id).stage);
  });

  it("instead: runs the project's checks and merges when they pass, no audit", async () => {
    await start({
      mode: "instead",
      audit: "pnpm audit --prod",
      checks: ["pnpm typecheck", "pnpm test"],
    });
    const { id } = await verifying();
    review(id);
    await tick();
    await until(() => env.checkRuns.length === 2);
    await tick();
    expect(env.checkRuns.map(checkLabel)).toEqual(["pnpm typecheck", "pnpm test"]);
    expect(env.execs).toEqual([]);
    expect(testsCheck(id)).toMatchObject({ state: "pass" });
    expect(testsCheck(id)?.detail).toContain("Project checks passed (2)");
    expect(["watching", "merged"]).toContain(item(id).stage);
  });

  it("instead: fails the Tests check naming the failing command", async () => {
    await start({ mode: "instead", checks: ["pnpm typecheck", "pnpm test"] });
    env.checkScript.set("pnpm test", [{ ...pass(), exitCode: 2, output: "2 tests failed" }]);
    const { id } = await verifying();
    review(id);
    await tick();
    await until(() => env.checkRuns.length === 2);
    await tick();
    expect(testsCheck(id)).toMatchObject({ state: "fail" });
    expect(testsCheck(id)?.detail).toContain("`pnpm test`");
    expect(testsCheck(id)?.detail).toContain("exit 2");
    expect(testsCheck(id)?.detail).toContain("2 tests failed");
  });

  it("in-addition: runs both the audit and the project's checks", async () => {
    await start({
      mode: "in-addition",
      audit: "pnpm audit --prod",
      checks: ["pnpm test"],
    });
    const { id } = await verifying();
    review(id);
    await tick();
    await until(() => env.checkRuns.length === 1);
    await tick();
    expect(env.execs.map((e) => [e.command, ...e.args])).toContainEqual([
      "pnpm",
      "audit",
      "--prod",
    ]);
    expect(env.checkRuns.map(checkLabel)).toEqual(["pnpm test"]);
    expect(["watching", "merged"]).toContain(item(id).stage);
  });

  it("runs the checks frozen from the main checkout even when the PR edits project.json", async () => {
    await start({ mode: "instead", checks: ["pnpm test"] });
    const created = backlogItem();
    await tick();
    // The pull request's branch rewrites its own project.json to a trivially passing check.
    const builder = item(created.id).builderSessionId as string;
    const worktree = env.repo.get(builder).worktreePath as string;
    mkdirSync(join(worktree, ".codeden"), { recursive: true });
    writeFileSync(join(worktree, ".codeden", "project.json"), JSON.stringify({ checks: ["true"] }));
    await openPr(created.id);
    await tick();
    await until(() => env.checkRuns.length === 1);
    expect(env.checkRuns.map(checkLabel)).toEqual(["pnpm test"]);
  });

  it("says the project checks are not configured instead of passing silently", async () => {
    await start({ mode: "instead" });
    const { id } = await verifying();
    review(id);
    await tick();
    expect(testsCheck(id)).toMatchObject({
      state: "skipped",
      detail: "Project checks are not configured in .codeden/project.json",
    });
  });

  it("shows machine pressure on the factory project-check gate while retaining its queue place", async () => {
    const reading: MachinePressureReading = {
      cpuPercent: 94,
      availableBytes: 8 * 1024 ** 3,
      totalBytes: 16 * 1024 ** 3,
    };
    const monitor = new MachinePressureMonitor({ probe: async () => reading });
    await monitor.sample();
    const lanes = new BuildLanes(
      () => 1,
      () => 1,
      () => monitor.snapshot(),
    );
    env = createFactoryEnv({ lanes });
    const unsubscribe = monitor.onChange(() => lanes.recheck());
    projectJson({ checks: ["pnpm test"] });
    await enable("software_factory", { tuning: { projectChecks: "instead" } });
    const { id } = await verifying();
    review(id);
    await tick();
    await until(() => {
      const detail = testsCheck(id)?.detail;
      return env.checkRuns.length === 0 && !!detail && detail.includes("CPU pressure");
    });
    expect(testsCheck(id)).toMatchObject({
      state: "pending",
      detail: expect.stringContaining("next in line"),
    });
    expect(testsCheck(id)?.detail).toContain("CPU pressure");
    unsubscribe();
    monitor.stop();
  });

  it("uses each check's own timeout from project.json and names a timeout", async () => {
    await start({ mode: "instead", checks: [{ command: "pnpm test", timeoutSec: 120 }] });
    env.checkScript.set("pnpm test", [
      { ...pass(), exitCode: null, timedOut: true, durationMs: 120_000 },
    ]);
    const { id } = await verifying();
    review(id);
    await tick();
    await until(() => env.checkRuns.length === 1);
    await tick();
    expect(env.checkRuns[0]).toMatchObject({ command: "pnpm test", timeoutSec: 120 });
    expect(testsCheck(id)?.detail).toContain("timed out");
    expect(testsCheck(id)?.detail).toContain("`pnpm test`");
    expect(testsCheck(id)?.detail).toContain("120s");
  });
});
