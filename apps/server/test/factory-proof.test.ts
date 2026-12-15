import type { MergeCheck, MergeCheckName, MergeCheckState } from "@codeden/contracts";
import { afterEach, expect, it } from "vitest";
import type { NewFactoryItem } from "../src/services/factory/store";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;

afterEach(() => {
  env?.close();
});

const { enable } = factorySteps(() => env);

const at = (day: number) => `2026-01-${String(day).padStart(2, "0")}T10:00:00.000Z`;
const check = (
  name: MergeCheckName,
  state: MergeCheckState,
  detail: string | null = null,
): MergeCheck => ({
  name,
  state,
  detail,
  escalate: false,
  at: at(1),
});
const prRef = (number: number, state: "open" | "merged" | "closed") => ({
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  state,
});

/** A finished item in scripted state, as the loop left it. */
function finished(title: string, patch: Partial<NewFactoryItem>) {
  return env.factory.data.createItem({
    projectId: env.project.id,
    workKey: `issue:${title.length}`,
    title,
    summary: title,
    source: "issue",
    stage: "merged",
    checks: [],
    ...patch,
  });
}

it("proof lists finished work with its checks, keeping merged and live apart", async () => {
  env = createFactoryEnv();
  await enable();

  const live = finished("Live work", {
    stage: "merged",
    pr: prRef(11, "merged"),
    checks: [check("ci", "pass"), check("review", "skipped", "Reviews are off")],
    note: null,
    mergedAt: at(10),
    finishedAt: at(10),
  });
  const watching = finished("Still landing", {
    stage: "watching",
    pr: prRef(12, "merged"),
    checks: [check("ci", "pass")],
    note: "Merged; watching CI on the default branch",
    mergedAt: at(11),
    finishedAt: null,
  });
  const personMerged = finished("Merged by a person", {
    stage: "merged",
    pr: prRef(13, "merged"),
    checks: [check("ci", "pass")],
    note: "Merged on GitHub",
    mergedAt: at(12),
    finishedAt: at(12),
  });
  const mainRed = finished("Revert still red", {
    stage: "merged",
    source: "revert",
    pr: prRef(14, "merged"),
    checks: [],
    note: "CI still fails after the revert (ci)",
    mergedAt: at(13),
    finishedAt: at(13),
  });
  const reverted = finished("Broke main", {
    stage: "reverted",
    pr: prRef(15, "merged"),
    checks: [check("ci", "fail", "CI failed: tests")],
    reason: "CI on main failed after the merge",
    mergedAt: at(14),
    finishedAt: at(14),
  });
  const noPr = finished("No pull request", {
    stage: "failed",
    pr: null,
    checks: [],
    reason: "The builder finished without a pull request",
    finishedAt: at(15),
  });
  // Not finished: never listed.
  finished("Still building", { stage: "building", pr: null, checks: [] });

  const proof = env.factory.proof();
  const byId = new Map(proof.entries.map((e) => [e.itemId, e]));

  expect(byId.get(live.id)).toMatchObject({
    projectId: env.project.id,
    projectName: env.project.name,
    delivery: "live",
    pr: prRef(11, "merged"),
  });
  expect(byId.get(live.id)?.checks).toEqual([
    check("ci", "pass"),
    check("review", "skipped", "Reviews are off"),
  ]);
  // Merged, but CI on the default branch has not passed: not live, never merged-as-live.
  expect(byId.get(watching.id)).toMatchObject({ delivery: "merged_waiting_main_ci" });
  expect(byId.get(personMerged.id)).toMatchObject({ delivery: "merged_live_unchecked" });
  expect(byId.get(mainRed.id)).toMatchObject({ delivery: "merged_main_red" });
  expect(byId.get(reverted.id)).toMatchObject({ delivery: "reverted" });
  // No PR and no checks: listed plainly, with neither invented.
  expect(byId.get(noPr.id)).toMatchObject({ delivery: "not_merged", pr: null, checks: [] });

  // Newest finish (or merge, while watching) first.
  expect(proof.entries.map((e) => e.itemId)).toEqual([
    noPr.id,
    reverted.id,
    mainRed.id,
    personMerged.id,
    watching.id,
    live.id,
  ]);
});

it("proof is empty until factory work finishes", async () => {
  env = createFactoryEnv();
  await enable();
  finished("Still building", { stage: "building", pr: null, checks: [] });
  expect(env.factory.proof()).toEqual({ entries: [] });
});
