import { ModelInfo } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * A factory model that can't run must never start a session that dies on "Model unavailable":
 * the choice is checked against the provider's model registry before dispatch. An unavailable
 * one falls back (the project's default, then the first ready provider) with a warning on the
 * item; an available one is kept exactly.
 */
let env: FactoryEnv;
afterEach(() => env?.close());
const steps = () => factorySteps(() => env);
const item = (id: string) => steps().item(id);

const model = (id: string, extra: Record<string, unknown> = {}) =>
  ModelInfo.parse({ id, label: id, ...extra });

/** The factory's decisions in the inbox: the fallback warning is one. */
const decisions = () =>
  env.inbox
    .list({ projectId: env.project.id })
    .filter((i) => i.decision)
    .map((i) => i.decision?.question ?? "");

describe("factory model fallback", () => {
  it("falls back from an unavailable model to the project's default, with a warning instead of a failure", async () => {
    env = createFactoryEnv({ providers: ["opencode", "claude"] });
    // OpenCode's list is per project, so a saved id absent from it is kept by the plain
    // choice - exactly the id that then dies on "Model unavailable".
    env.capabilities.opencode = { projectModels: true };
    env.models.opencode = [model("oc-live")];
    env.models.claude = [model("claude-opus", { isDefault: true })];
    env.updateProject({ defaultProvider: "claude", defaultModel: "claude-opus" });
    const s = steps();
    s.enable("software_factory", {
      tuning: { builderProvider: "opencode", builderModel: "dead-model" },
    });
    const created = s.backlogItem();
    await s.tick();

    expect(item(created.id).stage).toBe("building");
    expect(env.starts.map((r) => [r.provider, r.model])).toEqual([["claude", "claude-opus"]]);
    expect(item(created.id).note).toContain('Model "opencode (dead-model)" is unavailable');
    expect(item(created.id).note).toContain("ran on claude (claude-opus)");
    expect(decisions().some((q) => q.includes("dead-model"))).toBe(true);
  });

  it("keeps an available model exactly, with no warning", async () => {
    env = createFactoryEnv({ providers: ["opencode"] });
    env.capabilities.opencode = { projectModels: true };
    env.models.opencode = [model("a"), model("b")];
    const s = steps();
    s.enable("software_factory", {
      tuning: { builderProvider: "opencode", builderModel: "a" },
    });
    const created = s.backlogItem();
    await s.tick();

    expect(item(created.id).stage).toBe("building");
    expect(env.starts.map((r) => [r.provider, r.model])).toEqual([["opencode", "a"]]);
    expect(item(created.id).note).toBeNull();
    expect(decisions()).toEqual([]);
  });

  it("fails the item with a clear reason when the model is gone and nothing else can run", async () => {
    env = createFactoryEnv({ providers: ["opencode"] });
    env.capabilities.opencode = { projectModels: true };
    env.models.opencode = [
      model("blocked", { unavailable: { reason: "its sub-provider is not connected" } }),
    ];
    const s = steps();
    s.enable("software_factory", {
      tuning: { builderProvider: "opencode", builderModel: "dead-model" },
    });
    const created = s.backlogItem();
    await s.tick();

    expect(item(created.id).stage).toBe("failed");
    expect(item(created.id).reason).toContain("No model available for build");
    expect(item(created.id).reason).toContain('doesn\'t list the model "dead-model"');
    expect(env.starts).toHaveLength(0);
  });

  it("never dispatches a provider's own default: a listed model is pinned", async () => {
    env = createFactoryEnv({ providers: ["opencode"] });
    env.capabilities.opencode = { projectModels: true };
    env.models.opencode = [
      model("dead-default", { isDefault: true, unavailable: { reason: "not served any more" } }),
      model("live"),
    ];
    const s = steps();
    s.enable("software_factory", { tuning: { builderProvider: "opencode" } });
    s.backlogItem();
    await s.tick();
    expect(env.starts[0]?.model).toBe("live");
  });

  it("names a checked provider and model under auto, instead of leaving it to the provider", async () => {
    env = createFactoryEnv({ providers: ["opencode"] });
    env.capabilities.opencode = { projectModels: true };
    env.models.opencode = [model("live")];
    const s = steps();
    s.enable("software_factory", { tuning: { builderProvider: "auto" } });
    s.backlogItem();
    await s.tick();
    expect(env.starts[0]?.provider).toBe("opencode");
    expect(env.starts[0]?.model).toBe("live");
  });
});
