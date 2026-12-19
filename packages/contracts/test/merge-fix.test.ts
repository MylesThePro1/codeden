import { describe, expect, it } from "vitest";
import {
  EventEnvelope,
  MERGE_FIX_MAX_ROUNDS,
  MergeFixReport,
  MergeFixRun,
  mergeFixIsActive,
  mergeFixProtectedRulesFor,
  mergeFixProtectedStop,
} from "../src";

const ts = "2026-12-14T10:00:00.000Z";

const run: MergeFixRun = {
  id: "mergefix-1",
  projectId: "p1",
  prNumber: 42,
  pr: { number: 42, url: "https://github.com/acme/widgets/pull/42", state: "open" },
  headBranch: "codeden/fix",
  baseBranch: "main",
  state: "fixing",
  step: "resolving",
  conflictedPaths: ["src/registry.ts"],
  protectedStop: null,
  reason: null,
  reasonDetail: null,
  failingCheck: null,
  forcePushed: false,
  attempts: 1,
  maxRounds: MERGE_FIX_MAX_ROUNDS,
  mergeMethod: "squash",
  sessionId: "s1",
  startHeadSha: "abc123",
  startedAt: ts,
  updatedAt: ts,
  endedAt: null,
};

describe("MergeFixRun / MergeFixReport round-trips", () => {
  it("parses a live run and every terminal shape", () => {
    expect(MergeFixRun.parse(run)).toEqual(run);
    expect(mergeFixIsActive(run)).toBe(true);
    for (const [state, extra] of [
      ["merged", { step: "done", endedAt: ts }],
      ["still_conflicting", { reason: "checks_red", failingCheck: "pnpm test", endedAt: ts }],
      ["still_conflicting", { reason: "protected", endedAt: ts }],
      ["still_conflicting", { reason: "detection_failed", endedAt: ts }],
      ["aborted", { reason: "aborted", endedAt: ts }],
      ["queued", { reason: "branch_in_use", sessionId: "other" }],
    ] as const) {
      const parsed = MergeFixRun.parse({ ...run, state, ...extra });
      expect(parsed.state).toBe(state);
      expect(mergeFixIsActive(parsed)).toBe(state === "queued");
      expect(JSON.parse(JSON.stringify(parsed))).toEqual(parsed);
    }
  });

  it("defaults attempts, maxRounds and forcePushed, and carries a protected stop", () => {
    const minimal = {
      id: "mergefix-2",
      projectId: "p1",
      prNumber: 7,
      pr: { number: 7, url: "https://github.com/acme/widgets/pull/7", state: "open" },
      headBranch: "feat",
      baseBranch: "main",
      state: "still_conflicting",
      step: "resolving",
      sessionId: null,
      startedAt: ts,
      updatedAt: ts,
    };
    const parsed = MergeFixRun.parse(minimal);
    expect(parsed).toMatchObject({
      attempts: 1,
      maxRounds: 3,
      forcePushed: false,
      conflictedPaths: [],
    });

    const stopped = MergeFixRun.parse({
      ...run,
      state: "still_conflicting",
      reason: "protected",
      protectedStop: { paths: ["apps/server/drizzle/0001_x.sql"], rules: ["migration files"] },
      endedAt: ts,
    });
    expect(stopped.protectedStop?.paths).toEqual(["apps/server/drizzle/0001_x.sql"]);
  });

  it("round-trips through the persisted event envelope", () => {
    const envelope = EventEnvelope.parse({
      seq: 9,
      sessionId: "s1",
      ts,
      type: "merge_fix.updated",
      payload: { mergeFix: run },
    });
    expect(envelope.type).toBe("merge_fix.updated");
    if (envelope.type === "merge_fix.updated") expect(envelope.payload.mergeFix).toEqual(run);
    expect(MergeFixReport.parse({ step: "pushing", forcePushed: true })).toEqual({
      step: "pushing",
      forcePushed: true,
    });
  });
});

describe("the merge-fix stop-list", () => {
  it("stops migration snapshots and shipped SQL, DESIGN.md and contract sources", () => {
    for (const path of [
      "apps/server/drizzle/0007_new.sql",
      "apps/server/drizzle/meta/0007_snapshot.json",
      "drizzle/0001_init.sql",
      "packages/db/drizzle/schema.sql",
      "apps/api/migrations/0042_add_users.sql",
      "docs/DESIGN.md",
      "DOCS/Design.md",
      "packages/contracts/src/github.ts",
    ]) {
      expect(mergeFixProtectedStop([path]), path).not.toBeNull();
      expect(mergeFixProtectedRulesFor(path).length, path).toBeGreaterThan(0);
    }
  });

  it("does not stop ordinary code, tests or docs", () => {
    for (const path of [
      "src/registry.ts",
      "apps/web/src/components/shell/panel.tsx",
      "packages/contracts/test/github.test.ts",
      "docs/github.md",
      "apps/server/src/services/github/merge-fix-service.ts",
      "migrations-guide.md",
    ]) {
      expect(mergeFixProtectedStop([path]), path).toBeNull();
    }
  });

  it("reads a protected path the way the file system names it", () => {
    for (const path of [
      "./docs/DESIGN.md",
      "docs/DESIGN.md/",
      "docs/../docs/DESIGN.md",
      "docs//DESIGN.md",
      "./apps/server/drizzle/meta/../meta/_journal.json",
    ]) {
      expect(mergeFixProtectedStop([path]), path).not.toBeNull();
    }
  });

  it.runIf(process.platform === "win32")("reads a backslash path", () => {
    expect(mergeFixProtectedStop(["docs\\DESIGN.md"])).not.toBeNull();
    expect(mergeFixProtectedStop(["apps\\server\\drizzle\\0007_new.sql"])).not.toBeNull();
  });

  it("does not stop a path beside a protected one", () => {
    for (const path of [
      "docs/DESIGN.md.bak",
      "mydocs/design.md",
      "docs/design.mdx",
      "apps/server/drizzle-guide.md",
    ]) {
      expect(mergeFixProtectedStop([path]), path).toBeNull();
    }
  });

  it("names only the protected paths and dedupes them", () => {
    const stop = mergeFixProtectedStop([
      "src/app.ts",
      "apps/server/drizzle/meta/_journal.json",
      "apps/server/drizzle/meta/_journal.json",
      "./docs/DESIGN.md".replace("./", ""),
    ]);
    expect(stop?.paths).toEqual(["apps/server/drizzle/meta/_journal.json", "docs/DESIGN.md"]);
    expect(stop?.rules.length).toBeGreaterThanOrEqual(2);
  });
});
