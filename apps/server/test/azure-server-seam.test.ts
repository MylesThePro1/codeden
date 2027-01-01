import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type GithubIssue,
  type GithubPr,
  MergePrRequest,
  Project,
  parseAzureDevOpsRemote,
  WorkQueueQuery,
} from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { projectToRow, rowToProject } from "../src/db/rows";
import { trackerKindOf } from "../src/services/factory/tracker-kind";
import type { AzurePullRequestRaw } from "../src/services/forges/azure/rows";
import { AzureDevOpsService } from "../src/services/forges/azure/service";
import { MemorySecretStore } from "../src/services/secrets";
import { AZURE_ORIGIN, AZURE_PAT, AZURE_VIEWER, azureExec, fakeAzure } from "./support/fake-azure";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

const ts = "2026-12-16T09:00:00.000Z";

const assertPatOnlyInHeader = (calls: Array<{ url: string; authorization: string | null }>) => {
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call.url).not.toContain(AZURE_PAT);
    const decoded = Buffer.from(
      (call.authorization ?? "").replace("Basic ", ""),
      "base64",
    ).toString();
    expect(decoded).toBe(`:${AZURE_PAT}`);
  }
};

const PR: AzurePullRequestRaw = {
  pullRequestId: 5,
  title: "Add retry",
  description: "Body text",
  status: "active",
  sourceRefName: "refs/heads/feature/retry",
  targetRefName: "refs/heads/main",
  mergeStatus: "succeeded",
  lastMergeSourceCommit: { commitId: "abc123" },
  createdBy: { displayName: AZURE_VIEWER },
  creationDate: ts,
};

const envs: GithubEnv[] = [];

async function azureEnv(opts: { pullRequests?: AzurePullRequestRaw[] } = {}) {
  const fake = fakeAzure({
    pullRequests: opts.pullRequests ?? [],
    changes: {
      5: [
        { changeType: "edit", item: { path: "/src/a.ts" } },
        {
          changeType: "rename",
          item: { path: "/src/b.ts" },
          originalPath: "/src/old.ts",
        },
        { changeType: "edit", item: { path: "/src", isFolder: true } },
      ],
    },
  });
  const secrets = new MemorySecretStore();
  await secrets.set("azure.token", AZURE_PAT);
  const azure = new AzureDevOpsService({
    secrets,
    exec: azureExec(AZURE_ORIGIN),
    fetch: fake.fetch,
  });
  const env = createGithubEnv({ azure });
  envs.push(env);
  const azureProject = Project.parse({
    ...env.localProject,
    id: "p-az",
    name: "Widgets",
    slug: "widgets",
    path: "C:/work/widgets",
    kind: "local",
    isGitRepo: true,
    azureDevOps: parseAzureDevOpsRemote(AZURE_ORIGIN),
  });
  const get = env.projects.get.bind(env.projects);
  const list = env.projects.list.bind(env.projects);
  env.projects.get = (id) => (id === azureProject.id ? azureProject : get(id));
  env.projects.list = (opts) => {
    const rest = list(opts).filter((p) => p.id !== azureProject.id);
    return [...rest, azureProject];
  };
  return { env, fake, azure, azureProject };
}

afterEach(async () => {
  for (const env of envs.splice(0)) await env.close();
});

describe("Azure DevOps issue writes through GithubService", () => {
  it("creates, reads, comments, labels and closes work items via the tracker seam", async () => {
    const { env, fake, azureProject } = await azureEnv();
    const created = await env.service.createIssue(azureProject.id, {
      title: "Add retry",
      body: "Retries failed calls",
      labels: ["bug"],
    });
    expect(created).toMatchObject({
      projectId: "p-az",
      number: 100,
      title: "Add retry",
      state: "open",
      labels: ["bug"],
      body: "Retries failed calls",
    });
    expect(created.url).toContain("/_workitems/edit/100");

    const commented = await env.service.commentOnIssue(azureProject.id, 100, "Looks good");
    expect(commented.id).toBeGreaterThan(0);
    expect(commented.url).toContain("#comment-");

    const labeled = await env.service.labelIssue(azureProject.id, 100, {
      add: ["triage"],
      remove: [],
    });
    expect(labeled.labels).toEqual(expect.arrayContaining(["bug", "triage"]));

    const details = await env.service.getIssue(azureProject.id, 100);
    expect(details.recentComments.map((c) => c.body)).toContain("Looks good");

    const closed = await env.service.setIssueState(azureProject.id, 100, {
      state: "closed",
      reason: "completed",
    });
    expect(closed.state).toBe("closed");
    const reopened = await env.service.setIssueState(azureProject.id, 100, { state: "open" });
    expect(reopened.state).toBe("open");

    await expect(
      env.service.triageIssue(azureProject.id, 100, {
        decision: "ready",
        labels: [],
        removeLabels: [],
        close: false,
      }),
    ).rejects.toMatchObject({ code: "triage_unsupported" });

    assertPatOnlyInHeader(fake.calls);
    expect(JSON.stringify({ created, commented, labeled, details, closed })).not.toContain(
      AZURE_PAT,
    );
  });
});

describe("Azure DevOps pull requests through GithubService", () => {
  it("reads PR status, details and diff with honest zeros and null patches", async () => {
    const { env, fake, azureProject } = await azureEnv({ pullRequests: [PR] });
    const status = await env.service.getPrStatus(azureProject.id, 5);
    expect(status).toMatchObject({
      id: "p-az:5",
      number: 5,
      title: "Add retry",
      state: "open",
      headSha: "abc123",
      mergeable: "mergeable",
    });

    const details = await env.service.getPrDetails("p-az:5");
    expect(details).toMatchObject({
      body: "Body text",
      additions: 0,
      deletions: 0,
      changedFiles: 2,
      mergeState: "clean",
    });
    expect(details.files).toEqual([
      { path: "src/a.ts", status: "modified", additions: 0, deletions: 0 },
      {
        path: "src/b.ts",
        previousPath: "src/old.ts",
        status: "renamed",
        additions: 0,
        deletions: 0,
      },
    ]);

    const diff = await env.service.getPrDiff("p-az:5");
    expect(diff.headSha).toBe("abc123");
    expect(diff.changedFiles).toBe(2);
    expect(diff.files.map((f) => f.patch)).toEqual([null, null]);
    assertPatOnlyInHeader(fake.calls);
  });

  it("merges through the Azure pull request write path", async () => {
    const { env, fake } = await azureEnv({ pullRequests: [PR] });
    const res = await env.service.requestMerge("p-az:5", MergePrRequest.parse({}));
    expect(res).toEqual({ merged: true, sha: null });
    const patch = fake.calls.find((call) => call.method === "PATCH");
    expect(patch?.url).toContain("/pullrequests/5");
    expect(JSON.parse(patch?.body ?? "{}")).toMatchObject({ status: "completed" });
    assertPatOnlyInHeader(fake.calls);
  });

  it("pushes the session branch and creates then updates an Azure pull request", async () => {
    const { env, fake, azureProject } = await azureEnv();
    const session = env.addSession({
      projectId: azureProject.id,
      branch: "feature/retry",
      baseBranch: "main",
      worktreePath: env.dir,
      cwd: env.dir,
    });
    const created = await env.service.createPullRequest(session.id, {
      title: "Add retry",
      body: "Retries failed calls",
    });
    expect(created).toMatchObject({
      number: 1,
      branch: "feature/retry",
      base: "main",
      created: true,
      commit: null,
      forcePushed: false,
    });
    expect(env.runnerCalls.some((c) => c.name === "git.push")).toBe(true);
    const pushed = env.repo.get(session.id);
    expect(pushed.pr).toMatchObject({ number: 1, title: "Add retry" });

    const updated = await env.service.createPullRequest(session.id, {
      title: "Add retry v2",
      body: "Retries failed calls",
    });
    expect(updated).toMatchObject({ number: 1, created: false });
    expect(fake.pullRequests.get(1)?.title).toBe("Add retry v2");
    expect(JSON.stringify({ created, updated })).not.toContain(AZURE_PAT);
  });
});

describe("Azure DevOps evidence attach", () => {
  it("publishes files through the push API and comments the PAT only in headers", async () => {
    const { env, fake, azureProject } = await azureEnv({ pullRequests: [PR] });
    writeFileSync(join(env.dir, "evidence.txt"), "all tests passed");
    const session = env.addSession({
      projectId: azureProject.id,
      worktreePath: env.dir,
      cwd: env.dir,
    });
    const result = await env.service.attachEvidence(session.id, {
      target: { kind: "pr", number: 5 },
      files: [{ path: "evidence.txt" }],
      summary: "Verified retry",
    });
    expect(result.target).toEqual({ kind: "pr", number: 5 });
    expect(result.commit).toBe("evidence-1");
    expect(result.files).toEqual([
      {
        name: "evidence.txt",
        url: expect.stringContaining("/Widgets/_git/widgets?path=%2Fpr-5%2F"),
      },
    ]);
    expect(result.files[0]?.url).toContain("version=GCevidence-1");
    expect(result.commentUrl).toContain("/pullrequest/5");
    expect(fake.pushes).toHaveLength(1);
    expect(fake.refs.get("refs/heads/codeden/evidence")).toBe("evidence-1");
    const comment = [...(fake.prThreads.get(5) ?? [])].at(-1)?.comments?.[0]?.content ?? "";
    expect(comment).toContain("### Evidence from CodeDen");
    expect(comment).toContain("Verified retry");
    assertPatOnlyInHeader(fake.calls);
    expect(JSON.stringify(result)).not.toContain(AZURE_PAT);
  });

  it("comments on a work item when the target is an issue", async () => {
    const { env, fake, azureProject } = await azureEnv();
    const issue = await env.service.createIssue(azureProject.id, {
      title: "Fix retry",
      body: "",
      labels: [],
    });
    writeFileSync(join(env.dir, "evidence.png"), "not really a png");
    const session = env.addSession({
      projectId: azureProject.id,
      worktreePath: env.dir,
      cwd: env.dir,
    });
    const result = await env.service.attachEvidence(session.id, {
      target: { kind: "issue", number: issue.number },
      files: [{ path: "evidence.png" }],
    });
    expect(result.commentUrl).toContain(`#comment-`);
    const posted = fake.comments.get(issue.number) ?? [];
    expect(posted.at(-1)?.text).toContain("![evidence.png]");
    expect(
      fake.branchFiles
        .get("refs/heads/codeden/evidence")
        ?.has(`/issue-${issue.number}/${session.id}/evidence.png`),
    ).toBe(true);
  });
});

describe("Azure DevOps in the work queue and factory tracker status", () => {
  it("includes synced Azure issues and PRs and labels the project as azure", async () => {
    const { env, azureProject } = await azureEnv();
    const issue: GithubIssue = {
      projectId: azureProject.id,
      number: 100,
      title: "Work item",
      state: "open",
      url: "https://dev.azure.com/acme/Widgets/_workitems/edit/100",
      labels: [],
      author: AZURE_VIEWER,
      body: null,
      comments: 0,
      createdAt: ts,
      updatedAt: ts,
      closedAt: null,
      sessionIds: [],
    };
    const pr: GithubPr = {
      id: `${azureProject.id}:5`,
      projectId: azureProject.id,
      number: 5,
      title: "Add retry",
      state: "open",
      url: "https://dev.azure.com/acme/Widgets/_git/widgets/pullrequest/5",
      author: AZURE_VIEWER,
      headBranch: "feature/retry",
      baseBranch: "main",
      headSha: "abc123",
      checks: { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
      reviewDecision: "none",
      reviews: [],
      mergeable: "unknown",
      linkedIssues: [],
      commits: [],
      sessionId: null,
      createdAt: ts,
      updatedAt: ts,
      mergedAt: null,
      closedAt: null,
    };
    env.store.append([
      {
        type: "github.synced",
        sessionId: null,
        payload: { projectId: azureProject.id, issues: [issue], prs: [pr] },
      },
    ]);
    const queue = await env.service.workQueue(WorkQueueQuery.parse({ kind: "all", limit: 10 }));
    expect(queue.entries.map((e) => `${e.kind}:${e.number}`)).toEqual(
      expect.arrayContaining(["issue:100", "pr:5"]),
    );
    expect(queue.entries.find((e) => e.kind === "issue")).toMatchObject({
      repo: "Widgets/widgets",
    });
    expect(queue.projects.find((p) => p.id === azureProject.id)).toMatchObject({
      kind: "azure",
      repo: "Widgets/widgets",
    });
    expect(queue.counts).toMatchObject({ issues: 1, prs: 1 });
  });

  it("reports the factory tracker kind as azure for Azure-backed projects", () => {
    const base = {
      kind: "local",
      azureDevOps: parseAzureDevOpsRemote(AZURE_ORIGIN),
    };
    expect(trackerKindOf({ kind: "github" })).toBe("github");
    expect(trackerKindOf({ kind: "local" })).toBe("local");
    expect(trackerKindOf(base)).toBe("azure");
  });
});

describe("Azure DevOps project persistence", () => {
  it("round-trips the Azure remote through the project row", () => {
    const remote = parseAzureDevOpsRemote(AZURE_ORIGIN);
    const azure = Project.parse({
      id: "p-az",
      name: "Widgets",
      slug: "widgets",
      path: "C:/work/widgets",
      kind: "local",
      defaultBranch: "main",
      defaultProvider: null,
      autonomy: null,
      timezone: null,
      createdAt: ts,
      updatedAt: ts,
      archivedAt: null,
      azureDevOps: remote,
    });
    const restored = rowToProject(projectToRow(azure));
    expect(restored.kind === "local" ? restored.azureDevOps : undefined).toEqual(remote);
  });
});
