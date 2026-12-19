import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

let env: FactoryEnv;
afterEach(() => env?.close());

const enable = () =>
  env.factory.setMode(env.project.id, {
    mode: "software_factory",
    limits: { ...env.project.factoryLimits, autoMerge: true },
  } as Parameters<FactoryEnv["factory"]["setMode"]>[1]);

const itemsFor = (number: number) =>
  env.factory.data.items(env.project.id).filter((i) => i.issue?.number === number);

describe("startWork from the work queue", () => {
  it("takes in an issue opened before the factory was switched on, once", async () => {
    env = createFactoryEnv();
    await enable();
    const issue = env.gh.openIssue({
      projectId: env.project.id,
      title: "An old bug",
      author: env.gh.viewer,
    });
    // Intake on its own skips it: it predates the factory being switched on.
    issue.createdAt = "2020-01-01T00:00:00.000Z";
    const first = await env.factory.startWork(env.project.id, "issue", issue.number);
    expect(first.status).toBe("tick_requested");
    expect(itemsFor(issue.number)).toHaveLength(1);

    const again = await env.factory.startWork(env.project.id, "issue", issue.number);
    expect(again.status).toBe("already_in_factory");
    expect(itemsFor(issue.number)).toHaveLength(1);
  });

  it("refuses a held issue, and a pull request with no factory item", async () => {
    env = createFactoryEnv();
    await enable();
    const held = env.gh.openIssue({
      projectId: env.project.id,
      title: "Held bug",
      author: env.gh.viewer,
      labels: ["factory:hold"],
    });
    await expect(env.factory.startWork(env.project.id, "issue", held.number)).rejects.toMatchObject(
      { code: "factory_issue_held" },
    );
    await expect(env.factory.startWork(env.project.id, "pr", 77)).rejects.toMatchObject({
      code: "factory_pr_unsupported",
    });
  });
});
