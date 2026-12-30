import {
  FactoryLimits,
  FactoryTuning,
  type MergeCheck,
  type ProviderInfo,
  type ReviewVerdict,
  SetAutonomyModeRequest,
} from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { chooseAgent, supportedEffort } from "../src/services/factory/agent-choice";
import { NO_USABLE_MODEL } from "../src/services/factory/availability";
import { CONFLICTS_DETAIL, evaluateChecks, notAuthorFixable } from "../src/services/factory/checks";
import type { FactoryPr } from "../src/services/factory/github-port";
import { matchesGlob } from "../src/services/factory/globs";
import {
  budgetExceeded,
  freeSlots,
  mayBuild,
  mayMerge,
  protectedHits,
  queueOrder,
  shouldPause,
} from "../src/services/factory/policy";
import { pickReviewer } from "../src/services/factory/reviewer-choice";
import { parseVision, VISION_TEMPLATE } from "../src/services/factory/vision";

const limits = FactoryLimits.parse({
  maxConcurrentSessions: 2,
  maxMergesPerDay: 3,
  dailyBudget: { usd: 5, tokens: 1_000_000 },
  pauseAfterConsecutiveFailures: 2,
  protectedPaths: ["infra/**"],
});

const approve: ReviewVerdict = {
  verdict: "approve",
  summary: "Looks good",
  criteria: [{ criterion: "works", met: true }],
  vision: { aligned: true },
  tests: { adequate: true },
  security: { concerns: [] },
  lessons: [],
};

function pr(patch: Partial<FactoryPr> = {}): FactoryPr {
  return {
    ref: { number: 7, url: "https://github.com/acme/app/pull/7", state: "open" },
    title: "Add a counter",
    body: "Fixes #3\n\n## Test results\n- `pnpm test`: 12 passed",
    headSha: "abc",
    headBranch: "codeden/counter",
    checks: "success",
    failedChecks: [],
    mergeable: "mergeable",
    additions: 40,
    deletions: 3,
    files: ["src/counter.ts", "test/counter.test.ts"],
    ...patch,
  };
}

function checks(patch: Partial<Parameters<typeof evaluateChecks>[0]> = {}) {
  return evaluateChecks({
    pr: pr(),
    issueTitle: "Add a counter",
    review: approve,
    approvedHead: patch.pr?.headSha ?? "abc",
    reviewer: "codex",
    type: "feature",
    evidence: null,
    testOutput: null,
    audit: null,
    auditConfigured: false,
    ciTimedOut: true,
    limits,
    tuning: FactoryTuning.parse({}),
    largeChange: null,
    areas: { globs: ["**/auth/**"], topics: ["payments"] },
    now: new Date().toISOString(),
    ...patch,
  });
}

describe("factory policy (§10.1)", () => {
  it("enforces the daily budget, slots, merge cap and pause threshold", () => {
    expect(budgetExceeded({ usd: 4.99, tokens: 10 }, limits)).toBeNull();
    expect(budgetExceeded({ usd: 5, tokens: 10 }, limits)).toMatch(/daily budget/);
    expect(budgetExceeded({ usd: 0, tokens: 1_000_000 }, limits)).toMatch(/token budget/);
    expect(freeSlots(1, limits)).toBe(1);
    expect(freeSlots(3, limits)).toBe(0);
    expect(mayBuild(2, 0, limits)).toBe(true);
    expect(mayBuild(2, 1, limits)).toBe(false);
    expect(mayMerge(2, limits)).toBe(true);
    expect(mayMerge(3, limits)).toBe(false);
    expect(shouldPause(1, limits)).toBe(false);
    expect(shouldPause(2, limits)).toBe(true);
  });

  it("queues repairs of main, then people's issues by age, then the scout's by priority", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 10, 11, 14, min)).toISOString();
    const queued = [
      { id: "scout normal", source: "discovery", score: 0.6, createdAt: at(1), dueAt: null },
      { id: "person later", source: "issue", score: null, createdAt: at(5), dueAt: null },
      { id: "scout high", source: "discovery", score: 0.9, createdAt: at(2), dueAt: null },
      { id: "failed check", source: "failed_check", score: 0.9, createdAt: at(9), dueAt: null },
      { id: "person earlier", source: "issue", score: null, createdAt: at(0), dueAt: null },
    ] as const;
    expect([...queued].sort((a, b) => queueOrder(a, b, new Date(at(10)))).map((i) => i.id)).toEqual(
      ["failed check", "person earlier", "person later", "scout high", "scout normal"],
    );
  });

  it("reviews on the agent that built the change until another is chosen", () => {
    const pick = (provider: string | null, available: string[], gone = "not installed") =>
      pickReviewer({
        author: { provider, model: "big" },
        tuning: FactoryTuning.parse({}),
        available,
        unavailable: [{ provider: "claude", reason: gone, until: null }],
      });
    const itself = { wait: false, provider: "claude", model: "big", effort: null, note: null };
    expect(pick("claude", ["claude", "codex"])).toEqual(itself);
    expect(pick(null, ["codex"])).toMatchObject({ provider: "codex", model: null });
    // At its limit it is waited for. One that is gone for good isn't.
    expect(pick("claude", ["codex"], "at its usage limit")).toEqual({
      wait: true,
      note: "Waiting: claude is at its usage limit",
      provider: "claude",
    });
    expect(pick("claude", ["codex"])).toMatchObject({ provider: "codex", model: null });
  });

  it("reviews on another provider when the builder's has no model left that can run", () => {
    const pick = (why: { reason: string; until: string | null }) =>
      pickReviewer({
        author: { provider: "opencode", model: "a" },
        tuning: FactoryTuning.parse({}),
        available: ["pi"],
        unavailable: [{ provider: "opencode", ...why }],
      });
    expect(pick(NO_USABLE_MODEL)).toMatchObject({ wait: false, provider: "pi" });
    expect(pick({ reason: "at its usage limit", until: null })).toMatchObject({
      wait: true,
      provider: "opencode",
    });
  });

  it("moves a reviewer to another model of its provider when its model is limited", () => {
    const pick = (usable: string[]) =>
      pickReviewer({
        author: { provider: "claude", model: null },
        tuning: FactoryTuning.parse({
          reviewerProvider: "opencode",
          reviewerModel: "a",
          reviewerEffort: "high",
        }),
        available: ["opencode", "codex"],
        unavailable: [],
        usableModels: (p) => (p === "opencode" ? usable : [null]),
      });
    // Its own model first, with the effort the settings ask.
    expect(pick(["a", "b"])).toMatchObject({ provider: "opencode", model: "a", effort: "high" });
    // Its model is at a limit: the next model of the same provider, without the effort.
    expect(pick(["b"])).toMatchObject({ provider: "opencode", model: "b", effort: null });
    // None of its models can run: the fallback takes another provider.
    expect(pick([])).toMatchObject({ provider: "codex" });
  });

  it("takes turns through the reviewer list", () => {
    const pick = (turn: number) =>
      pickReviewer({
        author: { provider: "claude", model: null },
        tuning: FactoryTuning.parse({
          reviewerProvider: "opencode",
          reviewerModels: [{ provider: "codex", model: "gpt-5.5" }],
        }),
        available: ["opencode", "codex"],
        unavailable: [],
        turn,
      });
    expect(pick(0)).toMatchObject({ provider: "opencode" });
    expect(pick(1)).toMatchObject({ provider: "codex", model: "gpt-5.5" });
  });

  it("falls back from an unavailable reviewer as the settings say", () => {
    const limited = [{ provider: "codex", reason: "at its usage limit", until: null }];
    const pick = (patch: object, available = ["claude"]) =>
      pickReviewer({
        author: { provider: "claude", model: "claude-opus-5-5" },
        tuning: FactoryTuning.parse({ reviewerProvider: "codex", ...patch }),
        available,
        unavailable: limited,
      });
    // `builder` (the default): the builder's provider and model, with the reason.
    expect(pick({})).toMatchObject({
      wait: false,
      provider: "claude",
      model: "claude-opus-5-5",
      note: expect.stringMatching(/codex is at its usage limit; .*builder's provider/),
    });
    expect(pick({ reviewerFallback: "wait" })).toEqual({
      wait: true,
      note: "Waiting: codex is at its usage limit. Re-checked every tick; change it in Settings → Factory → Agents (Reviewer provider/model) if that is wrong.",
      provider: "codex",
    });
    expect(pick({ reviewerFallback: "any" }, ["claude", "opencode"])).toMatchObject({
      provider: "opencode",
      model: null,
    });
    // The configured provider, model and effort, when available; a fallback drops the effort.
    const chosen = { reviewerProvider: "opencode", reviewerModel: "big", reviewerEffort: "high" };
    expect(pick(chosen, ["claude", "opencode"])).toMatchObject({
      provider: "opencode",
      model: "big",
      effort: "high",
      note: null,
    });
    expect(pick(chosen, ["claude"])).toMatchObject({ provider: "claude", effort: null });
    // It doesn't move on to whatever else is installed: only `any` does.
    expect(pick({}, ["claude", "opencode"])).toMatchObject({
      provider: "claude",
      model: "claude-opus-5-5",
      note: expect.stringMatching(/codex is at its usage limit/),
    });
    // Nothing available: wait, naming why each loaded provider can't run (#58).
    expect(pick({}, [])).toMatchObject({
      wait: true,
      note: "Waiting: no review provider available: codex is at its usage limit. Re-checked every tick; change it in Settings → Factory → Agents (Reviewer provider/model) if that is wrong.",
    });
    // Nothing reported at all (the runner still loading): say so, and that it re-checks.
    expect(
      pickReviewer({
        author: { provider: "claude", model: null },
        tuning: FactoryTuning.parse({}),
        available: [],
        unavailable: [],
      }),
    ).toMatchObject({
      wait: true,
      note: expect.stringContaining("the runner hasn't reported any providers yet"),
    });
  });

  it("never starts on a custom or removed model with unknown free status", () => {
    const global = [
      { id: "global-1", label: "Global 1", efforts: [], isDefault: true, free: true },
    ];
    const ctx = {
      sessions: {
        providers: () => ["opencode"],
        registered: () => ["opencode"],
        placement: () => ({}),
        unavailable: () => [],
        models: () => global,
        modelUnavailable: () => null,
        provider: () => ({ id: "opencode", models: global, capabilities: {} }),
        displayName: (id: string) => id,
      },
      settings: {
        get: () => ({
          providers: { agent: { provider: "auto" } },
          models: { custom: { opencode: [{ id: "vendor/custom" }] } },
        }),
      },
    } as never;
    const project = { id: "p1" } as never;
    // A custom id has no free marker (unknown), so the listed free default runs instead.
    expect(
      chooseAgent(ctx, project, { provider: "opencode", model: "vendor/custom" }, "builder"),
    ).toMatchObject({ provider: "opencode", model: "global-1" });
    // A truly removed model is skipped too.
    expect(
      chooseAgent(ctx, project, { provider: "opencode", model: "gone" }, "builder"),
    ).toMatchObject({ provider: "opencode", model: "global-1" });
  });

  it("starts a chosen effort only on a model that offers it (#693)", () => {
    const provider = {
      capabilities: { reasoningEffort: true },
      models: [
        { id: "default", label: "Default", efforts: ["low", "medium", "high"] },
        { id: "opus", resolvedId: "claude-opus-5-5", label: "Opus", efforts: ["high", "max"] },
        { id: "haiku", label: "Haiku", efforts: [] },
      ],
    } as unknown as Pick<ProviderInfo, "capabilities" | "models">;
    expect(supportedEffort(provider, "opus", "max")).toBe("max");
    // A full id counts as the alias that runs it; the provider's default as its default model.
    expect(supportedEffort(provider, "claude-opus-5-5", "max")).toBe("max");
    expect(supportedEffort(provider, null, "medium")).toBe("medium");
    expect(supportedEffort(provider, null, "max")).toBeNull();
    expect(supportedEffort(provider, "haiku", "high")).toBeNull();
    const none = { ...provider, capabilities: { reasoningEffort: false } } as typeof provider;
    expect(supportedEffort(none, "opus", "max")).toBeNull();
    // Before the runner reports the provider, the provider decides.
    expect(supportedEffort(undefined, "opus", "max")).toBe("max");
  });

  it("matches protected globs and topics", () => {
    expect(matchesGlob("src/auth/login.ts", "**/auth/**")).toBe(true);
    expect(matchesGlob("auth/x.ts", "**/auth/**")).toBe(true);
    expect(matchesGlob("src/author.ts", "**/auth/**")).toBe(false);
    expect(matchesGlob("LICENSE", "LICENSE")).toBe(true);
    expect(matchesGlob("docs/LICENSE", "LICENSE")).toBe(true);
    expect(matchesGlob("infra/main.tf", "infra/**")).toBe(true);
    // A path is read the way the file system names it before matching.
    expect(matchesGlob("./infra/../infra/main.tf/", "infra/**")).toBe(true);
    expect(matchesGlob("Docs/DESIGN.md", "docs/design.md")).toBe(true);
    for (const beside of ["infra/main.tf.bak", "myinfra/main.tf", "infra/main.tfx"]) {
      expect(matchesGlob(beside, "infra/main.tf"), beside).toBe(false);
    }
    const hits = protectedHits({
      files: ["src/auth/login.ts", "infra/main.tf", "src/ok.ts", ".github/workflows/deploy.yml"],
      text: "Change payments flow",
      limits,
      areas: { globs: ["**/auth/**"], topics: ["payments", "licensing"] },
    });
    expect(hits.paths.map((h) => h.path)).toEqual([
      "src/auth/login.ts",
      "infra/main.tf",
      ".github/workflows/deploy.yml",
    ]);
    expect(hits.topics).toEqual(["payments"]);
    const deploysAllowed = protectedHits({
      files: [".github/workflows/deploy.yml"],
      text: "",
      limits: { ...limits, allowDeploys: true },
      areas: { globs: [], topics: [] },
    });
    expect(deploysAllowed.paths).toEqual([]);
  });

  it.runIf(process.platform === "win32")("reads a backslash path as a path", () => {
    expect(matchesGlob("infra\\main.tf", "infra/**")).toBe(true);
    expect(matchesGlob(".CODEDEN\\project.json", ".codeden/**")).toBe(true);
  });

  it("parses the vision template into sections and protected areas", () => {
    const v = parseVision(VISION_TEMPLATE);
    expect(v.goals.length).toBeGreaterThan(0);
    expect(v.qualityBar).toContain("CI is green before merge");
    expect(v.protectedAreas.globs).toEqual(
      expect.arrayContaining(["**/auth/**", "**/migrations/**", ".github/workflows/**", "LICENSE"]),
    );
    expect(v.protectedAreas.topics).toEqual(["payments", "licensing"]);
    // Topics imply paths too.
    expect(v.protectedAreas.globs).toEqual(expect.arrayContaining(["**/billing/**"]));
    const custom = parseVision("## Protected areas\n- src/secrets/* — keys\n- Data migrations\n");
    expect(custom.protectedAreas.globs).toEqual(
      expect.arrayContaining(["src/secrets/*", "**/migrations/**"]),
    );
    expect(custom.protectedAreas.topics).toEqual(["data migrations"]);
  });

  it("requires limits for factory modes in the request shape and reads the old mode id", () => {
    expect(SetAutonomyModeRequest.parse({ mode: "dark_factory" }).limits).toBeUndefined();
    expect(SetAutonomyModeRequest.safeParse({ mode: "yolo" }).success).toBe(false);
    // "autopilot" was the software factory's id before 0.6.
    expect(SetAutonomyModeRequest.parse({ mode: "autopilot" }).mode).toBe("software_factory");
  });
});

describe("merge checks (§10.1 step 4)", () => {
  it("pass when CI, review, tests, security and size are green", () => {
    const r = checks();
    expect(r.outcome).toBe("pass");
    expect(Object.fromEntries(r.checks.map((c) => [c.name, c.state]))).toEqual({
      protected_paths: "pass",
      size: "pass",
      ci: "pass",
      review: "pass",
      owner_comment: "skipped",
      tests: "pass",
      test_results: "pass",
      security: "pass",
      ui_evidence: "skipped",
    });
  });

  it("blocks the merge when the newest owner comment is newer than the head", () => {
    const read = (at: string, headAt = "2026-06-01T00:00:00.000Z") => ({
      comment: {
        number: 7,
        author: "myles",
        at,
        url: "https://github.com/acme/app/pull/7#issuecomment-1",
        body: "Hold on, this changes the API\n\nmore detail",
      },
      headAt,
    });
    const check = (r: ReturnType<typeof read>) =>
      checks({ ownerComment: r }).checks.find((c) => c.name === "owner_comment");
    expect(check(read("2026-05-01T00:00:00.000Z"))).toMatchObject({
      state: "pass",
      escalate: false,
    });
    const blocked = checks({ ownerComment: read("2026-06-02T00:00:00.000Z") });
    expect(blocked.outcome).toBe("escalate");
    expect(blocked.checks.find((c) => c.name === "owner_comment")).toMatchObject({
      state: "fail",
      escalate: true,
    });
    const detail = check(read("2026-06-02T00:00:00.000Z"))?.detail ?? "";
    expect(detail).toContain("@myles");
    expect(detail).toContain("Hold on, this changes the API");
    expect(detail).toContain("https://github.com/acme/app/pull/7#issuecomment-1");
    // Unreadable waits for the next tick; no comment passes.
    expect(
      checks({ ownerComment: null }).checks.find((c) => c.name === "owner_comment"),
    ).toMatchObject({ state: "pending" });
    expect(
      checks({ ownerComment: { comment: null, headAt: null } }).checks.find(
        (c) => c.name === "owner_comment",
      ),
    ).toMatchObject({ state: "pass" });
  });

  it("wait for the reviewer and for CI", () => {
    expect(checks({ review: null }).outcome).toBe("pending");
    expect(checks({ pr: pr({ checks: "pending" }) }).outcome).toBe("pending");
    expect(checks({ pr: pr({ checks: "none" }), ciTimedOut: false }).outcome).toBe("pending");
  });

  it("never takes absent CI as a pass while Require CI is on", () => {
    const ci = (r: ReturnType<typeof checks>) => r.checks.find((c) => c.name === "ci");
    expect(
      ci(checks({ pr: pr({ checks: "none" }), ciAbsent: true, ciTimedOut: false })),
    ).toMatchObject({ state: "pending" });
    // Even once the grace period is over, it is a failure for a person, never a pass.
    expect(ci(checks({ pr: pr({ checks: "none" }), ciAbsent: true }))).toMatchObject({
      state: "fail",
    });
    expect(
      ci(
        checks({
          pr: pr({ checks: "none" }),
          ciAbsent: true,
          ciTimedOut: false,
          tuning: FactoryTuning.parse({ requireCi: false }),
        }),
      ),
    ).toMatchObject({ state: "skipped", detail: "No CI configured for this pull request" });
  });

  it("wait for a rebase while the PR has merge conflicts, and say when CI never started", () => {
    const ci = (r: ReturnType<typeof checks>) => r.checks.find((c) => c.name === "ci");
    // Conflicts: GitHub runs no CI, so "no checks" (even long after) waits for the rebase.
    const conflicted = checks({ pr: pr({ checks: "none", mergeable: "conflicting" }) });
    expect(conflicted.outcome).toBe("pending");
    expect(ci(conflicted)).toMatchObject({ state: "pending", detail: CONFLICTS_DETAIL });
    expect(checks({ pr: pr({ mergeable: "conflicting" }) }).outcome).toBe("pending");
    // Red CI on a conflicting PR still fails: the revise round rebases as well.
    expect(
      checks({ pr: pr({ checks: "failure", failedChecks: ["test"], mergeable: "conflicting" }) })
        .outcome,
    ).toBe("fail");
    // No checks yet on a clean PR: waiting for CI on that head, then a clear reason.
    const waiting = ci(
      checks({ pr: pr({ checks: "none", headSha: "e461580ab" }), ciTimedOut: false }),
    );
    expect(waiting?.state).toBe("pending");
    const never = ci(checks({ pr: pr({ checks: "none", headSha: "e461580ab" }) }));
    expect(never?.state).toBe("fail");
    expect(notAuthorFixable(never as MergeCheck)).toBe(true);
    expect(notAuthorFixable({ ...(never as MergeCheck), detail: "CI failed: test" })).toBe(false);
  });

  it("fail on red CI, missing CI, missing tests, a rejected review, size and missing screenshots", () => {
    const failed = (r: ReturnType<typeof checks>) =>
      r.checks.filter((c) => c.state === "fail").map((c) => c.name);
    expect(failed(checks({ pr: pr({ checks: "failure", failedChecks: ["test"] }) }))).toEqual([
      "ci",
    ]);
    expect(failed(checks({ pr: pr({ checks: "none" }) }))).toEqual(["ci"]);
    expect(failed(checks({ pr: pr({ files: ["src/counter.ts"] }) }))).toEqual(["tests"]);
    expect(
      failed(
        checks({
          review: { ...approve, verdict: "request_changes", summary: "Missing edge case" },
        }),
      ),
    ).toEqual(["review"]);
    expect(failed(checks({ pr: pr({ additions: 5_000 }) }))).toEqual(["size"]);
    const ui = checks({
      pr: pr({ files: ["src/Button.tsx", "test/button.test.ts"] }),
      evidence: false,
    });
    expect(failed(ui)).toEqual(["ui_evidence"]);
    expect(
      checks({ pr: pr({ files: ["src/Button.tsx", "test/button.test.ts"] }), evidence: true })
        .outcome,
    ).toBe("pass");
    expect(
      failed(
        checks({ review: { ...approve, security: { concerns: ["SQL injection in query()"] } } }),
      ),
    ).toEqual(["security"]);
    expect(
      failed(
        checks({ auditConfigured: true, audit: { ok: false, detail: "1 high vulnerability" } }),
      ),
    ).toEqual(["security"]);
  });

  it("accepts a PR-body-referenced committed screenshot when attach_evidence is unavailable", () => {
    const failed = (r: ReturnType<typeof checks>) =>
      r.checks.filter((c) => c.state === "fail").map((c) => c.name);
    const uiPr = pr({
      files: ["src/Button.tsx", "test/button.test.ts", "docs/images/button.png"],
      body: "Fixes #3\n\n## Test results\n- `pnpm test`: 12 passed\n\n![button](docs/images/button.png)",
    });
    const pass = checks({ pr: uiPr, evidence: false });
    expect(pass.outcome).toBe("pass");
    expect(pass.checks.find((c) => c.name === "ui_evidence")).toMatchObject({
      state: "pass",
      detail: "Screenshot committed in PR: docs/images/button.png",
    });

    // Still fails when UI changed and no evidence anywhere.
    expect(
      failed(
        checks({
          pr: pr({
            files: ["src/Button.tsx", "test/button.test.ts"],
            body: "Fixes #3\n\n## Test results\n- `pnpm test`: 12 passed",
          }),
          evidence: false,
        }),
      ),
    ).toEqual(["ui_evidence"]);

    // A body reference to an image not in the changed files is not evidence.
    expect(
      failed(
        checks({
          pr: pr({
            files: ["src/Button.tsx", "test/button.test.ts"],
            body: "Fixes #3\n\n## Test results\n- `pnpm test`: 12 passed\n\n![old](docs/images/old.png)",
          }),
          evidence: false,
        }),
      ),
    ).toEqual(["ui_evidence"]);
  });

  it("runs the project's checks on the Tests check when the gate uses them (#105)", () => {
    const tests = (patch: Partial<Parameters<typeof checks>[0]>) =>
      checks(patch).checks.find((c) => c.name === "tests");
    const gate = (result: { ok: boolean; detail: string } | null, commands = ["pnpm test"]) => ({
      mode: "instead" as const,
      commands,
      result,
      waiting: null,
    });
    // Off (absent): today's check, unchanged.
    expect(tests({})).toMatchObject({ state: "pass", detail: "1 test files changed" });
    // Passing: the usual detail, plus the project checks.
    expect(
      tests({ projectChecks: gate({ ok: true, detail: "1 project check passed" }) }),
    ).toMatchObject({ state: "pass", detail: "1 test files changed; Project checks passed (1)" });
    // Failing: the failing command is named, with its output.
    expect(
      tests({
        projectChecks: gate({
          ok: false,
          detail: "Project check failed: `pnpm test` (exit 1): 2 tests failed",
        }),
      }),
    ).toMatchObject({
      state: "fail",
      detail: "Project check failed: `pnpm test` (exit 1): 2 tests failed",
    });
    // Running: pending, with its place in the build line.
    expect(
      tests({
        projectChecks: {
          ...gate(null),
          waiting: "Waiting for a build slot (next in line)",
        },
      }),
    ).toMatchObject({ state: "pending", detail: "Waiting for a build slot (next in line)" });
    // Pressure keeps the project-line position and makes the resource blocker explicit.
    const pressureWait = {
      ...gate(null),
      waiting:
        "Waiting for a build slot (next in line); CPU pressure (CPU 92%); work starts automatically when the machine recovers",
    };
    expect(tests({ projectChecks: pressureWait })).toMatchObject({
      state: "pending",
      detail: pressureWait.waiting,
    });
    // Opted in, nothing configured: said, never a silent pass.
    expect(tests({ projectChecks: gate(null, []) })).toMatchObject({
      state: "skipped",
      detail: "Project checks are not configured in .codeden/project.json",
    });
    // A real test-adequacy failure is never hidden by the project checks' state.
    expect(
      tests({ pr: pr({ files: ["src/counter.ts"] }), projectChecks: gate(null, []) }),
    ).toMatchObject({ state: "fail" });
  });

  it("escalate changes to protected areas instead of merging", () => {
    const r = checks({ pr: pr({ files: ["src/auth/session.ts", "test/a.test.ts"] }) });
    expect(r.outcome).toBe("escalate");
    expect(r.checks.find((c) => c.name === "protected_paths")).toMatchObject({
      state: "fail",
      escalate: true,
    });
    expect(checks({ pr: pr({ title: "Rework payments" }) }).outcome).toBe("escalate");
  });

  it("accept docs-only changes without tests", () => {
    expect(checks({ pr: pr({ files: ["README.md"] }) }).outcome).toBe("pass");
  });

  it("need test results for code changes: in the PR description or attached", () => {
    const bare = pr({ body: "Fixes #3" });
    const state = (r: ReturnType<typeof checks>) =>
      r.checks.find((c) => c.name === "test_results")?.state;
    expect(state(checks({ pr: bare, testOutput: null }))).toBe("pending");
    expect(state(checks({ pr: bare, testOutput: false }))).toBe("fail");
    expect(state(checks({ pr: bare, testOutput: true }))).toBe("pass");
    expect(state(checks({ pr: pr({ body: "Fixes #3", files: ["README.md"] }) }))).toBe("skipped");
  });

  it("skip the agent review for docs-only changes in the docs pipeline, never for code", () => {
    const docs = checks({ type: "docs", review: null, pr: pr({ files: ["docs/guide.md"] }) });
    expect(docs.outcome).toBe("pass");
    expect(docs.checks.find((c) => c.name === "review")?.state).toBe("skipped");
    // A "docs" item that changes code is reviewed like anything else.
    expect(checks({ type: "docs", review: null }).outcome).toBe("pending");
    // Other pipelines always wait for the reviewer.
    expect(
      checks({ type: "bug", review: null, pr: pr({ files: ["docs/guide.md"] }) }).outcome,
    ).toBe("pending");
  });
});
