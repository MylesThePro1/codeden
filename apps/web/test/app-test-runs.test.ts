import type { AppTestRun } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { latestAppTestRun } from "../src/lib/app-test";

const run = (id: string, startedAt: string) => ({ id, startedAt }) as AppTestRun;

const runs = [
  run("new", "2026-12-15T10:02:00.000Z"),
  run("mid", "2026-12-15T10:01:00.000Z"),
  run("old", "2026-12-15T10:00:00.000Z"),
];

describe("the app test result the panel shows", () => {
  it("shows the newest recorded run", () => {
    expect(latestAppTestRun(runs, null)?.id).toBe("new");
    expect(latestAppTestRun([], null)).toBeUndefined();
  });

  it("never brings an older run back after the newest is dismissed", () => {
    expect(latestAppTestRun(runs, "2026-12-15T10:02:00.000Z")).toBeUndefined();
  });

  it("shows a run newer than the dismissed one", () => {
    expect(latestAppTestRun(runs, "2026-12-15T10:01:00.000Z")?.id).toBe("new");
  });
});
