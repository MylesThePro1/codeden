import { FactoryTuning } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { builderWanted, specAgentWanted } from "../src/services/factory/agent-choice";

describe("Specs by routing (#582)", () => {
  const tuning = FactoryTuning.parse({
    builderProvider: "claude",
    builderModel: "sonnet",
    specProvider: "opencode",
    specModel: "opencode-go/opus",
  });

  it("routes a feature item at the Analyze step to the spec agent", () => {
    expect(builderWanted({ type: "feature" }, tuning)).toMatchObject({
      provider: "opencode",
      model: "opencode-go/opus",
    });
  });

  it("keeps the builder agent when the feature already has an investigation (Implement step)", () => {
    expect(
      builderWanted(
        { type: "feature", investigation: { kind: "analysis", outcome: "implement" } as never },
        tuning,
      ),
    ).toMatchObject({ provider: "claude", model: "sonnet" });
  });

  it("routes a requested feature spec revision to the spec agent", () => {
    expect(
      specAgentWanted(
        {
          type: "feature",
          investigation: { kind: "analysis", outcome: "implement" } as never,
          specApproval: { state: "changes_requested" } as never,
        },
        tuning,
      ),
    ).toMatchObject({ provider: "opencode", model: "opencode-go/opus" });
  });

  it("keeps an approved feature implementation on the builder agent", () => {
    expect(
      builderWanted(
        {
          type: "feature",
          investigation: { kind: "analysis", outcome: "implement" } as never,
          specApproval: { state: "approved" } as never,
        },
        tuning,
      ),
    ).toMatchObject({ provider: "claude", model: "sonnet" });
  });

  it("leaves bugs on the builder agent", () => {
    expect(builderWanted({ type: "bug" }, tuning)).toMatchObject({
      provider: "claude",
      model: "sonnet",
    });
  });

  it("leaves docs on the builder/docs agent", () => {
    const docsTuning = FactoryTuning.parse({
      ...tuning,
      docsBuilderProvider: "codex",
      docsBuilderModel: "mini",
    });
    expect(builderWanted({ type: "docs" }, docsTuning)).toMatchObject({
      provider: "codex",
      model: "mini",
    });
  });

  it("keeps the builder agent when 'Specs by' is unset (auto)", () => {
    const auto = FactoryTuning.parse({
      builderProvider: "claude",
      builderModel: "sonnet",
      specProvider: "auto",
    });
    expect(builderWanted({ type: "feature" }, auto)).toMatchObject({
      provider: "claude",
      model: "sonnet",
    });
  });
});
