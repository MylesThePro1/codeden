import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GithubAuth } from "../src/services/github/auth";
import { GithubClient, GithubRateLimitError } from "../src/services/github/client";
import {
  ACTIVE_INTERVAL_MS,
  bindingRateLimit,
  deterministicJitterMs,
  paceMultiplier,
  parseRateLimitHeaders,
  type RateLimitSnapshot,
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
      paceMultiplier({ resource: "core", limit: 5000, remaining, resetAt }, 1_000_000);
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
    expect(
      paceMultiplier({ resource: "core", limit: null, remaining: null, resetAt: null }, 1_000_000),
    ).toBe(1);
  });

  it("paces on the binding bucket: a healthy bucket never masks an exhausted one (#169 review)", () => {
    const now = 1_000_000;
    const core = (remaining: number, resetAt = 2_000_000): RateLimitSnapshot => ({
      resource: "core",
      limit: 5000,
      remaining,
      resetAt,
    });
    const graphql = (remaining: number, resetAt = 1_500_000): RateLimitSnapshot => ({
      resource: "graphql",
      limit: 5000,
      remaining,
      resetAt,
    });
    // GraphQL nearly exhausted while core is healthy — and the reverse.
    expect(paceMultiplier([core(5000), graphql(10)], now)).toBe(8);
    expect(paceMultiplier([core(10), graphql(5000)], now)).toBe(8);
    expect(paceMultiplier([core(2400), graphql(2400)], now)).toBe(2);
    // Buckets sync never draws from do not bind pacing.
    expect(
      paceMultiplier([{ resource: "search", limit: 5000, remaining: 0, resetAt: 2_000_000 }], now),
    ).toBe(1);
    // The binding bucket is the worst remaining fraction, with its own reset.
    const binding = bindingRateLimit([core(5000, 3_000_000), graphql(10, 1_800_000)], now);
    expect(binding).toMatchObject({ resource: "graphql", remaining: 10, resetAt: 1_800_000 });
    // Equal fractions: the earliest reset binds.
    expect(bindingRateLimit([core(100, 2_500_000), graphql(100, 1_900_000)], now)).toMatchObject({
      resource: "graphql",
      resetAt: 1_900_000,
    });
    // An exhausted bucket whose window already reset no longer binds.
    expect(paceMultiplier([core(5000), graphql(0, 999_999)], now)).toBe(1);
  });

  it("a healthy core response never overwrites an exhausted graphql snapshot in the client", async () => {
    const reset = Math.floor(Date.now() / 1000) + 1800;
    const scripted: Array<Record<string, string>> = [
      {
        "x-ratelimit-resource": "core",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "4990",
        "x-ratelimit-reset": String(reset),
      },
      {
        "x-ratelimit-resource": "graphql",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "10",
        "x-ratelimit-reset": String(reset),
      },
      {
        "x-ratelimit-resource": "core",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "4980",
        "x-ratelimit-reset": String(reset),
      },
    ];
    const fetchStub = (async () =>
      new Response(JSON.stringify({ login: "octo" }), {
        status: 200,
        headers: { "content-type": "application/json", ...scripted.shift() },
      })) as typeof fetch;
    const auth = {
      token: async () => ({ value: "tok", source: "gh" as const }),
      invalidate: () => {},
      lastReason: () => null,
    } as unknown as GithubAuth;
    const client = new GithubClient({ auth, fetch: fetchStub });
    for (let i = 0; i < 3; i++) await client.run((octokit) => octokit.request("GET /user"));
    const states = client.rateLimitStates();
    expect(states).toHaveLength(2);
    expect(paceMultiplier(states, Date.now())).toBe(8);
    expect(bindingRateLimit(states, Date.now())).toMatchObject({
      resource: "graphql",
      remaining: 10,
      resetAt: reset * 1000,
    });
    expect(client.rateLimitState()).toMatchObject({ resource: "graphql" });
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
      resource: "core",
      limit: 5000,
      remaining: 42,
      resetAt: 1790000000 * 1000,
    });
    expect(
      parseRateLimitHeaders({
        "x-ratelimit-resource": "graphql",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "3",
        "x-ratelimit-reset": "1790000000",
      }),
    ).toEqual({ resource: "graphql", limit: 5000, remaining: 3, resetAt: 1790000000 * 1000 });
    expect(parseRateLimitHeaders({ "x-ratelimit-remaining": 7 })).toEqual({
      resource: "core",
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

  it("graphql near-zero with a healthy core still stretches intervals (binding bucket)", async () => {
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);

    const reset = Math.floor(Date.now() / 1000) + 3600;
    env.gh.rateLimitRemaining = 5000; // core healthy
    env.gh.rateLimitResetSeconds = reset;
    env.gh.graphqlRateLimitRemaining = 10; // graphql nearly exhausted
    env.gh.graphqlRateLimitResetSeconds = reset;
    // A listing-changed PR forces a GraphQL fetch this poll, so the graphql bucket reports.
    env.gh.touch(1, (i) => {
      if (i.pr) i.pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
    });
    await env.service.syncNow(P);
    expect(env.service.sync.status(P).intervalMs).toBe(ACTIVE_INTERVAL_MS * 8);
    // A later healthy core listing must not un-stretch: the graphql bucket still binds.
    await env.service.syncNow(P);
    expect(env.service.sync.status(P).intervalMs).toBe(ACTIVE_INTERVAL_MS * 8);
  });

  it("core near-zero with a healthy graphql still stretches intervals (binding bucket)", async () => {
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);

    const reset = Math.floor(Date.now() / 1000) + 3600;
    env.gh.rateLimitRemaining = 10; // core nearly exhausted
    env.gh.rateLimitResetSeconds = reset;
    env.gh.graphqlRateLimitRemaining = 5000; // graphql healthy
    env.gh.graphqlRateLimitResetSeconds = reset;
    env.gh.touch(1, (i) => {
      if (i.pr) i.pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
    });
    await env.service.syncNow(P);
    expect(env.service.sync.status(P).intervalMs).toBe(ACTIVE_INTERVAL_MS * 8);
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
