import { MERGE_FIX_MAX_ROUNDS } from "@codeden/contracts";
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
      sessionId: blocker.id,
    });
    expect(env.mergeFixStarts).toHaveLength(0);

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
