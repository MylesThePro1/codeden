import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GithubAuth } from "../src/services/github/auth";
import { GithubClient, GithubRateLimitError } from "../src/services/github/client";
import {
  ACTIVE_INTERVAL_MS,
  acceptsRateLimitSnapshot,
  bindingRateLimit,
  deterministicJitterMs,
  IDLE_LINKED_REFRESH_EVERY_POLLS,
  paceMultiplier,
  parseRateLimitHeaders,
  type RateLimitSnapshot,
  RESET_STAGGER_WINDOW_MS,
  refreshEveryPolls,
  SESSION_LINKED_REFRESH_EVERY_POLLS,
  UNLINKED_REFRESH_EVERY_POLLS,
} from "../src/services/github/pacing";
import { GithubSync } from "../src/services/github/sync";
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
  it("keeps the quota math honest: 540/hr bounds the settled tiers only, not total sync", () => {
    const pollsPerHour = 3_600_000 / ACTIVE_INTERVAL_MS; // 240 at the 15 s active interval
    const projects = 9;
    const perHour = (tier: Parameters<typeof refreshEveryPolls>[0]) =>
      pollsPerHour / refreshEveryPolls(tier, 1);
    // Before: every session-linked PR refreshed on every poll, one batched request per poll.
    expect(projects * pollsPerHour).toBe(2160);
    // Settled tiers at pace 1 — the documented bound is these, and only these.
    expect(refreshEveryPolls("session-linked", 1)).toBe(SESSION_LINKED_REFRESH_EVERY_POLLS);
    expect(projects * perHour("session-linked")).toBe(540);
    expect(projects * perHour("idle-linked")).toBe(
      9 * (pollsPerHour / IDLE_LINKED_REFRESH_EVERY_POLLS),
    );
    expect(projects * perHour("unlinked")).toBe(9 * (pollsPerHour / UNLINKED_REFRESH_EVERY_POLLS));
    // Every-poll tiers (changed/linkable/unsettled) are freshness-critical and transient:
    // nine projects whose PRs are all unsettled still cost the old 2,160/hour until checks settle.
    expect(perHour("unsettled-linked")).toBe(pollsPerHour);
    expect(projects * perHour("unsettled-linked")).toBe(2160);
    // Mixed example from pacing.ts: 3 unsettled-linked + 3 session-linked settled + 3 unlinked.
    expect(
      3 * perHour("unsettled-linked") + 3 * perHour("session-linked") + 3 * perHour("unlinked"),
    ).toBe(945);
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
    // The call-site hint fills a MISSING resource header (a headerless GraphQL response
    // must not land in core); an explicit header always wins over the hint.
    const noResource = { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "10" };
    expect(parseRateLimitHeaders(noResource, "graphql")).toMatchObject({
      resource: "graphql",
      remaining: 10,
    });
    expect(parseRateLimitHeaders(noResource)).toMatchObject({ resource: "core" });
    expect(
      parseRateLimitHeaders({ ...noResource, "x-ratelimit-resource": "search" }, "graphql"),
    ).toMatchObject({
      resource: "search",
    });
  });

  it("ignores a same-bucket snapshot whose window resets earlier than the stored one", () => {
    const snap = (resetAt: number | null, remaining: number | null = 10): RateLimitSnapshot => ({
      resource: "graphql",
      limit: 5000,
      remaining,
      resetAt,
    });
    expect(acceptsRateLimitSnapshot(undefined, snap(2_000_000))).toBe(true);
    const stored = snap(2_000_000);
    expect(acceptsRateLimitSnapshot(stored, snap(1_000_000))).toBe(false); // stale window
    expect(acceptsRateLimitSnapshot(stored, snap(2_000_000))).toBe(true); // same window, same figure
    // Same window: quota only falls, so a HIGHER remaining is the older response.
    expect(acceptsRateLimitSnapshot(stored, snap(2_000_000, 4990))).toBe(false);
    expect(acceptsRateLimitSnapshot(stored, snap(2_000_000, 5))).toBe(true);
    expect(acceptsRateLimitSnapshot(stored, snap(2_000_000, null))).toBe(false); // no figure never replaces one
    expect(acceptsRateLimitSnapshot(snap(2_000_000, null), snap(2_000_000, 7))).toBe(true);
    expect(acceptsRateLimitSnapshot(stored, snap(3_000_000))).toBe(true); // window rolled
    expect(acceptsRateLimitSnapshot(stored, snap(null))).toBe(false); // dateless never replaces dated
    expect(acceptsRateLimitSnapshot(snap(null), snap(1_000_000))).toBe(true);
    expect(acceptsRateLimitSnapshot(snap(null), snap(null))).toBe(true);
    expect(acceptsRateLimitSnapshot(snap(null), snap(null, null))).toBe(true);
  });

  it("a headerless GraphQL response lands in the graphql bucket, a headerless REST one in core", async () => {
    const mkClient = (fetchStub: typeof fetch) =>
      new GithubClient({
        auth: {
          token: async () => ({ value: "tok", source: "gh" as const }),
          invalidate: () => {},
          lastReason: () => null,
        } as unknown as GithubAuth,
        fetch: fetchStub,
      });
    const reset = Math.floor(Date.now() / 1000) + 1800;
    const noResource = (remaining: string) =>
      new Response(JSON.stringify({ data: { viewer: { login: "octo" } }, login: "octo" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": remaining,
          "x-ratelimit-reset": String(reset),
        },
      });
    const graphqlClient = mkClient((async () => noResource("10")) as typeof fetch);
    await graphqlClient.graphql("query { viewer { login } }", {});
    expect(graphqlClient.rateLimitStates()).toEqual([
      { resource: "graphql", limit: 5000, remaining: 10, resetAt: reset * 1000 },
    ]);
    expect(paceMultiplier(graphqlClient.rateLimitStates(), Date.now())).toBe(8);

    const restClient = mkClient((async () => noResource("4990")) as typeof fetch);
    await restClient.run((octokit) => octokit.request("GET /user"));
    expect(restClient.rateLimitStates()).toEqual([
      { resource: "core", limit: 5000, remaining: 4990, resetAt: reset * 1000 },
    ]);
  });

  it("a late out-of-order response never overwrites a fresher same-bucket snapshot in the client", async () => {
    const base = Math.floor(Date.now() / 1000);
    const scripted: Array<Record<string, string>> = [
      // graphql nearly exhausted, window resetting last
      {
        "x-ratelimit-resource": "graphql",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "10",
        "x-ratelimit-reset": String(base + 3600),
      },
      // a slow earlier poll settles late, healthy but from an earlier window: ignored
      {
        "x-ratelimit-resource": "graphql",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "4990",
        "x-ratelimit-reset": String(base + 1800),
      },
      // the window rolls: a fresher healthy snapshot replaces the exhausted one
      {
        "x-ratelimit-resource": "graphql",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "4000",
        "x-ratelimit-reset": String(base + 7200),
      },
    ];
    const fetchStub = (async () =>
      new Response(JSON.stringify({ login: "octo" }), {
        status: 200,
        headers: { "content-type": "application/json", ...scripted.shift() },
      })) as typeof fetch;
    const client = new GithubClient({
      auth: {
        token: async () => ({ value: "tok", source: "gh" as const }),
        invalidate: () => {},
        lastReason: () => null,
      } as unknown as GithubAuth,
      fetch: fetchStub,
    });
    await client.run((octokit) => octokit.request("GET /user"));
    await client.run((octokit) => octokit.request("GET /user"));
    expect(bindingRateLimit(client.rateLimitStates(), Date.now())).toMatchObject({
      resource: "graphql",
      remaining: 10,
      resetAt: (base + 3600) * 1000,
    });
    expect(paceMultiplier(client.rateLimitStates(), Date.now())).toBe(8);
    await client.run((octokit) => octokit.request("GET /user"));
    expect(bindingRateLimit(client.rateLimitStates(), Date.now())).toMatchObject({
      resource: "graphql",
      remaining: 4000,
      resetAt: (base + 7200) * 1000,
    });
    expect(paceMultiplier(client.rateLimitStates(), Date.now())).toBe(1);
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

  it("graphql quota without an x-ratelimit-resource header still lands in the graphql bucket", async () => {
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);

    const reset = Math.floor(Date.now() / 1000) + 3600;
    env.gh.omitRateLimitResourceHeader = true; // neither bucket names itself
    env.gh.rateLimitRemaining = 5000; // core healthy
    env.gh.rateLimitResetSeconds = reset;
    env.gh.graphqlRateLimitRemaining = 10; // graphql nearly exhausted
    env.gh.graphqlRateLimitResetSeconds = reset;
    env.gh.touch(1, (i) => {
      if (i.pr) i.pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
    });
    await env.service.syncNow(P);
    expect(env.service.sync.status(P).intervalMs).toBe(ACTIVE_INTERVAL_MS * 8);
    const byResource = new Map(
      env.service.client.rateLimitStates().map((s) => [s.resource, s.remaining]),
    );
    expect(byResource.get("graphql")).toBe(10);
    expect(byResource.get("core")).toBe(5000);
  });

  it("a restarted sync honors the persisted pause instead of polling at once", async () => {
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);
    const reset = new Date(Date.now() + 3_600_000).toISOString();
    const state = env.service.data.syncState(P);
    env.service.data.saveSyncState(P, { ...state, rateLimitedUntil: reset });

    // A cold sync over the same database is a restart: only `github_sync_state` survived.
    const fresh = new GithubSync({
      client: env.service.client,
      forge: { client: env.service.client },
      store: env.service.data,
      db: env.db.db,
      events: env.store,
      projects: () => [env.githubProject],
    });
    try {
      const status = fresh.status(P);
      expect(status.rateLimited).toBe(true);
      expect(status.rateLimitResetAt).toBe(reset);
      const nextAt = Date.parse(status.nextSyncAt ?? "");
      expect(nextAt).toBeGreaterThanOrEqual(Date.parse(reset));
      expect(nextAt - Date.parse(reset)).toBeLessThan(RESET_STAGGER_WINDOW_MS);
      const before = env.gh.requests.length;
      fresh.start();
      // Let the immediate tick run: it must not poll while the persisted pause is in force.
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(env.gh.requests.length).toBe(before);
    } finally {
      fresh.stop();
    }
  });

  it("the pause is held past the reset until the first successful post-reset sync", async () => {
    env.gh.addPr("codeden/task-1");
    env.addSession({ branch: "codeden/task-1" });
    await env.service.syncNow(P);
    const state = env.service.data.syncState(P);
    const past = Date.now() - 1000;
    env.service.data.saveSyncState(P, {
      ...state,
      lastSyncAt: new Date(past - 60_000).toISOString(),
      rateLimitedUntil: new Date(past).toISOString(),
    });
    // The reset is in the past, but no poll has succeeded since: the banner (and the
    // stale marking it drives) must still show.
    const held = env.service.sync.status(P);
    expect(held.rateLimited).toBe(true);
    expect(held.rateLimitResetAt).toBe(new Date(past).toISOString());

    await env.service.syncNow(P); // manual sync succeeds after the reset
    const cleared = env.service.sync.status(P);
    expect(cleared.rateLimited).toBe(false);
    expect(cleared.rateLimitResetAt).toBeNull();
    expect(Date.parse(cleared.lastSuccessfulSyncAt ?? "")).toBeGreaterThan(past);
  });

  it("a rate-limit 403 while filling new comments arms the pause and degrades the event", async () => {
    const issue = env.gh.addIssue({ title: "Bug" });
    await env.service.syncNow(P);
    const succeeded = env.service.sync.status(P).lastSuccessfulSyncAt;
    env.gh.touch(issue.number, (i) =>
      i.comments.push({ id: 7, body: "Still broken", author: "lee", createdAt: env.gh.tick() }),
    );
    env.gh.commentFillRateLimited = true;
    const mark = env.events.length;
    await expect(env.service.syncNow(P)).rejects.toBeInstanceOf(GithubRateLimitError);
    const types = env.events.slice(mark).map((e) => e.type);
    expect(types).toContain("issue.updated");
    expect(types).not.toContain("issue.commented");
    const status = env.service.sync.status(P);
    expect(status.rateLimited).toBe(true);
    expect(status.lastSuccessfulSyncAt).toBe(succeeded);
    expect(env.logs.some((l) => l.includes("1 comment fill(s) failed"))).toBe(true);
  });

  it("a forbidden comment fill is counted and logged, degrades the event, and the poll still succeeds", async () => {
    const issue = env.gh.addIssue({ title: "Bug" });
    await env.service.syncNow(P);
    env.gh.touch(issue.number, (i) =>
      i.comments.push({ id: 7, body: "Still broken", author: "lee", createdAt: env.gh.tick() }),
    );
    env.gh.commentFillForbidden = true;
    const mark = env.events.length;
    await env.service.syncNow(P);
    const types = env.events.slice(mark).map((e) => e.type);
    expect(types).toContain("issue.updated");
    expect(types).not.toContain("issue.commented");
    expect(env.service.sync.status(P).rateLimited).toBe(false);
    expect(env.logs.some((l) => l.includes("1 comment fill(s) failed"))).toBe(true);
  });
});
