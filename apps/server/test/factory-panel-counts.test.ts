import type { GitHubPrRef } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
afterEach(() => env?.close());

const tick = () => env.factory.tick(env.project.id);
const loop = () => env.factory.data.loopOrNew(env.project.id, new Date());

function ref(number: number, state: GitHubPrRef["state"] = "open"): GitHubPrRef {
  return { number, url: `https://github.com/acme/app/pull/${number}`, state };
}

/** Start an agent session the way a PM (or a person) does, outside the factory pipeline. */
async function startAgent(
  startedBy: { kind: "pm" | "user"; id?: string },
  purpose: string,
): Promise<string> {
  const res = await env.sessions.start({
    projectId: env.project.id,
    role: "agent",
    startedBy,
    purpose,
    workspace: {},
  });
  if (res.status !== "started") throw new Error(`session not started: ${res.status}`);
  return res.sessionId;
}

describe("factory panel counts (#28)", () => {
  it("counts PM-started and manual sessions as working agents", async () => {
    env = createFactoryEnv();
    const steps = factorySteps(() => env);
    await steps.enable();
    // Named so a failure reads as what it is: sessions outside the factory pipeline.
    const pm = await startAgent({ kind: "pm", id: "pm-1" }, "pm-session: triage the request");
    await startAgent({ kind: "user" }, "manual-session: fix the storage page");

    let status = await env.factory.status(env.project.id);
    expect(status.activeSessions).toBe(2);
    expect(status.factorySessions).toBe(0);

    // The factory's own builder adds to both.
    steps.backlogItem();
    await tick();
    status = await env.factory.status(env.project.id);
    expect(status.activeSessions).toBe(3);
    expect(status.factorySessions).toBe(1);

    await env.setStatus(pm, "idle");
    status = await env.factory.status(env.project.id);
    expect(status.activeSessions).toBe(2);
    expect(status.factorySessions).toBe(1);
  });

  it("counts open PRs linked to any session, each PR once", async () => {
    env = createFactoryEnv();
    const steps = factorySteps(() => env);
    await steps.enable();
    const created = steps.backlogItem();
    await tick();
    const { pr } = await steps.openPr(created.id);
    await tick();
    const builder = steps.item(created.id).builderSessionId as string;
    // The factory's PR is also linked to its session: it counts once.
    env.repo.update(builder, (s) => ({ ...s, pr: pr.ref }));
    const pm = await startAgent({ kind: "pm", id: "pm-1" }, "pm-session");
    const manual = await startAgent({ kind: "user" }, "manual-session");
    env.repo.update(pm, (s) => ({ ...s, pr: ref(101) }));
    env.repo.update(manual, (s) => ({ ...s, pr: ref(102, "draft") }));

    expect((await env.factory.status(env.project.id)).openPrs).toBe(3);

    env.repo.update(pm, (s) => ({ ...s, pr: ref(101, "merged") }));
    expect((await env.factory.status(env.project.id)).openPrs).toBe(2);
  });

  it("doesn't count a start the draining runner refused", async () => {
    env = createFactoryEnv();
    const steps = factorySteps(() => env);
    await steps.enable();
    const original = env.factory.data.createItem({
      projectId: env.project.id,
      workKey: "issue:900",
      title: "Broke main",
      summary: "CI on main failed after it merged",
      source: "issue",
      stage: "merged",
      mergeSha: "a".repeat(40),
      pr: ref(900, "merged"),
    });
    env.factory.data.createItem({
      projectId: env.project.id,
      workKey: "factory:revert:900",
      title: "Revert #900",
      summary: "Revert the merge",
      source: "revert",
      stage: "backlog",
      revertOf: original.id,
    });
    env.sessions.start = async () => {
      throw new Error("Runner is draining");
    };
    for (let n = 0; n < 3; n++) await tick();
    expect(loop().consecutiveFailures).toBe(0);
  });

  it("ends the failure streak when a person merges a ready PR", async () => {
    env = createFactoryEnv();
    const steps = factorySteps(() => env);
    await steps.enable("software_factory", { autoMerge: false });
    const { id, pr } = await steps.verifying("success");
    await steps.review(id);
    await tick();
    env.factory.data.saveLoop({ ...loop(), consecutiveFailures: 1 });

    // A person merges it on GitHub.
    pr.ref.state = "merged";
    await tick();

    expect(loop().consecutiveFailures).toBe(0);
  });
});
