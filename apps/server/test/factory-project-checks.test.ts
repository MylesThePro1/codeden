import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checksCommand } from "../src/services/factory/runner-checks";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * The factory merge gate runs the project's checks (`.codeden/project.json` `checks`) itself,
 * in the builder's worktree, as its test evidence: there is no factory-only audit command to
 * keep in step with them. Reported test results in the PR neither pass the gate nor are needed
 * when the project declares checks, and a failing check's reason reaches the builder.
 */

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, enable, backlogItem, review, lastMessageTo } = factorySteps(() => env);

function writeProjectJson(text: string): void {
  writeFileSync(join(env.project.path, ".codeden", "project.json"), text);
}

/** A built item whose PR reports no test results of its own. */
async function builtPr(body = "Fixes #3") {
  await enable("dark_factory");
  const created = backlogItem();
  await tick();
  const builder = item(created.id).builderSessionId as string;
  env.gh.openPr({
    sessionId: builder,
    title: "Add a counter",
    files: ["src/counter.ts", "test/counter.test.ts"],
    checks: "success",
    body,
  });
  return { id: created.id, builder };
}

describe("factory merge gate: the project's checks", () => {
  it("runs them in the builder's worktree and merges on their pass, with no reported results", async () => {
    env = createFactoryEnv();
    writeProjectJson(JSON.stringify({ checks: ["pnpm typecheck", "pnpm test"] }));
    const { id, builder } = await builtPr();

    // The builder is mid-turn: the checks can't run yet, and pending is never a pass.
    await tick();
    expect(item(id).stage).toBe("verifying");
    expect(item(id).checks.find((c) => c.name === "test_results")).toMatchObject({
      state: "pending",
      detail: "Waiting to run the project's checks",
    });

    await env.setStatus(builder, "idle");
    await tick();
    review(id);
    await tick();
    await tick();

    expect(env.gh.merges.map((m) => m.number)).toHaveLength(1);
    expect(item(id).checks.find((c) => c.name === "test_results")).toMatchObject({
      state: "pass",
      detail: "Project checks passed: `pnpm typecheck`, `pnpm test`",
    });
    // Each declared check ran, verbatim, in the builder's worktree.
    const ran = env.execs.map((e) => e.args.join(" "));
    expect(ran.some((a) => a.includes("pnpm typecheck"))).toBe(true);
    expect(ran.some((a) => a.includes("pnpm test"))).toBe(true);
    expect(env.execs.find((e) => e.args.join(" ").includes("pnpm test"))?.cwd).toBe(
      env.repo.get(builder).worktreePath,
    );
  });

  it("fails the gate with the failing command and its output, and tells the builder why", async () => {
    env = createFactoryEnv();
    writeProjectJson(JSON.stringify({ checks: ["pnpm test"] }));
    env.execImpl = async (_command, args) =>
      args.join(" ").includes("pnpm test")
        ? {
            code: 1,
            stdout: "",
            stderr: "FAIL counter.test.ts\n3 tests failed",
            notFound: false,
            timedOut: false,
            path: null,
          }
        : { code: 0, stdout: "", stderr: "", notFound: false, timedOut: false, path: null };
    const { id, builder } = await builtPr();

    await env.setStatus(builder, "idle");
    await tick();

    expect(env.gh.merges).toEqual([]);
    expect(item(id).checks.find((c) => c.name === "test_results")).toMatchObject({
      state: "fail",
    });
    expect(item(id).checks.find((c) => c.name === "test_results")?.detail).toContain(
      "`pnpm test` failed (exit 1)",
    );
    expect(item(id).checks.find((c) => c.name === "test_results")?.detail).toContain(
      "3 tests failed",
    );
    // The revise round carries the reason to the builder.
    expect(lastMessageTo(builder)).toContain("- test_results: `pnpm test` failed (exit 1):");
    expect(lastMessageTo(builder)).toContain("3 tests failed");
  });

  it("fails the gate when .codeden/project.json can't be read, running nothing", async () => {
    env = createFactoryEnv();
    writeProjectJson(JSON.stringify({ checks: "pnpm test" }));
    // Even a PR reporting its own results doesn't pass: the declared source is unreadable.
    const { id, builder } = await builtPr("Fixes #3\n\n## Test results\n- passed");

    await env.setStatus(builder, "idle");
    await tick();

    expect(env.gh.merges).toEqual([]);
    const gate = item(id).checks.find((c) => c.name === "test_results");
    expect(gate?.state).toBe("fail");
    expect(gate?.detail).toContain("`.codeden/project.json` couldn't be read");
    expect(env.execs.some((e) => e.args.join(" ").includes("pnpm test"))).toBe(false);
  });

  it("uses reported test results as before when the project declares no checks", async () => {
    env = createFactoryEnv();
    const { id, builder } = await builtPr("Fixes #3");
    await env.setStatus(builder, "idle");
    await tick();
    review(id);
    await tick();
    await tick();

    // No `## Test results` section and no attached output: still waiting on evidence.
    expect(env.gh.merges).toEqual([]);
    expect(item(id).checks.find((c) => c.name === "test_results")?.state).toBe("fail");
    expect(env.execs.some((e) => e.args.join(" ").includes("pnpm test"))).toBe(false);
  });
});

describe("checksCommand (remote project checks)", () => {
  const head = "a".repeat(40);

  it("pins the checkout to the head around the verbatim command", () => {
    const script = checksCommand("pnpm test && pnpm lint", head);
    expect(script).toContain(`[ "$actual" = "${head}" ]`);
    expect(script).toContain("( pnpm test && pnpm lint ) || exit 1");
    expect(script).toContain("exit 86");
  });

  it("refuses a vague head or an empty command", () => {
    expect(() => checksCommand("pnpm test", "abc")).toThrow(/specific revision/);
    expect(() => checksCommand("  ", head)).toThrow(/specific revision/);
  });
});
