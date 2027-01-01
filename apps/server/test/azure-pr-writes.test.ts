import { Project } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { AzurePullRequestRaw } from "../src/services/forges/azure/rows";
import { AzureDevOpsService } from "../src/services/forges/azure/service";
import { MemorySecretStore } from "../src/services/secrets";
import { AZURE_ORIGIN, AZURE_PAT, AZURE_VIEWER, azureExec, fakeAzure } from "./support/fake-azure";

const ts = "2026-12-16T09:00:00.000Z";

const widgets = Project.parse({
  kind: "local",
  id: "p-az",
  name: "Widgets",
  slug: "widgets",
  path: "C:/work/widgets",
  defaultBranch: "main",
  defaultProvider: null,
  autonomy: null,
  timezone: null,
  createdAt: ts,
  updatedAt: ts,
  archivedAt: null,
});

async function env(opts: { pat?: string | null; pullRequests?: AzurePullRequestRaw[] } = {}) {
  const fake = fakeAzure({ pullRequests: opts.pullRequests });
  const secrets = new MemorySecretStore();
  if (opts.pat !== null) await secrets.set("azure.token", opts.pat ?? AZURE_PAT);
  const azure = new AzureDevOpsService({
    secrets,
    exec: azureExec(AZURE_ORIGIN),
    fetch: fake.fetch,
  });
  return { azure, fake };
}

const createInput = {
  title: "Add retry",
  description: "Retries failed calls",
  sourceBranch: "feature/retry",
  targetBranch: "main",
};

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

describe("Azure DevOps pull-request writes", () => {
  it("creates a pull request, normalizing branch refs", async () => {
    const { azure, fake } = await env();
    const created = await azure.createPullRequest(widgets, {
      ...createInput,
      targetBranch: "refs/heads/main",
      draft: true,
    });
    expect(created.repo.repo).toBe("widgets");
    expect(created.pr).toMatchObject({
      id: "p-az:1",
      number: 1,
      title: "Add retry",
      state: "draft",
      headBranch: "feature/retry",
      baseBranch: "main",
      headSha: "source-1",
      author: AZURE_VIEWER,
    });
    const post = fake.calls.find((call) => call.method === "POST");
    expect(post?.contentType).toBe("application/json");
    expect(JSON.parse(post?.body ?? "{}")).toMatchObject({
      title: "Add retry",
      description: "Retries failed calls",
      sourceRefName: "refs/heads/feature/retry",
      targetRefName: "refs/heads/main",
      isDraft: true,
    });
  });

  it("rejects empty branches and refs that are not branches", async () => {
    const { azure } = await env();
    for (const input of [
      { ...createInput, sourceBranch: " " },
      { ...createInput, targetBranch: "" },
      { ...createInput, targetBranch: "refs/heads/" },
      { ...createInput, sourceBranch: "refs/tags/v1" },
    ]) {
      await expect(azure.createPullRequest(widgets, input)).rejects.toMatchObject({
        code: "invalid_branch",
      });
    }
  });

  it("posts a comment and lists a pull request's comments", async () => {
    const { azure, fake } = await env();
    const { pr } = await azure.createPullRequest(widgets, createInput);
    const posted = await azure.commentOnPullRequest(widgets, pr.number, "Looks good");
    expect(posted.comment).toMatchObject({
      author: AZURE_VIEWER,
      body: "Looks good",
    });
    expect(posted.comment.id).toBeGreaterThan(0);
    expect(posted.comment.url).toContain(`/pullrequest/${pr.number}`);
    const listed = await azure.pullRequestComments(widgets, pr.number);
    expect(listed.comments).toHaveLength(1);
    expect(listed.comments[0]).toMatchObject({ body: "Looks good", author: AZURE_VIEWER });
    const post = fake.calls.find((call) => call.method === "POST" && call.url.includes("/threads"));
    expect(post?.url).toContain("/git/repositories/widgets/pullrequests/1/threads");
    expect(post?.contentType).toBe("application/json");
  });

  it("lists only user comments, oldest first, with the web discussion URL", async () => {
    const { azure, fake } = await env({
      pullRequests: [
        {
          pullRequestId: 7,
          title: "Add retry",
          status: "active",
          lastMergeSourceCommit: { commitId: "source-7" },
        },
      ],
    });
    fake.prThreads.set(7, [
      {
        id: 2,
        comments: [
          {
            id: 3,
            content: "Second",
            commentType: 1,
            publishedDate: "2026-12-16T10:00:00.000Z",
            _links: {
              self: { href: "https://dev.azure.com/acme/Widgets/_apis/git/pullrequests/7" },
            },
          },
          {
            id: 4,
            content: "A vote",
            commentType: "system",
            publishedDate: "2026-12-16T09:30:00.000Z",
          },
          {
            id: 5,
            content: "Deleted",
            commentType: 1,
            isDeleted: true,
            publishedDate: "2026-12-16T09:00:00.000Z",
          },
        ],
      },
      {
        id: 1,
        comments: [
          {
            id: 1,
            content: "First",
            commentType: "text",
            publishedDate: "2026-12-16T09:00:00.000Z",
          },
        ],
      },
    ]);
    const listed = await azure.pullRequestComments(widgets, 7);
    expect(listed.comments.map((c) => c.body)).toEqual(["First", "Second"]);
    expect(listed.comments[1]?.url).toBe(
      "https://dev.azure.com/acme/Widgets/_git/widgets/pullrequest/7?discussionId=2",
    );
  });

  it("completes a pull request with a plain JSON PATCH", async () => {
    const { azure, fake } = await env();
    const { pr } = await azure.createPullRequest(widgets, createInput);
    const merged = await azure.mergePullRequest(widgets, pr.number, {
      commitMessage: "Merge retry",
      deleteSourceBranch: true,
      transitionWorkItems: true,
      bypassPolicy: true,
    });
    expect(merged.repo.repo).toBe("widgets");
    expect(merged.pr).toMatchObject({ number: 1, state: "merged", mergedAt: expect.any(String) });
    const get = fake.calls.find(
      (call) => call.method === "GET" && /pullrequests\/1(?:\?|$)/.test(call.url),
    );
    expect(get?.url).toContain("/git/repositories/widgets/pullrequests/1");
    const patch = fake.calls.find((call) => call.method === "PATCH");
    expect(patch?.url).toContain("/git/repositories/widgets/pullrequests/1");
    expect(patch?.contentType).toBe("application/json");
    expect(JSON.parse(patch?.body ?? "{}")).toEqual({
      status: "completed",
      lastMergeSourceCommit: { commitId: "source-1" },
      completionOptions: {
        mergeCommitMessage: "Merge retry",
        deleteSourceBranch: true,
        transitionWorkItems: true,
        bypassPolicy: true,
      },
    });
  });

  it("refuses writes without a PAT and never puts the PAT outside the Authorization header", async () => {
    const missing = await env({ pat: null });
    await expect(missing.azure.createPullRequest(widgets, createInput)).rejects.toMatchObject({
      code: "azure_not_connected",
    });
    await expect(
      missing.azure.commentOnPullRequest(widgets, 1, "Looks good"),
    ).rejects.toMatchObject({ code: "azure_not_connected" });
    await expect(missing.azure.pullRequestComments(widgets, 1)).rejects.toMatchObject({
      code: "azure_not_connected",
    });
    await expect(missing.azure.mergePullRequest(widgets, 1, {})).rejects.toMatchObject({
      code: "azure_not_connected",
    });

    const { azure, fake } = await env();
    const created = await azure.createPullRequest(widgets, createInput);
    const commented = await azure.commentOnPullRequest(widgets, created.pr.number, "Looks good");
    const listed = await azure.pullRequestComments(widgets, created.pr.number);
    const merged = await azure.mergePullRequest(widgets, created.pr.number, {});
    assertPatOnlyInHeader(fake.calls);
    for (const value of [created, commented, listed, merged]) {
      expect(JSON.stringify(value)).not.toContain(AZURE_PAT);
    }
  });
});
