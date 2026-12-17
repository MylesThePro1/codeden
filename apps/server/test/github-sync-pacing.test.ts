import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GithubRateLimitError } from "../src/services/github/client";
import {
  ACTIVE_INTERVAL_MS,
  deterministicJitterMs,
  paceMultiplier,
  parseRateLimitHeaders,
  RESET_STAGGER_WINDOW_MS,
  refreshEveryPolls,
  SESSION_LINKED_REFRESH_EVERY_POLLS,
  UNLINKED_REFRESH_EVERY_POLLS,
} from "../src/services/github/pacing";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
const P = "p-gh";

beforeEach(() => {
  env = createGithubEnv();
});
afterEach(() => env.close());

const graphqlCount = (from = 0) =>
  env.gh.requests.slice(from).filter((r) => r.path.endsWith("/graphql")).length;

/** Poll `count` times; returns the GraphQL requests those polls made (the fake counts them). */
async function poll(count: number): Promise<number> {
  const from = env.gh.requests.length;
  for (let i = 0; i < count; i++) await env.service.syncNow(P);
  return graphqlCount(from);
}

describe("sync pacing constants (#168 quota math)", () => {
  it("keeps the worked example honest: 9 active projects go from 2160 to 540 GraphQL requests/hour", () => {
    const pollsPerHour = 3_600_000 / ACTIVE_INTERVAL_MS; // 240 at the 15 s active interval
    const projects = 9;
    // Before: every session-linked PR refreshed on every poll, one batched request per poll.
    expect(projects * pollsPerHour).toBe(2160);
    // After: settled session-linked PRs refresh every 4th poll.
    expect(projects * (pollsPerHour / SESSION_LINKED_REFRESH_EVERY_POLLS)).toBe(540);
    expect(UNLINKED_REFRESH_EVERY_POLLS).toBeGreaterThan(SESSION_LINKED_REFRESH_EVERY_POLLS);
  });

  it("stretches intervals proportionally as the remaining quota falls", () => {
    const at = (remaining: number, resetAt: number | null = 2_000_000) =>
      paceMultiplier({ limit: 5000, remaining, resetAt }, 1_000_000);
    expect(at(5000)).toBe(1);
    expect(at(2500)).toBe(1);
    expect(at(2499)).toBe(2);
    expect(at(1250)).toBe(2);
    expect(at(1249)).toBe(4);
    expect(at(500)).toBe(4);
    expect(at(499)).toBe(8);
    expect(at(0)).toBe(8);
    // A window whose reset has passed is refilled; the stale snapshot stretches nothing.
    expect(at(0, 999_999)).toBe(1);
    expect(paceMultiplier(null, 1_000_000)).toBe(1);
    expect(paceMultiplier({ limit: null, remaining: null, resetAt: null }, 1_000_000)).toBe(1);
  });

  it("sheds the lowest tiers first as the pace stretches", () => {
    expect(refreshEveryPolls("changed", 8)).toBe(1);
    expect(refreshEveryPolls("linkable", 8)).toBe(1);
    expect(refreshEveryPolls("unsettled-linked", 8)).toBe(1);
    expect(refreshEveryPolls("session-linked", 1)).toBe(4);
    expect(refreshEveryPolls("session-linked", 8)).toBe(32);
    expect(refreshEveryPolls("idle-linked", 1)).toBe(8);
    expect(refreshEveryPolls("unlinked", 1)).toBe(16);
    expect(refreshEveryPolls("unlinked", 8)).toBe(128);
  });

  it("parses rate-limit headers from a Headers instance and a plain record", () => {
    const headers = new Headers({
      "x-ratelimit-limit": "5000",
      "x-ratelimit-remaining": "42",
      "x-ratelimit-reset": "1790000000",
    });
    expect(parseRateLimitHeaders(headers)).toEqual({
      limit: 5000,
      remaining: 42,
      resetAt: 1790000000 * 1000,
    });
    expect(parseRateLimitHeaders({ "x-ratelimit-remaining": 7 })).toEqual({
      limit: null,
      remaining: 7,
      resetAt: null,
    });
    expect(parseRateLimitHeaders({})).toBeNull();
    expect(parseRateLimitHeaders(new Headers())).toBeNull();
  });

  it("spreads nine projects' post-reset retries instead of one stampede (deterministically)", () => {
    const offsets = Array.from({ length: 9 }, (_, i) =>
      deterministicJitterMs(`project-${i}`, 1, RESET_STAGGER_WINDOW_MS),
    );
    expect(new Set(offsets).size).toBeGreaterThan(1);
    for (const offset of offsets) {
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(RESET_STAGGER_WINDOW_MS);
    }
    expect(deterministicJitterMs("project-3", 1, RESET_STAGGER_WINDOW_MS)).toBe(offsets[3]);
  });
});

describe("sync pacing with a counting fake GitHub (#168)", () => {
  it("session-linked settled PRs: 40 polls cost a quarter of the old every-poll refresh", async () => {
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P); // baseline import
    // The old cadence spent one GraphQL request on each of these 40 polls (measured baseline).
    expect(await poll(40)).toBe(40 / SESSION_LINKED_REFRESH_EVERY_POLLS);
  });

  it("unlinked settled PRs: 40 polls cost far less than the old every-4th refresh (11)", async () => {
    env.gh.addPr("feature/x");
    await env.service.syncNow(P);
    const spent = await poll(40);
    expect(spent).toBeLessThanOrEqual(3);
    expect(spent).toBeGreaterThan(0);
  });

  it("unsettled (checks pending) session PRs still refresh every poll", async () => {
    env.gh.addPr(
      "codeden/task-1",
      {},
      { checks: [{ name: "ci", status: "IN_PROGRESS", conclusion: null }] },
    );
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);
    expect(await poll(10)).toBe(10);
  });

  it("a PR the listing says changed still refreshes on that poll, whatever its tier", async () => {
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);
    env.gh.touch(1, (i) => {
      if (i.pr) i.pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
    });
    await env.service.syncNow(P);
    expect(env.service.listPrs(P)[0]?.checks.state).toBe("success");
  });

  it("low remaining quota stretches the interval and sheds comment fills first", async () => {
    const issue = env.gh.addIssue({ title: "Bug" });
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);

    env.gh.rateLimitRemaining = 100; // 2% of 5000
    env.gh.rateLimitResetSeconds = Math.floor(Date.now() / 1000) + 3600;
    env.gh.touch(issue.number, (i) =>
      i.comments.push({ id: 7, body: "Still broken", author: "lee", createdAt: env.gh.tick() }),
    );
    const from = env.gh.requests.length;
    const mark = env.events.length;
    await env.service.syncNow(P);

    const status = env.service.sync.status(P);
    expect(status.intervalMs).toBe(ACTIVE_INTERVAL_MS * 8);
    const slice = env.gh.requests.slice(from);
    expect(slice.filter((r) => r.path.includes("/comments"))).toHaveLength(0);
    const types = env.events.slice(mark).map((e) => e.type);
    expect(types).toContain("issue.updated");
    expect(types).not.toContain("issue.commented");
  });

  it("a rate-limit error surfaces the pause and reset, keeps last success, and staggers the retry", async () => {
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);
    const succeeded = env.service.sync.status(P).lastSuccessfulSyncAt;
    expect(succeeded).not.toBeNull();

    env.gh.rateLimited = true;
    await expect(env.service.syncNow(P)).rejects.toBeInstanceOf(GithubRateLimitError);
    const status = env.service.sync.status(P);
    expect(status.rateLimited).toBe(true);
    expect(status.rateLimitResetAt).not.toBeNull();
    const resetAt = Date.parse(status.rateLimitResetAt ?? "");
    const nextAt = Date.parse(status.nextSyncAt ?? "");
    expect(nextAt).toBeGreaterThanOrEqual(resetAt);
    expect(nextAt - resetAt).toBeLessThan(RESET_STAGGER_WINDOW_MS);
    expect(status.lastSuccessfulSyncAt).toBe(succeeded);
    expect(env.service.sync.status(P).nextSyncAt).toBe(status.nextSyncAt);
  });
});
