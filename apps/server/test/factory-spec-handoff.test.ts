import { type FactoryItem, ModelInfo } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
afterEach(() => env?.close());

const feature = (id: string) => env.factory.data.item(id) as FactoryItem;

function featureItem(): string {
  return env.factory.data.createItem({
    projectId: env.project.id,
    workKey: "issue:584",
    title: "Add CSV export",
    summary: "Users want CSV export",
    source: "issue",
    stage: "backlog",
    type: "feature",
    issue: {
      number: 584,
      url: "https://github.com/acme/app/issues/584",
      title: "Add CSV export",
    },
  }).id;
}

function specSetup(options: { specProvider?: boolean } = {}) {
  env = createFactoryEnv({ providers: ["claude", "opencode"] });
  env.models.opencode = [
    ModelInfo.parse({
      id: "opencode-go/opus",
      label: "Opus",
      isDefault: true,
      free: true,
    }),
  ];
  const steps = factorySteps(() => env);
  steps.enable("software_factory", {
    tuning: {
      specApproval: true,
      builderProvider: "claude",
      ...(options.specProvider === false
        ? { specProvider: "auto" }
        : { specProvider: "opencode", specModel: "opencode-go/opus" }),
    },
  });
  return steps;
}

describe("spec approval handoffs (#584)", () => {
  it("starts the builder on approval with the approved spec and acceptance criteria", async () => {
    const steps = specSetup();
    const id = featureItem();
    await steps.tick();
    const specSession = feature(id).builderSessionId as string;
    expect(env.repo.get(specSession)).toMatchObject({
      provider: "opencode",
      model: "opencode-go/opus",
    });

    await env.factory.submitAnalysis(env.repo.get(specSession), {
      decision: "implement",
      summary: "Export a CSV file",
      spec: "Add a CSV export with quoted fields.",
      acceptanceCriteria: ["CSV export includes a header row", "Fields with commas are quoted"],
    });
    expect(feature(id).specApproval?.state).toBe("pending");
    await env.setStatus(specSession, "idle");

    await env.factory.decideSpec(env.project.id, id, { decision: "approve" });
    await steps.tick();

    const builderSession = feature(id).builderSessionId as string;
    expect(builderSession).not.toBe(specSession);
    expect(env.starts).toHaveLength(2);
    expect(env.starts[1]).toMatchObject({ provider: "claude" });
    expect(feature(id).sessionIds).toContain(specSession);
    const brief = env.starts[1]?.input?.text ?? "";
    expect(brief).toContain("Add a CSV export with quoted fields.");
    expect(brief).toContain("CSV export includes a header row");
    expect(brief).toContain("Fields with commas are quoted");
    expect(env.messages.filter((m) => m.sessionId === specSession)).toEqual([]);
  });

  it("routes requested changes to the spec agent and returns the resubmitted spec to approval", async () => {
    const steps = specSetup({ specProvider: false });
    const id = featureItem();
    await steps.tick();
    const originalBuilder = feature(id).builderSessionId as string;
    expect(env.repo.get(originalBuilder).provider).toBe("claude");
    await env.factory.submitAnalysis(env.repo.get(originalBuilder), {
      decision: "implement",
      summary: "First spec",
      spec: "Export a table.",
      acceptanceCriteria: ["Exports rows"],
    });
    expect(feature(id).specApproval?.state).toBe("pending");
    await env.setStatus(originalBuilder, "idle");
    await env.factory.setMode(env.project.id, {
      mode: "software_factory",
      limits: env.project.factoryLimits,
      tuning: { specProvider: "opencode", specModel: "opencode-go/opus" },
    });

    await env.factory.decideSpec(env.project.id, id, {
      decision: "request_changes",
      feedback: "Cover quoted commas in the spec.",
    });
    await steps.tick();

    const specSession = feature(id).builderSessionId as string;
    expect(specSession).not.toBe(originalBuilder);
    expect(env.starts).toHaveLength(2);
    expect(env.starts[1]).toMatchObject({ provider: "opencode", model: "opencode-go/opus" });
    expect(env.starts[1]?.input?.text).toContain("Cover quoted commas in the spec.");
    expect(env.starts[1]?.input?.text).toContain("Export a table.");
    expect(env.starts[1]?.input?.text).toContain("Exports rows");

    await env.factory.submitAnalysis(env.repo.get(specSession), {
      decision: "implement",
      summary: "Revised spec",
      spec: "Export CSV with quoting.",
      acceptanceCriteria: ["Quoted commas are escaped"],
    });
    expect(feature(id)).toMatchObject({
      builderSessionId: specSession,
      specApproval: { state: "pending" },
    });
    expect(env.starts).toHaveLength(2);
  });

  it("keeps approval and revisions on the same session when Specs by is Automatic", async () => {
    const steps = specSetup({ specProvider: false });
    const id = featureItem();
    await steps.tick();
    const builder = feature(id).builderSessionId as string;
    expect(env.starts[0]).toMatchObject({ provider: "claude" });
    await env.factory.submitAnalysis(env.repo.get(builder), {
      decision: "implement",
      summary: "Spec",
      spec: "Export a table.",
      acceptanceCriteria: ["Exports rows"],
    });
    await env.setStatus(builder, "idle");

    await env.factory.decideSpec(env.project.id, id, {
      decision: "request_changes",
      feedback: "Include headers.",
    });
    await steps.tick();
    expect(feature(id).builderSessionId).toBe(builder);
    expect(env.starts).toHaveLength(1);
    expect(env.messages.at(-1)).toMatchObject({ sessionId: builder });
    expect(env.messages.at(-1)?.text).toContain("Include headers.");

    await env.factory.submitAnalysis(env.repo.get(builder), {
      decision: "implement",
      summary: "Revised spec",
      spec: "Export with headers.",
      acceptanceCriteria: ["Includes headers"],
    });
    await env.setStatus(builder, "idle");
    await env.factory.decideSpec(env.project.id, id, { decision: "approve" });
    await steps.tick();
    expect(feature(id).builderSessionId).toBe(builder);
    expect(env.starts).toHaveLength(1);
    const implement = env.messages.at(-1);
    expect(implement).toMatchObject({ sessionId: builder });
    expect(implement?.text).toContain("Export with headers.");
    expect(implement?.text).toContain("Includes headers");
  });
});
