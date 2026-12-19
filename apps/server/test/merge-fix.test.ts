import { MERGE_FIX_MAX_ROUNDS, Settings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
const P = "p-gh";
const HEAD = "codeden/fix-conflicts";

beforeEach(() => {
  env = createGithubEnv();
  env.service.start({ sync: false });
});
afterEach(() => env.close());

/** Poll a condition the event subscription settles (no fixed sleeps for product timers). */
async function waitUntil(probe: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 250 && !probe(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!probe()) throw new Error(`timed out waiting for ${what}`);
}

/** A conflicting PR, synced into the projection. Its number is 1 in a fresh env. */
async function conflictingPr(): Promise<number> {
  const pr = env.gh.addPr(HEAD, {}, { mergeable: "CONFLICTING" });
  await env.service.syncNow(P);
  expect(env.service.listPrs(P)[0]).toMatchObject({ number: pr.number, mergeable: "conflicting" });
  return pr.number;
}

let tick = 0;
/** Play the fixer agent's `finish` with a fresh, increasing result timestamp. */
function finish(sessionId: string, outcome: "success" | "blocked" | "failed", summary: string) {
  const at = `2026-12-14T10:00:${String(10 + tick++).padStart(2, "0")}.000Z`;
  env.repo.update(sessionId, (s) => ({ ...s, result: { outcome, summary, at } }));
}

const mergeRequests = () => env.gh.requests.filter((r) => r.path.endsWith("/pulls/1/merge"));
const runOf = (n: number) => env.service.mergeFix.latestForPr(P, n);

describe("autogo merge-conflict fixing (#130)", () => {
  it("conflicted Merge click starts exactly one fixer, union-resolves, pushes, and merges when green", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    expect(first).toMatchObject({ merged: false, sha: null });
    expect(first.mergeFix).toMatchObject({
      state: "fixing",
      step: "fetching",
      attempts: 1,
      maxRounds: MERGE_FIX_MAX_ROUNDS,
      prNumber: n,
      headBranch: HEAD,
    });
    expect(env.mergeFixStarts).toHaveLength(1);
    const start = env.mergeFixStarts[0];
    expect(start?.workKey).toBe(`pr:${n}`);
    expect(start?.workspace).toMatchObject({ mode: "worktree", branch: HEAD });
    const brief = start?.input?.text ?? "";
    expect(brief).toContain("merge the latest `origin/main`");
    expect(brief).toContain("union both sides for additive registries");
    expect(brief).toContain("apps/server/drizzle/**");
    expect(brief).toContain("docs/DESIGN.md");
    expect(brief).toContain("report_merge_fix");
    const sessionId = first.mergeFix?.sessionId as string;
    expect(sessionId).toBeTruthy();

    // A second click while fixing is a no-op returning the same run — never a second fixer.
    const second = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    expect(second.mergeFix?.id).toBe(first.mergeFix?.id);
    expect(env.mergeFixStarts).toHaveLength(1);
    expect(mergeRequests()).toHaveLength(0);

    // The fixer reports the union resolution, pushes (head moves, PR clean, checks green)…
    await env.service.reportMergeFix(sessionId, {
      step: "resolving",
      conflictedPaths: ["src/registry.ts", "apps/web/src/panels.tsx"],
    });
    expect(runOf(n)).toMatchObject({
      step: "resolving",
      conflictedPaths: ["src/registry.ts", "apps/web/src/panels.tsx"],
    });
    env.gh.touch(n, (i) => {
      if (!i.pr) return;
      i.pr.mergeable = "MERGEABLE";
      i.pr.headSha = "sha-resolved";
      i.pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
    });
    finish(sessionId, "success", "Merged main and unioned src/registry.ts; checks passed; pushed.");

    await waitUntil(() => runOf(n)?.state === "merged", "run merged");
    expect(runOf(n)).toMatchObject({ state: "merged", step: "done", forcePushed: false });
    expect(mergeRequests()).toHaveLength(1);
    expect(mergeRequests()[0]?.body).toMatchObject({ merge_method: "squash", sha: "sha-resolved" });
  });

  it("red checks stop after the bounded rounds, naming the failing check, without a force-push", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    env.gh.touch(n, (i) => {
      if (!i.pr) return;
      i.pr.mergeable = "MERGEABLE";
      i.pr.headSha = "sha-resolved";
      i.pr.checks = [{ name: "pnpm test", status: "COMPLETED", conclusion: "FAILURE" }];
    });

    // Each finished round with red checks spends the next follow-up, up to the cap.
    for (let round = 1; round < MERGE_FIX_MAX_ROUNDS; round++) {
      finish(sessionId, "success", "Resolved and pushed; local checks red.");
      await env.service.mergeFix.settle(first.mergeFix?.id as string);
      expect(runOf(n)).toMatchObject({ state: "fixing", attempts: round + 1 });
      expect(env.mergeFixSends.at(-1)?.text).toContain(
        `round ${round + 1} of ${MERGE_FIX_MAX_ROUNDS}`,
      );
    }
    finish(sessionId, "success", "Resolved and pushed; checks still red.");
    await env.service.mergeFix.settle(first.mergeFix?.id as string);

    expect(runOf(n)).toMatchObject({
      state: "still_conflicting",
      reason: "checks_red",
      failingCheck: "pnpm test",
      attempts: MERGE_FIX_MAX_ROUNDS,
      forcePushed: false,
    });
    expect(env.mergeFixSends).toHaveLength(MERGE_FIX_MAX_ROUNDS - 1);
    expect(mergeRequests()).toHaveLength(0);
  });

  it("a protected-path conflict stops before pushing, names the files, and leaves the branch unchanged", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    const headBefore = env.gh.issues.get(n)?.pr?.headSha;

    const reported = await env.service.reportMergeFix(sessionId, {
      step: "resolving",
      conflictedPaths: ["src/app.ts", "apps/server/drizzle/meta/0007_snapshot.json"],
    });
    expect(reported).toMatchObject({
      state: "still_conflicting",
      reason: "protected",
      protectedStop: { paths: ["apps/server/drizzle/meta/0007_snapshot.json"] },
    });
    expect(reported?.reasonDetail).toContain("migration");

    // The push gate refuses the fixer outright; nothing reaches the runner's git.push.
    await expect(
      env.service.createPullRequest(sessionId, { title: "Fix conflicts of #1" }),
    ).rejects.toMatchObject({ code: "merge_fix_protected" });
    expect(env.runnerCalls.filter((c) => c.name === "git.push")).toHaveLength(0);
    expect(env.gh.issues.get(n)?.pr?.headSha).toBe(headBefore);
    expect(env.gh.issues.get(n)?.pr?.mergeable).toBe("CONFLICTING");

    // The agent's abort + blocked finish cannot resurrect the run.
    finish(
      sessionId,
      "blocked",
      "Conflict in apps/server/drizzle/meta/0007_snapshot.json; aborted the merge.",
    );
    await env.service.mergeFix.settle(first.mergeFix?.id as string);
    expect(runOf(n)).toMatchObject({ state: "still_conflicting", reason: "protected" });
  });

  it("an aborted fixer reports the abort with a clean worktree and the branch unchanged", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    await env.service.reportMergeFix(sessionId, {
      step: "resolving",
      conflictedPaths: ["src/app.ts"],
    });
    env.dirtyFiles = [];
    finish(
      sessionId,
      "blocked",
      "Could not resolve src/app.ts safely; merge aborted, nothing pushed.",
    );
    await env.service.mergeFix.settle(first.mergeFix?.id as string);

    const run = runOf(n);
    expect(run).toMatchObject({ state: "aborted", reason: "aborted" });
    expect(run?.reasonDetail).toContain("merge aborted");
    expect(run?.reasonDetail).toContain("worktree is clean");
    expect(env.gh.issues.get(n)?.pr?.headSha).toBe("sha-codeden/fix-conflicts-1");
    expect(mergeRequests()).toHaveLength(0);
  });

  it("a branch in use by another session queues instead of racing, then starts when it clears", async () => {
    const n = await conflictingPr();
    const blocker = env.addSession({
      branch: HEAD,
      status: "running",
      workKey: `issue:9`,
      purpose: "Original work on the branch",
    });
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    expect(first.mergeFix).toMatchObject({
      state: "queued",
      reason: "branch_in_use",
      sessionId: null,
      blockedBySessionId: blocker.id,
    });
    expect(env.mergeFixStarts).toHaveLength(0);

    // The blocker is not the fixer: it cannot report, push-note or force-note as this run.
    expect(await env.service.reportMergeFix(blocker.id, { step: "pushing" })).toBeNull();
    env.service.mergeFix.notePushed(blocker.id);
    await env.service.mergeFix.noteForcePushed(blocker.id);
    expect(runOf(n)).toMatchObject({
      state: "queued",
      step: "queued",
      sessionId: null,
      blockedBySessionId: blocker.id,
      forcePushed: false,
    });

    env.repo.update(blocker.id, (s) => ({ ...s, status: "completed" }));
    await waitUntil(() => env.mergeFixStarts.length === 1, "queued fixer starts");
    expect(runOf(n)).toMatchObject({ state: "fixing", step: "fetching" });
    expect(runOf(n)?.sessionId).toBeTruthy();
    expect(runOf(n)?.sessionId).not.toBe(blocker.id);
  });

  it("joins the PR author's idle session on the branch instead of failing to check it out again", async () => {
    const author = env.addSession({
      branch: HEAD,
      status: "idle",
      workKey: "issue:9",
      purpose: "Original work on the branch",
    });
    const n = await conflictingPr();
    expect(env.service.listPrs(P)[0]?.sessionId).toBe(author.id);

    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    expect(first.mergeFix).toMatchObject({ state: "fixing", sessionId: author.id });
    expect(env.mergeFixStarts).toHaveLength(0);
    expect(env.mergeFixSends).toHaveLength(1);
    expect(env.mergeFixSends[0]?.sessionId).toBe(author.id);
    expect(env.mergeFixSends[0]?.text).toContain("union both sides for additive registries");
  });

  it("pr.checks_failed settles an idle fixer: bounded rounds from CI events alone, then checks_red", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;

    // The fixer pushes (head moves, CI starts) and goes idle without calling finish:
    // the only later signals are GitHub's own check events.
    const pushAndFail = async (sha: string) => {
      env.gh.touch(n, (i) => {
        if (!i.pr) return;
        i.pr.mergeable = "MERGEABLE";
        i.pr.headSha = sha;
        i.pr.checks = [{ name: "pnpm test", status: "IN_PROGRESS", conclusion: null }];
      });
      await env.service.syncNow(P);
      env.gh.touch(n, (i) => {
        if (i.pr) i.pr.checks = [{ name: "pnpm test", status: "COMPLETED", conclusion: "FAILURE" }];
      });
      await env.service.syncNow(P);
    };

    await pushAndFail("sha-r1");
    await waitUntil(() => env.mergeFixSends.length === 1, "round 2 follow-up from checks_failed");
    expect(runOf(n)).toMatchObject({ state: "fixing", attempts: 2, step: "resolving" });
    expect(env.mergeFixSends[0]?.text).toContain("pnpm test");

    await pushAndFail("sha-r2");
    await waitUntil(() => env.mergeFixSends.length === 2, "round 3 follow-up");
    expect(runOf(n)).toMatchObject({ state: "fixing", attempts: MERGE_FIX_MAX_ROUNDS });

    await pushAndFail("sha-r3");
    await waitUntil(() => runOf(n)?.state === "still_conflicting", "bounded stop");
    expect(runOf(n)).toMatchObject({
      reason: "checks_red",
      failingCheck: "pnpm test",
      attempts: MERGE_FIX_MAX_ROUNDS,
      sessionId,
    });
    expect(env.mergeFixSends).toHaveLength(MERGE_FIX_MAX_ROUNDS - 1);
    expect(mergeRequests()).toHaveLength(0);
  });

  it("pr.closed stops the fixer: no follow-up, no push, no merge attempt", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    await env.service.reportMergeFix(sessionId, {
      step: "resolving",
      conflictedPaths: ["src/app.ts"],
    });

    env.gh.touch(n, (i) => {
      i.state = "closed";
      i.closedAt = env.gh.tick();
    });
    await env.service.syncNow(P);
    await waitUntil(() => runOf(n)?.state === "aborted", "run aborted on close");

    expect(runOf(n)).toMatchObject({ reason: "pr_closed" });
    expect(runOf(n)?.reasonDetail).toContain("was closed");
    expect(env.mergeFixSends).toHaveLength(0);
    expect(mergeRequests()).toHaveLength(0);
    await expect(
      env.service.createPullRequest(sessionId, { title: "Fix conflicts" }),
    ).rejects.toMatchObject({ code: "merge_fix_pr_closed" });
    expect(env.runnerCalls.filter((c) => c.name === "git.push")).toHaveLength(0);
  });

  it("a misreporting fixer still stops: the server detects the protected resolution in the worktree", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    const drizzle = "apps/server/drizzle/meta/0007_snapshot.json";
    // The agent reports only an innocent file…
    await env.service.reportMergeFix(sessionId, {
      step: "resolving",
      conflictedPaths: ["src/app.ts"],
    });
    // …but merge-tree enumerates the snapshot in the actual conflict set.
    env.mergeConflictPaths = ["src/app.ts", drizzle];

    await expect(
      env.service.createPullRequest(sessionId, { title: "Fix conflicts" }),
    ).rejects.toMatchObject({ code: "merge_fix_protected" });
    expect(runOf(n)).toMatchObject({
      state: "still_conflicting",
      reason: "protected",
      protectedStop: { paths: [drizzle] },
    });
    expect(env.runnerCalls.filter((c) => c.name === "git.push")).toHaveLength(0);
  });

  it("protected path touched cleanly on main only does not stop: fixer resolves elsewhere, pushes, merges", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    const drizzle = "apps/server/drizzle/meta/0007_snapshot.json";
    await env.service.reportMergeFix(sessionId, {
      step: "resolving",
      conflictedPaths: ["src/app.ts"],
    });
    // Main changed the snapshot and it auto-merges cleanly (merge-tree does not list it);
    // the only actual conflict is the ordinary src/app.ts. A clean protected touch merges
    // by normal semantics — no fixer judgment involved — so it must not stop the run.
    const section = (path: string, body: string) =>
      `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n ${body}\n`;
    env.gitDiffs = {
      [first.mergeFix?.startHeadSha ?? ""]:
        section(drizzle, "+main-snapshot") + section("src/app.ts", "+resolved"),
      "origin/main": section("src/app.ts", "+main-side"),
    };
    env.mergeConflictPaths = ["src/app.ts"];

    expect(await env.service.mergeFix.pushRefusal(sessionId)).toBeNull();
    const pushed = await env.service.createPullRequest(sessionId, {
      title: "Fix conflicts",
      body: "Resolved src/app.ts; the snapshot came in cleanly from main.",
    });
    expect(pushed).toMatchObject({ number: n, forcePushed: false });
    expect(env.runnerCalls.filter((c) => c.name === "git.push")).toHaveLength(1);

    env.gh.touch(n, (i) => {
      if (!i.pr) return;
      i.pr.mergeable = "MERGEABLE";
      i.pr.headSha = "sha-resolved";
      i.pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
    });
    finish(
      sessionId,
      "success",
      "Resolved src/app.ts; snapshot auto-merged cleanly; checks passed.",
    );
    await env.service.mergeFix.settle(first.mergeFix?.id as string);

    expect(runOf(n)).toMatchObject({ state: "merged", protectedStop: null });
    expect(runOf(n)?.conflictedPaths).toEqual(["src/app.ts"]);
    expect(mergeRequests()).toHaveLength(1);
    expect(mergeRequests()[0]?.body).toMatchObject({ sha: "sha-resolved" });
  });

  it("one-sided protected path in the actual conflict set still stops: DESIGN.md modify/delete conflict", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    const headBefore = env.gh.issues.get(n)?.pr?.headSha;
    await env.service.reportMergeFix(sessionId, {
      step: "resolving",
      conflictedPaths: ["src/app.ts"],
    });
    // One-sided in origin (modified on the branch, deleted on main) — but a real conflict:
    // merge-tree enumerates DESIGN.md, so the stop fires even though the agent only
    // reported the ordinary src/app.ts conflict.
    env.mergeConflictPaths = ["src/app.ts", "docs/DESIGN.md"];

    await expect(
      env.service.createPullRequest(sessionId, { title: "Fix conflicts" }),
    ).rejects.toMatchObject({ code: "merge_fix_protected" });
    expect(runOf(n)?.protectedStop?.paths).toEqual(["docs/DESIGN.md"]);
    expect(runOf(n)).toMatchObject({ state: "still_conflicting", reason: "protected" });
    expect(env.gh.issues.get(n)?.pr?.headSha).toBe(headBefore);
    expect(env.runnerCalls.filter((c) => c.name === "git.push")).toHaveLength(0);
  });

  it("one-sided ordinary touches (either side) do not stop the push gate", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    const section = (path: string, body: string) =>
      `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n ${body}\n`;
    env.gitDiffs = {
      [first.mergeFix?.startHeadSha ?? ""]:
        section("src/from-main.ts", "+auto-merged") + section("src/app.ts", "+resolved"),
      "origin/main":
        section("src/from-branch.ts", "+branch-only") + section("src/app.ts", "+main-side"),
    };

    env.mergeConflictPaths = ["src/app.ts"];
    expect(await env.service.mergeFix.pushRefusal(sessionId)).toBeNull();
    expect(runOf(n)).toMatchObject({ state: "fixing", protectedStop: null });
    // The enumerated ordinary conflict is recorded; clean one-sided touches are not.
    expect(runOf(n)?.conflictedPaths).toEqual(["src/app.ts"]);
  });

  it("an unmerged protected path in the index stops the push gate even with no report at all", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    env.statusFiles = [{ path: "docs/DESIGN.md", status: "UU" }];

    await expect(
      env.service.createPullRequest(sessionId, { title: "Fix conflicts" }),
    ).rejects.toMatchObject({ code: "merge_fix_protected" });
    expect(runOf(n)?.protectedStop?.paths).toEqual(["docs/DESIGN.md"]);
    expect(runOf(n)).toMatchObject({ state: "still_conflicting", reason: "protected" });
  });

  it("enumeration failure fails closed at the push gate: run stops detection_failed, zero pushes", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    const headBefore = env.gh.issues.get(n)?.pr?.headSha;
    await env.service.reportMergeFix(sessionId, {
      step: "resolving",
      conflictedPaths: ["src/app.ts"],
    });
    env.conflictsError = "git merge-tree failed (128): fatal: Not a valid object name origin/main";

    await expect(
      env.service.createPullRequest(sessionId, { title: "Fix conflicts" }),
    ).rejects.toMatchObject({ code: "merge_fix_detection_failed" });
    expect(runOf(n)).toMatchObject({ state: "still_conflicting", reason: "detection_failed" });
    expect(runOf(n)?.reasonDetail).toContain("cannot prove no protected path conflicts");
    expect(env.runnerCalls.filter((c) => c.name === "git.push")).toHaveLength(0);
    expect(env.gh.issues.get(n)?.pr?.headSha).toBe(headBefore);
  });

  it("enumeration failure at settlement stops the run with the reason, no round spent, no merge", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    env.conflictsError = "git merge-tree failed (128): fatal: Not a valid object name origin/main";
    finish(sessionId, "success", "Resolved and pushed.");
    await env.service.mergeFix.settle(first.mergeFix?.id as string);

    expect(runOf(n)).toMatchObject({
      state: "still_conflicting",
      reason: "detection_failed",
      attempts: 1,
    });
    expect(runOf(n)?.reasonDetail).toContain("enumerate the actual merge conflicts");
    expect(env.mergeFixSends).toHaveLength(0);
    expect(mergeRequests()).toHaveLength(0);
    expect(env.runnerCalls.filter((c) => c.name === "git.push")).toHaveLength(0);
  });

  it("a joined session's stale result does not spend a round; only a fresh finish does", async () => {
    const author = env.addSession({
      branch: HEAD,
      status: "idle",
      workKey: "issue:9",
      purpose: "Original work on the branch",
    });
    finish(author.id, "success", "Earlier work, already reported before the merge click.");
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    expect(first.mergeFix).toMatchObject({ state: "fixing", sessionId: author.id, attempts: 1 });
    expect(env.mergeFixSends).toHaveLength(1); // the join brief only

    await env.service.mergeFix.settle(first.mergeFix?.id as string);
    expect(runOf(n)).toMatchObject({ attempts: 1 });
    expect(env.mergeFixSends).toHaveLength(1);

    // A fresh finish after the brief spends round 2 normally.
    finish(author.id, "success", "Merged main; still conflicting.");
    await env.service.mergeFix.settle(first.mergeFix?.id as string);
    expect(runOf(n)).toMatchObject({ attempts: 2 });
    expect(env.mergeFixSends).toHaveLength(2);
  });

  it("cold load maps a reused session to its newest run, not the oldest", async () => {
    const author = env.addSession({
      branch: HEAD,
      status: "idle",
      workKey: "issue:9",
      purpose: "Original work on the branch",
    });
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    finish(author.id, "blocked", "Cannot resolve safely.");
    await env.service.mergeFix.settle(first.mergeFix?.id as string);
    expect(runOf(n)?.state).toBe("aborted");

    // Retry joins the same author session again — a second run on the same session id.
    const second = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    expect(second.mergeFix?.id).not.toBe(first.mergeFix?.id);
    expect(second.mergeFix?.sessionId).toBe(author.id);

    const cold = env.coldMergeFix();
    expect(cold.latestForPr(P, n)?.id).toBe(second.mergeFix?.id);
    expect(cold.runForSession(author.id)?.id).toBe(second.mergeFix?.id);
  });

  it("a Merge GitHub refuses for conflicts starts exactly one fixer from the failure path", async () => {
    const pr = env.gh.addPr(HEAD);
    await env.service.syncNow(P);
    expect(env.service.listPrs(P)[0]).toMatchObject({ number: pr.number, mergeable: "mergeable" });
    // GitHub refuses the merge and then reports the PR conflicting, like a base that moved.
    env.gh.mergeRefusals.push({
      status: 409,
      message: "Merge conflict",
      after: () =>
        env.gh.touch(pr.number, (i) => {
          if (i.pr) i.pr.mergeable = "CONFLICTING";
        }),
    });
    const res = await env.service.requestMerge(`${P}:${pr.number}`, { method: "squash" });
    expect(res).toMatchObject({ merged: false, sha: null });
    expect(res.mergeFix).toMatchObject({ state: "fixing", prNumber: pr.number });
    expect(env.mergeFixStarts).toHaveLength(1);
    expect(env.mergeFixStarts[0]?.workKey).toBe(`pr:${pr.number}`);
    // A second click while it runs is a no-op: still one fixer.
    const again = await env.service.requestMerge(`${P}:${pr.number}`, { method: "squash" });
    expect(again.mergeFix?.id).toBe(res.mergeFix?.id);
    expect(env.mergeFixStarts).toHaveLength(1);
  });

  it("does not start a fixer when the refused merge turns out mergeable", async () => {
    const pr = env.gh.addPr(HEAD);
    await env.service.syncNow(P);
    env.gh.mergeRefusals.push({ status: 409, message: "Head branch was modified" });
    await expect(
      env.service.requestMerge(`${P}:${pr.number}`, { method: "squash" }),
    ).rejects.toMatchObject({ code: "github_conflict" });
    expect(env.mergeFixStarts).toHaveLength(0);
  });

  it("starts no fixer when automatic merge-fix is off, and shows the merge error", async () => {
    env.settings = Settings.parse({ sessions: { autoMergeFix: false } });
    const pr = env.gh.addPr(HEAD, {}, { mergeable: "CONFLICTING" });
    await env.service.syncNow(P);
    env.gh.mergeRefusals.push({ status: 409, message: "Merge conflict" });
    await expect(
      env.service.requestMerge(`${P}:${pr.number}`, { method: "squash" }),
    ).rejects.toMatchObject({ code: "github_conflict" });
    expect(env.mergeFixStarts).toHaveLength(0);
  });

  it("a rebase force-push is disclosed on the PR and flagged on the run", async () => {
    const n = await conflictingPr();
    const first = await env.service.requestMerge(`${P}:${n}`, { method: "squash" });
    const sessionId = first.mergeFix?.sessionId as string;
    const run = await env.service.reportMergeFix(sessionId, {
      step: "pushing",
      forcePushed: true,
      conflictedPaths: ["src/app.ts"],
    });
    expect(run?.forcePushed).toBe(true);
    const comments = env.gh.requests.filter(
      (r) => r.method === "POST" && r.path.endsWith("/comments"),
    );
    expect(comments).toHaveLength(1);
    expect(JSON.stringify(comments[0]?.body)).toContain("force-pushed");
  });
});
