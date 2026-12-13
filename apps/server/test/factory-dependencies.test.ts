import { afterEach, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, enable, tick, openPr, review } = factorySteps(() => env);
it("files future work now, starts independent issues and unblocks the next build on merge", async () => {
  env = createFactoryEnv({ limits: { maxConcurrentSessions: 6 } });
  await enable("dark_factory", { tuning: { minBacklog: 2 } });
  await tick();
  const id = env.project.id;
  const scout = env.repo.get((await env.factory.status(id)).scout?.sessionId as string);
  const file = (title: string, dependsOn?: number[]) =>
    env.factory.fileIssue(scout, {
      title,
      summary: title,
      type: "feature",
      priority: "normal",
      acceptanceCriteria: ["Counter increments"],
      dependsOn,
    });
  await expect(file("Invalid", [999])).rejects.toThrow();
  const first = await file("Counter core");
  const blocked = await file("Counter history", [first.issue?.number ?? -1]);
  const other = await file("Keyboard bindings");
  await env.setStatus(scout.id, "idle");
  await tick();
  expect(item(first.itemId).stage).toBe("building");
  expect(item(other.itemId).stage).toBe("building");
  expect(item(blocked.itemId).stage).toBe("backlog");
  await openPr(first.itemId, "success");
  await tick();
  expect(item(blocked.itemId).stage).toBe("backlog");
  review(first.itemId);
  await tick();
  expect(env.gh.merges).toHaveLength(1);
  expect(item(blocked.itemId).stage).toBe("building");
  expect((await env.factory.status(id)).scout?.rounds).toBe(2);
});
