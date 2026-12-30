import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FactoryLimits } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * Batched merge-queue re-tests (#599): opt-in through `batchedRetests` in the project's own
 * `.codeden/project.json`. Ready PRs with the same re-test reason stack in queue order and one
 * CI run on the stack head gates them all; a red stack head merges the green PRs below it and
 * falls the rest back to per-PR re-tests. Revert PRs never batch. With the setting off, the
 * per-PR path and its notes are unchanged.
 */

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, later, enable, backlogItem, review } = factorySteps(() => env);

function projectJson(body: Record<string, unknown>): void {
  mkdirSync(join(env.project.path, ".codeden"), { recursive: true });
  writeFileSync(join(env.project.path, ".codeden", "project.json"), JSON.stringify(body));
}

function start(opts: { batched?: boolean; limits?: Partial<FactoryLimits> } = {}) {
  env = createFactoryEnv({ limits: { maxConcurrentSessions: 8, ...opts.limits } });
  if (opts.batched !== undefined) projectJson({ batchedRetests: opts.batched });
  return enable();
}

/** A feature built until its PR, changing `files` and a test of its own, is in verification. */
async function build(title: string, issue: number, files: string[]) {
  const created = backlogItem(title, issue);
  await tick();
  const builder = item(created.id).builderSessionId as string;
  const pr = env.gh.openPr({
    sessionId: builder,
    title,
    files: [...files, `test/issue-${issue}.test.ts`],
  });
  await env.setStatus(builder, "idle");
  await tick();
  expect(item(created.id).stage).toBe("verifying");
  return { id: created.id, pr };
}

/** Approve each item, oldest first, while the loop holds merges; then let the queue go. */
async function approveInOrder(...ids: string[]) {
  const loop = env.factory.data.loopOrNew(env.project.id);
  env.factory.data.saveLoop({ ...loop, state: "paused", pausedReason: "held by the test" });
  for (const id of ids) {
    review(id);
    await tick();
    later(1_000);
  }
  env.factory.resume(env.project.id);
}

const updated = () => env.gh.updates.map((u) => u.number);
const merged = () => env.gh.merges.map((m) => m.number);
const MIGRATION = (name: string) => `apps/server/drizzle/${name}/migration.sql`;
const PENDING_3 =
  "Re-testing as a batch of 3 against main (dependency changes): CI runs on the stack head";

describe("batched re-tests in the merge queue", () => {
  it("stacks PRs with the same reason, gates on the stack head, and merges them in order on green", async () => {
    await start({ batched: true });
    const a = await build("Add lock a", 11, ["src/a.ts", "pnpm-lock.yaml"]);
    const b = await build("Add lock b", 12, ["src/b.ts", "pnpm-lock.yaml"]);
    const c = await build("Add lock c", 13, ["src/c.ts", "pnpm-lock.yaml"]);
    const [a0, b0, c0] = [a.pr.headSha, b.pr.headSha, c.pr.headSha];
    const reviewsBefore = env.starts.filter((s) => s.purpose === "review").length;
    env.gh.pushMain(["pnpm-lock.yaml"]);
    await approveInOrder(a.id, b.id, c.id);
    await tick();

    // Bottom updated with main; each next PR stacked on the previous stacked head.
    expect(updated()).toEqual([a.pr.ref.number]);
    expect(env.gh.stacks).toEqual([
      { number: b.pr.ref.number, headSha: `${a0}-up1`, expectedHeadSha: b0 },
      { number: c.pr.ref.number, headSha: `${b0}-st1`, expectedHeadSha: c0 },
    ]);
    const stackHead = `${c0}-st2`;
    expect(item(a.id).mergeBatch).toEqual({
      id: expect.any(String),
      position: 0,
      size: 3,
      reason: "clash:dependencies",
      preHead: a0,
      headSha: `${a0}-up1`,
      stackHead,
    });
    expect(item(b.id).mergeBatch).toMatchObject({
      position: 1,
      size: 3,
      reason: "clash:dependencies",
      preHead: b0,
      headSha: `${b0}-st1`,
      stackHead,
    });
    expect(item(c.id).mergeBatch).toMatchObject({
      position: 2,
      size: 3,
      reason: "clash:dependencies",
      preHead: c0,
      headSha: stackHead,
      stackHead,
    });
    for (const id of [a.id, b.id, c.id]) expect(item(id).note).toBe(PENDING_3);
    expect(merged()).toEqual([]);

    // Only the stack head's CI run gates the batch; the lower PRs stay pending.
    c.pr.checks = "success";
    a.pr.checks = "pending";
    b.pr.checks = "pending";
    await tick();
    expect(merged()).toEqual([a.pr.ref.number, b.pr.ref.number, c.pr.ref.number]);
    // The carried approvals merged all three without a new review.
    expect(env.starts.filter((s) => s.purpose === "review").length).toBe(reviewsBefore);
    for (const id of [a.id, b.id, c.id]) {
      expect(item(id).mergePath).toBe("retested");
      expect(item(id).note).toBe("Re-tested as a batch of 3 against main (dependency changes)");
    }
  });

  it("merges the green PRs below the first red one, then restores and re-tests each red PR alone", async () => {
    await start({ batched: true });
    const a = await build("Add lock a", 21, ["src/a.ts", "pnpm-lock.yaml"]);
    const b = await build("Add lock b", 22, ["src/b.ts", "pnpm-lock.yaml"]);
    const c = await build("Add lock c", 23, ["src/c.ts", "pnpm-lock.yaml"]);
    const [b0, c0] = [b.pr.headSha, c.pr.headSha];
    env.gh.pushMain(["pnpm-lock.yaml"]);
    await approveInOrder(a.id, b.id, c.id);
    await tick();
    expect(env.gh.stacks).toHaveLength(2);
    expect(item(a.id).mergeBatch?.stackHead).toBe(`${c0}-st2`);

    // The middle PR's stacked head is red: A merges on its green result, B and C re-test alone.
    a.pr.checks = "success";
    b.pr.checks = "failure";
    c.pr.checks = "failure";
    await tick();
    expect(merged()).toEqual([a.pr.ref.number]);
    expect(item(a.id)).toMatchObject({
      mergePath: "retested",
      note: "Re-tested as a batch of 3 against main (dependency changes)",
    });
    expect(env.gh.restores).toEqual([
      { number: b.pr.ref.number, headSha: b0, expectedHeadSha: `${b0}-st1` },
      { number: c.pr.ref.number, headSha: c0, expectedHeadSha: `${c0}-st2` },
    ]);
    expect(item(b.id).mergeBatch).toBeNull();
    expect(item(c.id).mergeBatch).toBeNull();
    for (const [id, pr] of [
      [b.id, b.pr],
      [c.id, c.pr],
    ] as const) {
      expect(item(id).note).toMatch(
        /^Re-testing against main \(it and main both changed dependency files/,
      );
      expect(item(id).pr?.number).toBe(pr.ref.number);
    }
    expect(updated()).toEqual([a.pr.ref.number, b.pr.ref.number, c.pr.ref.number]);

    // Each restored PR's own CI decides: B merges on green, and C is re-tested once more
    // against B because both change the lockfile.
    b.pr.checks = "success";
    c.pr.checks = "success";
    await tick();
    expect(merged()).toEqual([a.pr.ref.number, b.pr.ref.number]);
    expect(item(b.id).mergePath).toBe("retested");
    expect(item(c.id).stage).toBe("verifying");
    expect(updated()).toEqual([a.pr.ref.number, b.pr.ref.number, c.pr.ref.number, c.pr.ref.number]);
    expect(item(c.id).note).toMatch(
      /^Re-testing against main \(it and main both changed dependency files/,
    );

    c.pr.checks = "success";
    await tick();
    expect(merged()).toEqual([a.pr.ref.number, b.pr.ref.number, c.pr.ref.number]);
    expect(item(c.id).mergePath).toBe("retested");
  });

  it("keeps the per-PR re-test path and notes when batchedRetests is off", async () => {
    await start({ batched: false });
    const a = await build("Add lock a", 31, ["src/a.ts", "pnpm-lock.yaml"]);
    const b = await build("Add lock b", 32, ["src/b.ts", "pnpm-lock.yaml"]);
    const c = await build("Add lock c", 33, ["src/c.ts", "pnpm-lock.yaml"]);
    env.gh.pushMain(["pnpm-lock.yaml"]);
    await approveInOrder(a.id, b.id, c.id);
    await tick();

    expect(env.gh.stacks).toEqual([]);
    expect(env.gh.restores).toEqual([]);
    expect(updated()).toEqual([a.pr.ref.number]);
    expect(item(a.id).mergeBatch).toBeNull();
    expect(item(a.id).note).toMatch(
      /^Re-testing against main \(it and main both changed dependency files/,
    );
    for (const id of [b.id, c.id]) {
      expect(item(id).mergeBatch).toBeNull();
      expect(item(id).note).toBe(
        `Every check passed; merges after #${a.pr.ref.number} (both change dependency files, so it is tested on top of it)`,
      );
    }
  });

  it("never batches a revert PR: it re-tests on its own and keeps its place first in the queue", async () => {
    await start({ batched: true });
    const revert = await build("Revert the lockfile", 41, ["src/revert.ts", "pnpm-lock.yaml"]);
    env.factory.data.updateItem(revert.id, (i) => ({ ...i, source: "revert" }));
    const a = await build("Add lock a", 42, ["src/a.ts", "pnpm-lock.yaml"]);
    const b = await build("Add lock b", 43, ["src/b.ts", "pnpm-lock.yaml"]);
    env.gh.pushMain(["pnpm-lock.yaml"]);
    await approveInOrder(a.id, b.id, revert.id);
    await tick();

    // The revert goes first and updates alone; the other two wait behind it instead of batching.
    expect(updated()).toEqual([revert.pr.ref.number]);
    expect(env.gh.stacks).toEqual([]);
    expect(item(revert.id).mergeBatch).toBeNull();
    expect(item(revert.id).note).toMatch(
      /^Re-testing against main \(it and main both changed dependency files/,
    );
    for (const id of [a.id, b.id]) {
      expect(item(id).mergeBatch).toBeNull();
      expect(item(id).note).toBe(
        `Every check passed; merges after #${revert.pr.ref.number} (both change dependency files, so it is tested on top of it)`,
      );
    }

    // Once the revert merges, the two matching PRs stack together as a batch of 2.
    revert.pr.checks = "success";
    await tick();
    expect(merged()).toEqual([revert.pr.ref.number]);
    expect(item(revert.id).mergePath).toBe("retested");
    expect(updated()).toEqual([revert.pr.ref.number, a.pr.ref.number]);
    expect(env.gh.stacks.map((s) => s.number)).toEqual([b.pr.ref.number]);
    expect(item(a.id).mergeBatch).toMatchObject({
      position: 0,
      size: 2,
      reason: "clash:dependencies",
    });
    expect(item(b.id).mergeBatch).toMatchObject({
      position: 1,
      size: 2,
      reason: "clash:dependencies",
    });
    expect(item(a.id).note).toBe(
      "Re-testing as a batch of 2 against main (dependency changes): CI runs on the stack head",
    );
  });

  it("keeps PRs with different re-test reasons in separate groups", async () => {
    await start({ batched: true });
    const a = await build("Add lock a", 51, ["src/a.ts", "pnpm-lock.yaml"]);
    const b = await build("Add lock b", 52, ["src/b.ts", "pnpm-lock.yaml"]);
    const c = await build("Add users", 53, ["src/c.ts", MIGRATION("0001_users")]);
    env.gh.pushMain(["pnpm-lock.yaml", MIGRATION("0000_init")]);
    await approveInOrder(a.id, b.id, c.id);
    await tick();

    // A and B stack for the dependency reason; C is alone and takes the per-PR re-test.
    expect(env.gh.stacks.map((s) => s.number)).toEqual([b.pr.ref.number]);
    expect(item(a.id).mergeBatch).toMatchObject({
      position: 0,
      size: 2,
      reason: "clash:dependencies",
    });
    expect(item(b.id).mergeBatch).toMatchObject({
      position: 1,
      size: 2,
      reason: "clash:dependencies",
    });
    expect(item(a.id).note).toBe(
      "Re-testing as a batch of 2 against main (dependency changes): CI runs on the stack head",
    );
    expect(item(c.id).mergeBatch).toBeNull();
    expect(item(c.id).note).toMatch(
      /^Re-testing against main \(it and main both changed database migrations/,
    );
    expect(updated()).toEqual([a.pr.ref.number, c.pr.ref.number]);
  });

  it("carries approvals to stacked heads and invalidates the batch from a PR whose head moved", async () => {
    await start({ batched: true });
    const a = await build("Add lock a", 61, ["src/a.ts", "pnpm-lock.yaml"]);
    const b = await build("Add lock b", 62, ["src/b.ts", "pnpm-lock.yaml"]);
    const c = await build("Add lock c", 63, ["src/c.ts", "pnpm-lock.yaml"]);
    const [a0, c0] = [a.pr.headSha, c.pr.headSha];
    env.gh.pushMain(["pnpm-lock.yaml"]);
    await approveInOrder(a.id, b.id, c.id);
    await tick();
    expect(env.gh.stacks).toHaveLength(2);

    // A push to the middle PR's branch moves its head off the stacked one.
    env.gh.push(b.pr, "pushedB", ["src/extra.ts"], "success");
    await tick();
    expect(merged()).toEqual([]);
    // The PRs below keep their stacked result; from the pushed PR up the batch is cleared,
    // and the top PR's branch is restored to its pre-stack head.
    expect(env.gh.restores).toEqual([
      { number: c.pr.ref.number, headSha: c0, expectedHeadSha: `${c0}-st2` },
    ]);
    expect(a.pr.headSha).toBe(`${a0}-up1`);
    expect(item(a.id).mergeBatch).toBeNull();
    expect(item(a.id).note).toBe("Re-testing against main: CI runs on the new head");
    expect(item(b.id).mergeBatch).toBeNull();
    expect(item(c.id).mergeBatch).toBeNull();
    expect(c.pr.headSha).toBe(c0);
    expect(item(c.id).note).toBe("Batch stopped; re-testing it on its own");
    // The pushed head isn't covered by the old approval: a fresh review is owed.
    expect(item(b.id).checks.find((c) => c.name === "review")?.state).toBe("pending");
    expect(item(b.id).note ?? "").toContain("pushedB");

    // A merges on its kept stacked result; the re-approved B re-tests against main alone.
    a.pr.checks = "success";
    review(b.id);
    await tick();
    expect(merged()).toEqual([a.pr.ref.number]);
    expect(item(a.id).mergePath).toBe("retested");
    expect(env.gh.stacks).toHaveLength(2);
    expect(updated()).toEqual([a.pr.ref.number, b.pr.ref.number]);
    expect(item(b.id).note).toMatch(
      /^Re-testing against main \(it and main both changed dependency files/,
    );
    expect(item(c.id).mergeBatch).toBeNull();
    expect(item(c.id).note).toBe(
      `Every check passed; merges after #${b.pr.ref.number} (both change dependency files, so it is tested on top of it)`,
    );
  });
});
