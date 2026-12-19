import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
afterEach(() => env?.close());

/** The Giga-Factory overview (upstream #573): one light row per factory project. */
describe("factory overview", () => {
  it("lists factory projects with their live figures, and leaves other projects out", async () => {
    env = createFactoryEnv();
    const steps = factorySteps(() => env);
    // No factory project: nothing on the floor.
    expect(env.factory.overview().factories).toEqual([]);

    await steps.enable("dark_factory");
    env.spend = { usd: 2.5, tokens: 1_000 };
    steps.backlogItem();
    await steps.tick();

    const { generatedAt, globalKillSwitch, factories } = env.factory.overview();
    expect(Date.parse(generatedAt)).not.toBeNaN();
    expect(globalKillSwitch).toBe(false);
    expect(factories).toHaveLength(1);
    expect(factories[0]).toMatchObject({
      projectId: env.project.id,
      name: "app",
      mode: "dark_factory",
      loopState: "building",
      pausedReason: null,
      killSwitch: false,
      backlog: 0,
      inProgress: 1,
      activeSessions: 1,
      factorySessions: 1,
      agentLimit: env.project.factoryLimits.maxConcurrentSessions,
      spendToday: { usd: 2.5, tokens: 1_000 },
      budget: env.project.factoryLimits.dailyBudget,
      scoutPhase: "idle",
    });
    expect(factories[0]?.prLimit).toBeGreaterThan(0);

    // A stopped factory says so, whichever switch stopped it.
    env.settings.update({ factory: { killSwitch: true } });
    expect(env.factory.overview().factories[0]?.loopState).toBe("stopped");
    env.settings.update({ factory: { killSwitch: false } });
    env.updateProject({ killSwitch: true });
    expect(env.factory.overview().factories[0]?.loopState).toBe("stopped");
    env.updateProject({ killSwitch: false });

    // Leaving the factory mode takes the project off the floor.
    env.updateProject({ autonomyMode: "assisted" });
    expect(env.factory.overview().factories).toEqual([]);
  });
});
