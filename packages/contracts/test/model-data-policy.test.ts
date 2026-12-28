import { describe, expect, it } from "vitest";
import {
  ModelInfo,
  modelEligibleForProject,
  modelMayTrain,
  Project,
  projectAllowsOpenModelsOnPrivate,
  projectBlocksTraining,
  SessionStartMeta,
  UpdateProjectRequest,
} from "../src";
import { sampleProject } from "./fixtures";

function roundTrip<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
  const first = schema.parse(value);
  const second = schema.parse(JSON.parse(JSON.stringify(first)));
  expect(second).toEqual(first);
  return second;
}

// #10: every model carries a data-use label (unknown when unstated), and a project blocks
// models that may train by default, failing closed when the setting is absent.
describe("model data-use policy (#10)", () => {
  it("labels a model unknown when no policy was stated, so older payloads still parse", () => {
    const base = { id: "some-model", label: "Some model", efforts: [] };
    expect(ModelInfo.parse(base).dataPolicy).toEqual({
      training: "unknown",
      retention: "unknown",
      source: null,
      checkedAt: null,
    });
    expect(modelMayTrain(ModelInfo.parse(base))).toBe(false);
  });

  it("round-trips a may-train label with its source and check date", () => {
    const model = roundTrip(ModelInfo, {
      id: "free-model",
      label: "Free model",
      efforts: [],
      dataPolicy: {
        training: "may-train",
        retention: "kept",
        source: "https://example.com/data-use",
        checkedAt: "2026-12-13",
      },
    });
    expect(modelMayTrain(model)).toBe(true);
    expect(model.dataPolicy.source).toBe("https://example.com/data-use");
  });

  it("defaults queueOnOverlap to false for older project events and round-trips its patch", () => {
    const { queueOnOverlap: _old, ...rest } = sampleProject;
    expect(Project.parse(rest).queueOnOverlap).toBe(false);
    expect(roundTrip(UpdateProjectRequest, { queueOnOverlap: true })).toEqual({
      queueOnOverlap: true,
    });
    expect(UpdateProjectRequest.safeParse({ queueOnOverlap: "yes" }).success).toBe(false);
  });

  it("fills missing label fields with unknown on parse", () => {
    const model = ModelInfo.parse({
      id: "m",
      label: "M",
      efforts: [],
      dataPolicy: { training: "no-train" },
    });
    expect(model.dataPolicy).toEqual({
      training: "no-train",
      retention: "unknown",
      source: null,
      checkedAt: null,
    });
    expect(modelMayTrain(model)).toBe(false);
    expect(modelMayTrain(undefined)).toBe(false);
  });

  it("blocks training models by default, so older projects fail closed", () => {
    const { blockTrainingModels: _b, ...rest } = sampleProject;
    expect(Project.parse(rest).blockTrainingModels).toBe(true);
    expect(projectBlocksTraining(Project.parse(rest))).toBe(true);
    expect(projectBlocksTraining(null)).toBe(true);
    expect(projectBlocksTraining({})).toBe(true);
    expect(projectBlocksTraining({ blockTrainingModels: false })).toBe(false);
  });

  it("round-trips a project that allows training models and rejects a non-boolean", () => {
    expect(roundTrip(Project, { ...sampleProject, blockTrainingModels: false })).toMatchObject({
      blockTrainingModels: false,
    });
    expect(Project.safeParse({ ...sampleProject, blockTrainingModels: "off" }).success).toBe(false);
  });

  it("is changed through the project update request", () => {
    expect(roundTrip(UpdateProjectRequest, { blockTrainingModels: false })).toEqual({
      blockTrainingModels: false,
    });
    expect(UpdateProjectRequest.safeParse({ blockTrainingModels: "no" }).success).toBe(false);
  });

  // #81: the opt-in is the same setting read the other way — only an explicit `false` turns
  // it on, so unset/null stays off (the #10 fail-closed default).
  it("allows open/free models only on an explicit opt-in (#81)", () => {
    expect(projectAllowsOpenModelsOnPrivate({ blockTrainingModels: false })).toBe(true);
    expect(projectAllowsOpenModelsOnPrivate({ blockTrainingModels: true })).toBe(false);
    expect(projectAllowsOpenModelsOnPrivate({})).toBe(false);
    expect(projectAllowsOpenModelsOnPrivate(null)).toBe(false);
    expect(projectAllowsOpenModelsOnPrivate(undefined)).toBe(false);
  });

  it("makes a may-train model eligible only where the project opted in (#81)", () => {
    const mayTrain = ModelInfo.parse({
      id: "free",
      label: "Free",
      efforts: [],
      dataPolicy: { training: "may-train" },
    });
    const safe = ModelInfo.parse({
      id: "safe",
      label: "Safe",
      efforts: [],
      dataPolicy: { training: "no-train" },
    });
    expect(modelEligibleForProject({ blockTrainingModels: true }, mayTrain)).toBe(false);
    expect(modelEligibleForProject({}, mayTrain)).toBe(false);
    expect(modelEligibleForProject(null, mayTrain)).toBe(false);
    expect(modelEligibleForProject({ blockTrainingModels: false }, mayTrain)).toBe(true);
    expect(modelEligibleForProject({ blockTrainingModels: true }, safe)).toBe(true);
    expect(modelEligibleForProject({ blockTrainingModels: true }, undefined)).toBe(true);
  });

  it("records the training label a session started with, absent on older starts", () => {
    const base = {
      workspaceMode: "worktree",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    };
    expect(SessionStartMeta.parse(base).modelTraining).toBeUndefined();
    expect(roundTrip(SessionStartMeta, { ...base, modelTraining: "unknown" })).toMatchObject({
      modelTraining: "unknown",
    });
    expect(SessionStartMeta.safeParse({ ...base, modelTraining: "sometimes" }).success).toBe(false);
  });

  it("round-trips the may-train opt-in audit record on a session (#81)", () => {
    const base = {
      workspaceMode: "worktree",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
    };
    expect(SessionStartMeta.parse(base).mayTrainAllowed).toBeUndefined();
    const record = {
      projectId: "p1",
      projectName: "widgets",
      provider: "fake",
      model: "free-model",
      at: "2026-12-14T10:00:00.000Z",
    };
    expect(roundTrip(SessionStartMeta, { ...base, mayTrainAllowed: record })).toMatchObject({
      mayTrainAllowed: record,
    });
    expect(
      SessionStartMeta.safeParse({ ...base, mayTrainAllowed: { ...record, model: 3 } }).success,
    ).toBe(false);
  });
});
