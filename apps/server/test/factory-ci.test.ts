import { afterEach, expect, it, vi } from "vitest";
import { triggersCi } from "../src/services/factory/ci-policy";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, later, enable, verifying, review } = factorySteps(() => env);

async function ready() {
  env = createFactoryEnv();
  await enable("dark_factory");
  env.gh.actions = false;
  const { id, pr } = await verifying("none");
  review(id);
  await tick();
  expect(env.gh.merges).toHaveLength(0);
  later(61_000);
  return { id, pr };
}

it("rechecks an existing wait and merges without CI after the head grace period", async () => {
  const { id } = await ready();
  await tick();
  expect(item(id).checks.find((c) => c.name === "ci")?.state).toBe("skipped");
  expect(env.gh.merges).toHaveLength(1);
});
it("reopens only a legacy no-workflow failure for full verification", async () => {
  const { id } = await ready();
  env.factory.data.updateItem(id, (i) => ({
    ...i,
    stage: "failed",
    failureKind: "stuck",
    reason:
      "CI can never run on this repository: GitHub Actions are turned off, or no workflow is active",
  }));
  later(3600_000);
  await tick();
  await tick();
  expect(env.gh.merges).toHaveLength(1);
});
it.each(["required", "unknown", "unreadable"] as const)(
  "escalates %s CI without merging",
  async (kind) => {
    const { id } = await ready();
    if (kind === "required") env.gh.requiredCi = true;
    if (kind === "unknown") env.gh.actions = null;
    if (kind === "unreadable")
      vi.spyOn(env.gh, "prDetails").mockRejectedValue(new Error("offline"));
    await tick();
    later(61_000);
    await tick();
    expect(item(id).failureKind).toBe("stuck");
    expect(env.gh.merges).toHaveLength(0);
  },
);
it("holds a checked head when a late check appears in the queue", async () => {
  const { pr } = await ready();
  const details = env.gh.prDetails.bind(env.gh);
  let reads = 0;
  vi.spyOn(env.gh, "prDetails").mockImplementation(async (project, n) => {
    if (++reads === 2) pr.checks = "pending";
    return details(project, n);
  });
  await tick();
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(env.gh.merges).toHaveLength(0);
  pr.checks = "success";
  await tick();
  expect(env.gh.merges).toHaveLength(1);
});
it("distinguishes delivery-only workflows from checks on a PR or its branch", () => {
  const matches = (on: string) => triggersCi(`on: ${on}`, "main", "feature");
  expect(matches("[workflow_dispatch, schedule]")).toBe(false);
  expect(matches("{push: {tags: ['v*']}}")).toBe(false);
  expect(matches("{push: {branches: [main]}}")).toBe(false);
  expect(matches("{pull_request: {branches: [main]}}")).toBe(true);
  expect(matches("push")).toBe(true);
});
