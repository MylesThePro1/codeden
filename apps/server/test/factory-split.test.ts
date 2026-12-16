import {
  type FactoryItem,
  FactoryTuning,
  type FactoryTuningPatch,
  ModelInfo,
} from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { builderWanted } from "../src/services/factory/agent-choice";
import { parseSplit, SPLIT_SYSTEM } from "../src/services/factory/split";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

let env: FactoryEnv;
afterEach(async () => {
  await env?.close();
});

const PARTS = [
  {
    title: "Store saved searches and expose the API",
    summary: "Persist saved searches per user and expose list, create and delete.",
    type: "feature",
    acceptanceCriteria: [
      "Saved searches persist per user",
      "The API lists, creates and deletes them",
    ],
    labels: ["backend"],
    dependsOn: [],
  },
  {
    title: "Build the saved-search picker",
    summary: "The picker, with loading and empty states.",
    type: "feature",
    acceptanceCriteria: ["The picker lists saved searches", "Loading and empty states show"],
    labels: ["ui"],
    dependsOn: [0],
  },
  {
    title: "Document saved searches",
    summary: "Document the feature in the README.",
    type: "docs",
    acceptanceCriteria: ["The README documents saved searches"],
    labels: [],
    dependsOn: [0],
  },
];

const TUNING: FactoryTuningPatch = {
  splitIssues: "auto" as const,
  splitGuidance: "Split UI and backend work when each has its own acceptance criteria.",
  labelClassifiers: [
    {
      label: "ui",
      criterion: "The primary deliverable changes what users see or how they interact.",
    },
  ],
  builderLabelRules: [{ label: "ui", provider: "codex", model: "opus-5-5", effort: null }],
  builderProvider: "claude",
};

/** Script the utility model: classification answers feature; the split call answers `parts`. */
function scriptModel(parts: unknown = PARTS) {
  let splitCalls = 0;
  env.model = async (system) => {
    if (system === SPLIT_SYSTEM) {
      splitCalls++;
      return JSON.stringify({ parts });
    }
    return '{"type":"feature","confidence":"high","rationale":"New behaviour"}';
  };
  return () => splitCalls;
}

const models = () => {
  env.models.claude = [ModelInfo.parse({ id: "sonnet", label: "Sonnet", isDefault: true })];
  env.models.codex = [ModelInfo.parse({ id: "opus-5-5", label: "Opus 5.5", isDefault: true })];
};

describe("splitting mixed issues (#649)", () => {
  it("splits a trusted mixed issue into typed children the parent only tracks", async () => {
    env = createFactoryEnv({ limits: { trustedAuthors: ["alice"] } });
    const { enable, tick, item } = factorySteps(() => env);
    models();
    const splitCalls = scriptModel();
    await enable("software_factory", { tuning: TUNING });
    const parent = env.gh.openIssue({
      projectId: env.project.id,
      title: "Add saved searches",
      author: "alice",
      body: "Users should save searches, with a picker in the UI and docs.",
    });
    await tick();

    const parentItem = item(
      (
        env.factory.data
          .items(env.project.id)
          .find((i) => i.issue?.number === parent.number) as FactoryItem
      ).id,
    );
    expect(parentItem).toMatchObject({ stage: "backlog", type: "feature" });
    expect(parentItem.note).toMatch(
      /^Split into #\d+ for its feature work, #\d+ for its feature work, #\d+ for its docs work; tracking only/,
    );
    expect(parentItem.builderSessionId).toBeNull();

    const children = env.factory.data
      .items(env.project.id)
      .filter((i) => i.parentItemId === parentItem.id)
      .sort((a, b) => (a.issue?.number ?? 0) - (b.issue?.number ?? 0));
    expect(children.map((c) => c.type)).toEqual(["feature", "feature", "docs"]);
    expect(children.every((c) => c.trust === "trusted" && c.stage !== "candidate")).toBe(true);
    const [backend, ui, docs] = children as [FactoryItem, FactoryItem, FactoryItem];
    expect(ui.dependsOn).toEqual([backend.issue?.number]);
    expect(docs.dependsOn).toEqual([backend.issue?.number]);
    expect(backend.dependsOn ?? []).toEqual([]);

    // Labels are judged per child: ui only on the picker, never inherited by the backend.
    const labelsOf = (n: number) => env.gh.issue(env.project.id, n)?.labels ?? [];
    expect(labelsOf(ui.issue?.number ?? -1)).toContain("ui");
    expect(labelsOf(backend.issue?.number ?? -1)).not.toContain("ui");
    expect(labelsOf(docs.issue?.number ?? -1)).toContain("factory:docs");
    expect(
      env.gh.comments.some(
        (c) => c.number === parent.number && /split into 3 tracked issues/.test(c.body),
      ),
    ).toBe(true);

    // Only the prerequisite's builder starts; dependents wait for it.
    expect(env.starts.map((s) => s.issue?.number)).toEqual([backend.issue?.number]);
    expect(env.starts[0]).toMatchObject({ provider: "claude" });
    expect(item(ui.id).note).toMatch(/Waiting for issue/);
    expect(splitCalls()).toBe(1);

    // The prerequisite is ready: the ui child builds on its label rule's builder.
    env.factory.data.updateItem(backend.id, (i) => ({ ...i, stage: "watching" }));
    await env.setStatus(backend.builderSessionId as string, "idle");
    await tick();
    const uiStart = env.starts.find((s) => s.issue?.number === ui.issue?.number);
    expect(uiStart).toMatchObject({ provider: "codex", model: "opus-5-5" });
    expect(item(ui.id)).toMatchObject({ stage: "building", builderLabelRule: "ui" });
    expect(env.starts.some((s) => s.issue?.number === docs.issue?.number)).toBe(true);

    // Every child merged: the parent settles as done.
    for (const child of [ui, docs]) {
      env.factory.data.updateItem(child.id, (i) => ({ ...i, stage: "watching" }));
    }
    await tick();
    expect(item(parentItem.id)).toMatchObject({ stage: "merged" });
    expect(item(parentItem.id).mergedAt).toBeTruthy();
  });

  it("parks split children while the parent issue is held, and starts none of an untrusted issue", async () => {
    env = createFactoryEnv({ limits: { trustedAuthors: ["alice"] } });
    const { enable, tick, item } = factorySteps(() => env);
    models();
    scriptModel();
    await enable("software_factory", { tuning: TUNING });
    const held = env.gh.openIssue({
      projectId: env.project.id,
      title: "Add saved searches",
      author: "alice",
      body: "Storage, picker and docs.",
    });
    const stranger = env.gh.openIssue({
      projectId: env.project.id,
      title: "Add everything",
      author: "mallory",
      body: "Storage, picker and docs.",
    });
    await tick();
    const all = env.factory.data.items(env.project.id);
    const parent = all.find((i) => i.issue?.number === held.number) as FactoryItem;
    const children = all.filter((i) => i.parentItemId === parent.id);
    expect(children).toHaveLength(3);
    // The untrusted issue was never split or started.
    const strangerItem = all.find((i) => i.issue?.number === stranger.number) as FactoryItem;
    expect(strangerItem).toMatchObject({ stage: "ignored", trust: "untrusted" });
    expect(all.some((i) => i.parentItemId === strangerItem.id)).toBe(false);
    expect(env.starts.some((s) => s.issue?.number === stranger.number)).toBe(false);

    const backend = children.find((c) => c.title.startsWith("Store")) as FactoryItem;
    const ui = children.find((c) => c.title.startsWith("Build")) as FactoryItem;
    env.factory.data.updateItem(backend.id, (i) => ({ ...i, stage: "watching" }));
    await env.setStatus(backend.builderSessionId as string, "idle");
    await env.gh.labelIssue(env.project.id, held.number, ["factory:hold"]);
    await tick();
    // The hold on the parent parks its waiting children: no ui builder starts.
    expect(item(ui.id).stage).toBe("backlog");
    expect(env.starts.some((s) => s.issue?.number === ui.issue?.number)).toBe(false);

    await env.gh.unlabelIssue(env.project.id, held.number, ["factory:hold"]);
    await tick();
    expect(item(ui.id).stage).toBe("building");
  });

  it("keeps admitted work admitted through a split: children inherit the parent's trust", async () => {
    env = createFactoryEnv();
    const { enable, tick, item } = factorySteps(() => env);
    models();
    scriptModel();
    await enable("software_factory", { tuning: TUNING });
    const ext = env.gh.openIssue({
      projectId: env.project.id,
      title: "Add saved searches",
      author: "mallory",
      body: "Storage, picker and docs.",
    });
    await tick();
    const parent = env.factory.data
      .items(env.project.id)
      .find((i) => i.issue?.number === ext.number) as FactoryItem;
    await env.factory.admit(env.project.id, { itemId: parent.id }, "pm");
    await tick();
    const admitted = item(parent.id);
    const children = env.factory.data
      .items(env.project.id)
      .filter((i) => i.parentItemId === parent.id);
    expect(children.length).toBeGreaterThanOrEqual(2);
    expect(children.every((c) => c.trust === "admitted")).toBe(true);
    expect(admitted.note).toMatch(/^Split into/);
  });

  it("does not split when the project keeps issues whole", async () => {
    env = createFactoryEnv();
    const { enable, tick } = factorySteps(() => env);
    models();
    const splitCalls = scriptModel();
    await enable("software_factory", { tuning: { builderProvider: "claude" } });
    const issue = env.gh.openIssue({
      projectId: env.project.id,
      title: "Add saved searches",
      author: "codeden",
      body: "Storage, picker and docs.",
    });
    await tick();
    expect(splitCalls()).toBe(0);
    const only = env.factory.data
      .items(env.project.id)
      .find((i) => i.issue?.number === issue.number) as FactoryItem;
    expect(only.stage).toBe("building");
    expect(env.factory.data.items(env.project.id).some((i) => i.parentItemId === only.id)).toBe(
      false,
    );
  });

  it("reuses already-filed children when identification retries after a filing failure", async () => {
    env = createFactoryEnv();
    const { enable, tick, item } = factorySteps(() => env);
    models();
    scriptModel();
    await enable("software_factory", { tuning: TUNING });
    const parent = env.gh.openIssue({
      projectId: env.project.id,
      title: "Add saved searches",
      author: "codeden",
      body: "Storage, picker and docs.",
    });
    const original = env.gh.createIssue.bind(env.gh);
    let calls = 0;
    env.gh.createIssue = async (projectId, req) => {
      calls++;
      if (calls === 2) throw new Error("GitHub is having a moment (502)");
      return original(projectId, req);
    };
    await tick();
    await tick();
    const parentItem = env.factory.data
      .items(env.project.id)
      .find((i) => i.issue?.number === parent.number) as FactoryItem;
    expect(item(parentItem.id).note).toMatch(/^Split into/);
    const filed = env.gh.issues.filter((i) => i.body?.includes("codeden:factory-split"));
    expect(filed).toHaveLength(3);
    expect(
      env.factory.data.items(env.project.id).filter((i) => i.parentItemId === parentItem.id),
    ).toHaveLength(3);
  });
});

describe("builder routing by label (#649)", () => {
  it("reads the issue's labels when the build starts, so a correction while queued counts", async () => {
    env = createFactoryEnv();
    const { enable, tick, item } = factorySteps(() => env);
    models();
    await enable("software_factory", {
      tuning: {
        builderProvider: "claude",
        builderLabelRules: [{ label: "ui", provider: "codex", model: "opus-5-5", effort: null }],
      },
    });
    const issue = env.gh.openIssue({
      projectId: env.project.id,
      title: "Picker polish",
      author: "codeden",
    });
    const queued = env.factory.data.createItem({
      projectId: env.project.id,
      workKey: `issue:${issue.number}`,
      title: issue.title,
      summary: "Polish the picker.",
      source: "issue",
      stage: "backlog",
      type: "feature",
      issue: { number: issue.number, url: issue.url, title: issue.title },
    });
    await env.gh.labelIssue(env.project.id, issue.number, ["ui"]);
    await tick();
    expect(env.starts).toHaveLength(1);
    expect(env.starts[0]).toMatchObject({ provider: "codex", model: "opus-5-5" });
    expect(item(queued.id).builderLabelRule).toBe("ui");
  });

  it("falls back to the usual builder when the rule's provider is not offered", async () => {
    env = createFactoryEnv({ providers: ["claude"] });
    const { enable, tick, item } = factorySteps(() => env);
    models();
    await enable("software_factory", {
      tuning: {
        builderProvider: "claude",
        builderLabelRules: [{ label: "ui", provider: "codex", model: "opus-5-5", effort: null }],
      },
    });
    const issue = env.gh.openIssue({
      projectId: env.project.id,
      title: "Picker polish",
      author: "codeden",
      labels: ["ui"],
    });
    await tick();
    await tick();
    const started = env.factory.data
      .items(env.project.id)
      .find((i) => i.issue?.number === issue.number) as FactoryItem;
    expect(item(started.id).stage).toBe("building");
    expect(env.starts[0]?.provider).toBe("claude");
  });

  it("picks the first matching rule, ahead of the docs builder, case-insensitively", () => {
    const tuning = FactoryTuning.parse({
      builderProvider: "claude",
      docsBuilderProvider: "codex",
      docsBuilderModel: "mini",
      builderLabelRules: [
        { label: "ui", provider: "codex", model: "opus-5-5" },
        { label: "backend", provider: "claude", model: "sonnet" },
      ],
    });
    expect(builderWanted({ type: "feature" }, tuning, ["UI"])).toMatchObject({
      provider: "codex",
      model: "opus-5-5",
      labelRule: "ui",
    });
    expect(builderWanted({ type: "docs" }, tuning, ["backend", "ui"]).labelRule).toBe("ui");
    expect(builderWanted({ type: "docs" }, tuning, ["backend"]).labelRule).toBe("backend");
    expect(builderWanted({ type: "docs" }, tuning, [])).toMatchObject({
      provider: "codex",
      model: "mini",
    });
    expect(builderWanted({ type: "feature" }, tuning, ["other"])).toMatchObject({
      provider: "claude",
    });
  });
});

describe("the split plan itself", () => {
  it("sanitises the plan: holds and type labels out, forward dependencies out, criteria required", () => {
    const plan = parseSplit(
      JSON.stringify({
        parts: [
          {
            title: "API work",
            summary: "The API.",
            type: "FEATURE",
            acceptanceCriteria: ["API works"],
            labels: ["factory:hold", "factory:feature", "backend"],
            dependsOn: [1, 0],
          },
          {
            title: "Picker work",
            summary: "The picker.",
            type: "feature",
            acceptanceCriteria: ["Picker works"],
            labels: ["ui"],
            dependsOn: [0],
          },
        ],
      }),
    );
    expect(plan).toHaveLength(2);
    expect(plan?.[0]?.labels).toEqual(["backend"]);
    expect(plan?.[0]?.dependsOn).toEqual([]);
    expect(plan?.[1]?.dependsOn).toEqual([0]);
    expect(
      parseSplit(
        JSON.stringify({
          parts: [
            { title: "No criteria", type: "bug", acceptanceCriteria: [] },
            { title: "Fine", type: "docs", acceptanceCriteria: ["x"] },
          ],
        }),
      ),
    ).toBeNull();
    expect(parseSplit("not json")).toBeNull();
    expect(parseSplit(null)).toBeNull();
  });
});
