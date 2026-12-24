import { ModelInfo, type Session } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * #58: factory work waited on "no build provider available" while providers were configured,
 * and the wait never recovered. The fake registry here is `env.providers`/`env.models`/
 * `env.detected`, mutated between ticks the way a runner loading, signing in or losing a
 * provider mutates the real one.
 */
let env: FactoryEnv;
afterEach(() => env?.close());
const steps = () => factorySteps(() => env);
const item = (id: string) => steps().item(id);

const opencodeModels = [
  ModelInfo.parse({ id: "opencode-go/Worker", label: "Worker", free: true }),
  ModelInfo.parse({
    id: "opencode-go/opus",
    label: "Opus",
    isDefault: true,
    free: true,
  }),
];

describe("factory provider waits (#58)", () => {
  it("starts on an OpenRouter model only when the settings name it", async () => {
    const backup = "openrouter/nvidia/nemotron-3.5-lightning:free";
    const run = async (builderModel: string | null) => {
      env = createFactoryEnv({ providers: ["pi"] });
      env.models.pi = [
        ModelInfo.parse({ id: backup, label: "Lightning", isDefault: true, free: true }),
        ModelInfo.parse({ id: "opencode-go/beam", label: "Beam", free: true }),
      ];
      const s = steps();
      s.enable("software_factory", { tuning: { builderProvider: "pi", builderModel } });
      s.backlogItem();
      await s.tick();
      const model = env.starts[0]?.model;
      env.close();
      return model;
    };
    expect(await run(null)).toBe("opencode-go/beam");
    expect(await run(backup)).toBe(backup);
  });

  it("a configured provider the runner hasn't loaded yet waits, naming it and the setting, then starts once loaded", async () => {
    env = createFactoryEnv({ providers: [] });
    const s = steps();
    s.enable("software_factory", {
      tuning: { builderProvider: "opencode", builderModel: "opencode-go/opus" },
    });
    const created = s.backlogItem();
    await s.tick();
    await s.tick();
    expect(item(created.id).stage).toBe("backlog");
    expect(item(created.id).note).toContain("no build provider available");
    expect(item(created.id).note).toContain("opencode");
    expect(item(created.id).note).toContain("Settings → Factory → Agents (Builder provider/model)");
    expect(env.starts).toHaveLength(0);
    // The provider finishes loading: the next ticks pick it up by themselves.
    env.providers = ["opencode"];
    env.models.opencode = opencodeModels;
    await s.tick();
    expect(item(created.id).stage).toBe("building");
    expect(env.starts.map((r) => [r.provider, r.model])).toEqual([
      ["opencode", "opencode-go/opus"],
    ]);
  });

  it("a configured provider the runner never offers falls back to an available one instead of starting on the missing one every tick", async () => {
    env = createFactoryEnv({ providers: ["claude", "codex"] });
    const s = steps();
    s.enable("software_factory", {
      tuning: { builderProvider: "opencode", builderModel: "opencode-go/opus" },
    });
    const created = s.backlogItem();
    await s.tick();
    await s.tick();
    expect(item(created.id).stage).toBe("building");
    expect(env.starts.map((r) => r.provider)).toEqual(["claude"]);
  });

  it("a truly missing provider with nothing else usable names the provider, the loaded ones and the exact setting", async () => {
    env = createFactoryEnv({ providers: ["claude", "codex"] });
    env.detected = { claude: { loggedIn: false }, codex: { loggedIn: false } };
    const s = steps();
    s.enable("software_factory", {
      tuning: { builderProvider: "opencode", builderModel: "opencode-go/opus" },
    });
    const created = s.backlogItem();
    await s.tick();
    await s.tick();
    await s.tick();
    expect(item(created.id).stage).toBe("backlog");
    expect(item(created.id).note).toContain("opencode");
    expect(item(created.id).note).toContain('model "opencode-go/opus"');
    expect(item(created.id).note).toContain("not offered by the runner");
    expect(item(created.id).note).toContain("Loaded providers: claude, codex");
    expect(item(created.id).note).toContain("Settings → Factory → Agents (Builder provider/model)");
    expect(env.starts).toHaveLength(0);
  });

  it("every loaded provider backed off: the wait names each with its reason, and recovers when detection sees them signed in", async () => {
    env = createFactoryEnv({ providers: ["claude", "codex"] });
    env.detected = { claude: { loggedIn: false }, codex: { loggedIn: false } };
    const s = steps();
    s.enable();
    const created = s.backlogItem();
    await s.tick();
    await s.tick();
    await s.tick();
    expect(item(created.id).stage).toBe("backlog");
    expect(item(created.id).note).toContain("claude is not signed in");
    expect(item(created.id).note).toContain("codex is not signed in");
    expect(item(created.id).note).toContain("Settings → Factory → Agents (Builder provider/model)");
    // Signed in again; detection re-runs once the interval passes and the build starts.
    env.detected = {};
    s.later(6 * 60_000);
    await s.tick();
    await s.tick();
    expect(item(created.id).stage).toBe("building");
    expect(env.starts).toHaveLength(1);
  });

  it("a bare builder model id is reported as needing its provider, not started on and not a generic wait", async () => {
    env = createFactoryEnv({ providers: ["opencode"] });
    env.models.opencode = opencodeModels;
    const s = steps();
    s.enable("software_factory", {
      tuning: { builderProvider: "opencode", builderModel: "Worker" },
    });
    const created = s.backlogItem();
    await s.tick();
    await s.tick();
    expect(item(created.id).stage).toBe("backlog");
    expect(item(created.id).note).toContain('model "Worker" needs its provider');
    expect(item(created.id).note).toContain('"opencode-go/Worker"');
    expect(item(created.id).note).toContain("Settings → Factory → Agents (Builder provider/model)");
    expect(env.starts).toHaveLength(0);
  });

  it("a reviewer provider the runner doesn't offer waits (when set to wait) naming it and the reviewer setting", async () => {
    env = createFactoryEnv({ providers: ["claude", "codex"] });
    const s = steps();
    s.enable("software_factory", {
      tuning: { reviewerProvider: "opencode", reviewerFallback: "wait" },
    });
    const { id } = await s.verifying();
    await s.tick();
    expect(item(id).stage).toBe("verifying");
    expect(item(id).note).toContain("Waiting:");
    expect(item(id).note).toContain("opencode is not offered by the runner");
    expect(item(id).note).toContain("Settings → Factory → Agents (Reviewer provider/model)");
    expect(item(id).reviewerSessionId).toBeNull();
  });

  it("a bare reviewer model id is reported as needing its provider", async () => {
    env = createFactoryEnv({ providers: ["claude", "opencode"] });
    env.models.opencode = opencodeModels;
    const s = steps();
    s.enable("software_factory", {
      tuning: { reviewerProvider: "opencode", reviewerModel: "Worker" },
    });
    const { id } = await s.verifying();
    await s.tick();
    expect(item(id).stage).toBe("verifying");
    expect(item(id).note).toContain('model "Worker" needs its provider');
    expect(item(id).note).toContain('"opencode-go/Worker"');
    expect(item(id).reviewerSessionId).toBeNull();
  });

  it("a builder held for a shared turn slot (#3) shows the turn reason, never provider unavailability", async () => {
    env = createFactoryEnv();
    const s = steps();
    s.enable();
    const created = s.backlogItem();
    await s.tick();
    expect(item(created.id).stage).toBe("building");
    const builderId = item(created.id).builderSessionId as string;
    const reason = "Waiting for a turn slot (2 at a time): place 1 of 2.";
    env.repo.update(builderId, (session: Session) => ({
      ...session,
      status: "queued",
      workspace: {
        waiting: { retryAt: new Date().toISOString(), reason },
      } as Session["workspace"],
    }));
    await s.tick();
    expect(item(created.id).stage).toBe("building");
    expect(item(created.id).note).toContain(reason);
    expect(item(created.id).note).not.toContain("no build provider available");
  });
});
