import { describe, expect, it } from "vitest";
import {
  AppTestDefinition,
  AppTestRun,
  AppTestRunnerResult,
  AppTestRunRequest,
  AppTestStep,
  ProjectConfigFile,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: T) =>
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);

const steps = [
  { kind: "goto", url: "http://localhost:5173/" },
  { kind: "click", ref: "e3" },
  { kind: "click", text: "Sign in" },
  { kind: "fill", ref: "e4", text: "ada@example.com" },
  { kind: "fill", label: "Password", text: "hunter2" },
  { kind: "assertText", text: "Welcome back" },
  { kind: "assertSelector", selector: "main.dashboard", timeoutMs: 5_000 },
  { kind: "assertStatusBelow", status: 400 },
  { kind: "assertNoConsoleErrors", level: "error", timeoutMs: 5_000 },
  { kind: "screenshot", name: "dashboard-1" },
] as const;

describe("app test contracts", () => {
  it("round-trips every step kind", () => {
    for (const step of steps) roundTrip(AppTestStep, step);
  });

  it("click and fill name exactly one target", () => {
    expect(AppTestStep.safeParse({ kind: "click" }).success).toBe(false);
    expect(AppTestStep.safeParse({ kind: "click", ref: "e1", text: "both" }).success).toBe(false);
    expect(AppTestStep.safeParse({ kind: "fill", text: "x" }).success).toBe(false);
    expect(
      AppTestStep.safeParse({ kind: "fill", ref: "e1", label: "both", text: "x" }).success,
    ).toBe(false);
  });

  it("keeps screenshot names to a slug", () => {
    expect(AppTestStep.safeParse({ kind: "screenshot", name: "home" }).success).toBe(true);
    expect(AppTestStep.safeParse({ kind: "screenshot", name: "../escape" }).success).toBe(false);
  });

  it("round-trips a run, its request and the runner's answer", () => {
    const run = {
      id: "run-1",
      sessionId: "s1",
      projectId: "p1",
      state: "failed" as const,
      steps: [
        { index: 0, kind: "goto" as const, status: "passed" as const, durationMs: 120 },
        {
          index: 1,
          kind: "assertText" as const,
          status: "failed" as const,
          detail: 'Text "Welcome" did not appear within 15s',
          durationMs: 15_000,
        },
        { index: 2, kind: "screenshot" as const, status: "skipped" as const, durationMs: 0 },
      ],
      screenshotRefs: ["a1"],
      screenshots: [
        { name: "dashboard-1", artifactId: "a1", width: 1280, height: 800, bytes: 20_000 },
      ],
      consoleSummary: { total: 3, errors: 1, warnings: 0 },
      networkFailures: [
        { method: "GET", url: "http://localhost:5173/api", status: 500, failure: null },
      ],
      startedAt: "2026-12-14T10:00:00.000Z",
      endedAt: "2026-12-14T10:00:15.500Z",
      error: undefined,
    };
    roundTrip(AppTestRun, run);
    roundTrip(AppTestRunRequest, { url: "http://localhost:5173/", steps: [steps[0]] });
    roundTrip(AppTestRunnerResult, {
      state: run.state,
      steps: run.steps,
      screenshots: [{ name: "dashboard-1", width: 1280, height: 800, bytes: 20_000 }],
      consoleSummary: run.consoleSummary,
      networkFailures: run.networkFailures,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
    });
    roundTrip(AppTestDefinition, {
      name: "home",
      url: "http://localhost:5173/",
      steps: [steps[0], steps[5]],
    });
  });

  it("is an optional project config key", () => {
    const saved = { steps: [{ kind: "assertText", text: "Hi" }] };
    expect(ProjectConfigFile.parse({ appTest: saved }).appTest).toEqual(saved);
    expect(ProjectConfigFile.parse({}).appTest).toBeUndefined();
    expect(ProjectConfigFile.safeParse({ appTest: { steps: [] } }).success).toBe(false);
  });
});
