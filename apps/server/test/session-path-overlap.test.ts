import { type GithubIssue, GithubPr, type Project, StartSessionResponse } from "@codeden/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, startHarness, waitUntil } from "./support/harness";

describe("session path overlap", () => {
  let h: Harness;

  const start = async (body: Record<string, unknown>) => {
    const res = await h.api("POST", "/sessions", {
      projectId: h.projectId,
      provider: "fake",
      ...body,
    });
    return StartSessionResponse.parse(res.body);
  };
  const claims = () => h.server.services.factory.data.pathClaims.list(h.projectId);
  const statusIs = (id: string, ...statuses: string[]) =>
    waitUntil(async () => {
      const d = await h.detail(id);
      return statuses.includes(d.session.status) ? d : undefined;
    });

  beforeAll(async () => {
    h = await startHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("warns on overlapping explicit and issue paths, deduplicates claims, and ignores other paths", async () => {
    const first = await start({
      workKey: "issue:101",
      purpose: "Auth",
      scope: { paths: [" src/auth.ts ", "src/auth.ts"] },
      input: { text: "hold [approval]" },
    });
    if (first.status !== "started") throw new Error(`expected started: ${first.status}`);
    await statusIs(first.sessionId, "waiting");
    const owned = claims().filter((claim) => claim.sessionId === first.sessionId);
    expect(owned).toHaveLength(1);
    expect(owned[0]).toMatchObject({ path: "src/auth.ts", source: "explicit" });
    expect(owned[0]?.itemId).toBeUndefined();

    const second = await start({
      workKey: "issue:102",
      purpose: "Auth follow-up",
      scope: { paths: ["src/auth.ts"] },
      input: { text: "ok" },
    });
    if (second.status !== "started") throw new Error(`expected started: ${second.status}`);
    expect(second.overlap).toEqual({
      sessionId: second.sessionId,
      holders: [{ sessionId: first.sessionId, paths: ["src/auth.ts"] }],
    });

    // The PM tool returns the same structured overlap details.
    const tool = await h.server.services.tools.call(
      "start_session",
      {
        prompt: "Do an auth follow-up",
        purpose: "Auth follow-up via PM",
        workKey: "issue:106",
        scope: { paths: ["src/auth.ts"] },
      },
      {
        role: "pm",
        sessionId: "pm-path-test",
        projectId: h.projectId,
        caller: "mcp",
        signal: new AbortController().signal,
      },
    );
    expect(tool.isError).not.toBe(true);
    const pmResult = JSON.parse(tool.text ?? "{}");
    expect(pmResult.status).toBe("started");
    expect(pmResult.overlap).toMatchObject({
      sessionId: pmResult.sessionId,
      holders: expect.arrayContaining([
        expect.objectContaining({ sessionId: first.sessionId, paths: ["src/auth.ts"] }),
      ]),
    });

    const issue: GithubIssue = {
      projectId: h.projectId,
      number: 103,
      title: "Update src/issue-path.ts",
      state: "open",
      url: "https://example.com/issues/103",
      labels: [],
      author: "octocat",
      body: "Update src/issue-path.ts",
      comments: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      closedAt: null,
      sessionIds: [],
    };
    h.server.services.store.append([
      { type: "issue.updated", sessionId: null, payload: { issue, changes: ["imported"] } },
    ]);

    const issueHolder = await start({
      workKey: "issue:103",
      purpose: "Issue path",
      issue: {
        number: 103,
        url: "https://example.com/issues/103",
        title: "Update src/issue-path.ts",
      },
      input: { text: "hold [approval]" },
    });
    if (issueHolder.status !== "started")
      throw new Error(`expected started: ${issueHolder.status}`);
    await statusIs(issueHolder.sessionId, "waiting");
    expect(claims()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: issueHolder.sessionId,
          path: "src/issue-path.ts",
          source: "inferred",
        }),
      ]),
    );

    const issueSecond = await start({
      workKey: "issue:104",
      purpose: "Related issue path",
      issue: {
        number: 104,
        url: "https://example.com/issues/104",
        title: "Follow-up in src/issue-path.ts",
      },
      input: { text: "ok" },
    });
    if (issueSecond.status !== "started")
      throw new Error(`expected started: ${issueSecond.status}`);
    expect(issueSecond.overlap).toEqual({
      sessionId: issueSecond.sessionId,
      holders: [{ sessionId: issueHolder.sessionId, paths: ["src/issue-path.ts"] }],
    });

    const separate = await start({
      workKey: "issue:105",
      purpose: "Other work",
      scope: { paths: ["src/ui.ts"] },
      input: { text: "ok" },
    });
    if (separate.status !== "started") throw new Error(`expected started: ${separate.status}`);
    expect(separate.overlap).toBeUndefined();
  });

  it("queues overlapping starts when opted in and starts them after the holder stops", async () => {
    const patched = await h.api("PATCH", `/projects/${h.projectId}`, {
      queueOnOverlap: true,
    });
    expect(patched.status).toBe(200);
    expect((patched.body as Project).queueOnOverlap).toBe(true);

    const holder = await start({
      workKey: "issue:201",
      purpose: "Queue holder",
      scope: { paths: ["src/queue"] },
      input: { text: "hold [approval]" },
    });
    if (holder.status !== "started") throw new Error(`expected started: ${holder.status}`);
    await statusIs(holder.sessionId, "waiting");

    const queued = await start({
      workKey: "issue:202",
      purpose: "Queued overlap",
      scope: { paths: ["src/queue/file.ts"] },
      input: { text: "queued work" },
    });
    if (queued.status !== "queued") throw new Error(`expected queued: ${queued.status}`);
    expect(queued.behind).toContain(holder.sessionId);
    expect(queued.overlap).toEqual({
      sessionId: queued.sessionId,
      holders: [{ sessionId: holder.sessionId, paths: ["src/queue/file.ts"] }],
    });
    expect((await h.detail(queued.sessionId)).session.status).toBe("queued");
    expect(claims().some((claim) => claim.sessionId === queued.sessionId)).toBe(false);

    const peer = await start({
      workKey: "issue:203",
      purpose: "Queued peer",
      scope: { paths: ["src/queue/peer.ts"] },
      input: { text: "peer work" },
    });
    if (peer.status !== "queued") throw new Error(`expected queued: ${peer.status}`);
    expect(peer.behind).toContain(holder.sessionId);
    expect(claims().some((claim) => claim.sessionId === peer.sessionId)).toBe(false);

    await h.api("POST", `/sessions/${holder.sessionId}/stop`);
    await statusIs(queued.sessionId, "idle");
    await statusIs(peer.sessionId, "idle");
    expect(
      claims().some(
        (claim) => claim.sessionId === queued.sessionId && claim.path === "src/queue/file.ts",
      ),
    ).toBe(true);
  });

  it("starts queued work when a holder completes or its PR merges", async () => {
    const queueBehind = async (number: number, path: string) => {
      const holder = await start({
        workKey: `issue:${number}`,
        purpose: `Queue holder ${number}`,
        scope: { paths: [path] },
        input: { text: "hold [approval]" },
      });
      if (holder.status !== "started") throw new Error(`expected started: ${holder.status}`);
      await statusIs(holder.sessionId, "waiting");
      const queued = await start({
        workKey: `issue:${number + 1}`,
        purpose: `Queued ${number + 1}`,
        scope: { paths: [path] },
        input: { text: "queued" },
      });
      if (queued.status !== "queued") throw new Error(`expected queued: ${queued.status}`);
      return { holderId: holder.sessionId, queuedId: queued.sessionId };
    };

    const completed = await queueBehind(280, "src/queue-completed.ts");
    h.server.services.sessionRepo.update(completed.holderId, (s) => ({
      ...s,
      status: "completed",
    }));
    await statusIs(completed.queuedId, "idle");

    const merged = await queueBehind(282, "src/queue-merged.ts");
    const at = new Date().toISOString();
    const pr = GithubPr.parse({
      id: `${h.projectId}:78`,
      projectId: h.projectId,
      number: 78,
      title: "Merged queued work",
      state: "merged",
      url: "https://example.com/pull/78",
      author: null,
      headBranch: "claim-work-2",
      baseBranch: "main",
      headSha: null,
      checks: { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
      reviewDecision: "none",
      reviews: [],
      mergeable: "unknown",
      linkedIssues: [],
      commits: [],
      sessionId: merged.holderId,
      createdAt: at,
      updatedAt: at,
      mergedAt: at,
      closedAt: at,
    });
    h.server.store.append([{ type: "pr.merged", sessionId: null, payload: { pr } }]);
    await statusIs(merged.queuedId, "idle");
  });

  it("releases session-owned claims on completion, failure, archive and PR merge", async () => {
    const makeHolder = async (issue: number, path: string) => {
      const started = await start({
        workKey: `issue:${issue}`,
        purpose: `Lifecycle ${issue}`,
        scope: { paths: [path] },
        input: { text: "hold [approval]" },
      });
      if (started.status !== "started") throw new Error(`expected started: ${started.status}`);
      await statusIs(started.sessionId, "waiting");
      expect(claims().some((claim) => claim.sessionId === started.sessionId)).toBe(true);
      return started.sessionId;
    };
    const holds = (id: string) => claims().some((claim) => claim.sessionId === id);

    const completed = await makeHolder(301, "src/life-completed.ts");
    h.server.services.sessionRepo.update(completed, (s) => ({ ...s, status: "completed" }));
    expect(holds(completed)).toBe(false);

    const failed = await makeHolder(302, "src/life-failed.ts");
    h.server.services.sessionRepo.update(failed, (s) => ({ ...s, status: "failed" }));
    expect(holds(failed)).toBe(false);

    const archived = await makeHolder(303, "src/life-archived.ts");
    h.server.services.sessionRepo.update(archived, (s) => ({
      ...s,
      archivedAt: new Date().toISOString(),
    }));
    expect(holds(archived)).toBe(false);

    const merged = await makeHolder(304, "src/life-merged.ts");
    const at = new Date().toISOString();
    const pr = GithubPr.parse({
      id: `${h.projectId}:77`,
      projectId: h.projectId,
      number: 77,
      title: "Merged claim work",
      state: "merged",
      url: "https://example.com/pull/77",
      author: null,
      headBranch: "claim-work",
      baseBranch: "main",
      headSha: null,
      checks: { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
      reviewDecision: "none",
      reviews: [],
      mergeable: "unknown",
      linkedIssues: [],
      commits: [],
      sessionId: merged,
      createdAt: at,
      updatedAt: at,
      mergedAt: at,
      closedAt: at,
    });
    h.server.store.append([{ type: "pr.merged", sessionId: null, payload: { pr } }]);
    expect(holds(merged)).toBe(false);

    h.server.store.append([
      { type: "project.archived", sessionId: null, payload: { projectId: h.projectId } },
    ]);
    expect(claims()).toHaveLength(0);
  });
});
