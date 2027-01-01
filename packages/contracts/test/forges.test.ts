import { describe, expect, it } from "vitest";
import {
  AzureCommentRequest,
  AzureConnection,
  AzureCreateIssueRequest,
  AzureCreatePullRequestRequest,
  AzureDevOpsRepo,
  AzureIssueListQuery,
  AzureListQuery,
  AzureMergePullRequestRequest,
  AzurePullRequestComment,
  AzurePullRequestCommentRequest,
  AzurePullRequestCommentResponse,
  AzurePullRequestCommentsResponse,
  AzurePullRequestResponse,
  AzurePullRequestsResponse,
  AzureUpdateIssueRequest,
  ForgeRemote,
  forgeRepoLabel,
  Project,
  parseAzureDevOpsRemote,
  parseForgeRemote,
  parseGitHubRemote,
  SecretKey,
} from "../src";

const azure = (url: string) => parseAzureDevOpsRemote(url);

describe("forge remotes", () => {
  it("parses GitHub remotes in every common form, as before", () => {
    for (const url of [
      "https://github.com/octo/app.git",
      "https://github.com/octo/app",
      "git@github.com:octo/app.git",
      "ssh://git@github.com/octo/app.git",
    ]) {
      expect(parseGitHubRemote(url)).toEqual({ owner: "octo", repo: "app" });
    }
    expect(parseGitHubRemote("https://gitlab.com/octo/app.git")).toBeNull();
  });

  it("parses Azure DevOps cloud remotes from https, ssh and legacy URLs", () => {
    expect(azure("https://dev.azure.com/acme/Widgets/_git/widgets")).toMatchObject({
      kind: "azure_devops",
      organization: "acme",
      project: "Widgets",
      repo: "widgets",
      baseUrl: "https://dev.azure.com/acme",
    });
    expect(azure("https://dev.azure.com/acme/My%20Project/_git/my%20repo.git")).toMatchObject({
      organization: "acme",
      project: "My Project",
      repo: "my repo",
    });
    expect(azure("git@ssh.dev.azure.com:v3/acme/Widgets/widgets")).toMatchObject({
      organization: "acme",
      project: "Widgets",
      repo: "widgets",
      baseUrl: "https://dev.azure.com/acme",
    });
    expect(azure("https://acme.visualstudio.com/Widgets/_git/widgets")).toMatchObject({
      organization: "acme",
      project: "Widgets",
      repo: "widgets",
      baseUrl: "https://acme.visualstudio.com",
    });
  });

  it("parses Azure DevOps Server (on-prem) remotes with a collection prefix", () => {
    expect(
      azure("https://ado.acme.internal/tfs/DefaultCollection/Widgets/_git/widgets"),
    ).toMatchObject({
      organization: "DefaultCollection",
      project: "Widgets",
      repo: "widgets",
      baseUrl: "https://ado.acme.internal/tfs/DefaultCollection",
    });
    expect(azure("http://ado.acme.internal:8080/Widgets/_git/widgets")).toMatchObject({
      organization: "ado.acme.internal",
      project: "Widgets",
      repo: "widgets",
      baseUrl: "http://ado.acme.internal:8080",
    });
  });

  it("strips credentials and rejects URLs that are not a forge", () => {
    const repo = azure("https://me:secret@dev.azure.com/acme/Widgets/_git/widgets");
    if (!repo) throw new Error("expected an Azure DevOps remote");
    expect(repo.remoteUrl).not.toContain("secret");
    expect(forgeRepoLabel(repo)).toBe("acme/Widgets/widgets");
    expect(azure("https://dev.azure.com/acme/Widgets")).toBeNull();
    expect(azure("git@github.com:octo/app.git")).toBeNull();
    expect(parseForgeRemote("https://github.com/octo/app")).toEqual({
      kind: "github",
      owner: "octo",
      repo: "app",
    });
  });

  it("round-trips the forge contracts and the Azure secret key", () => {
    const repo = azure("https://dev.azure.com/acme/Widgets/_git/widgets");
    expect(ForgeRemote.parse(repo)).toEqual(repo);
    expect(AzureDevOpsRepo.parse(repo)).toEqual(repo);
    expect(SecretKey.parse("azure.token")).toBe("azure.token");
    expect(
      AzureConnection.parse({ configured: false, backend: "memory", message: null }),
    ).toMatchObject({ configured: false });
    expect(AzureListQuery.parse({})).toEqual({ state: "open", limit: 50 });
    expect(AzurePullRequestsResponse.safeParse({ repo, prs: [] }).success).toBe(true);
    expect(AzureIssueListQuery.parse({ labels: "bug, perf", limit: "5" })).toEqual({
      state: "open",
      labels: "bug, perf",
      limit: 5,
    });
    expect(AzureCreateIssueRequest.parse({ title: "Slow login" })).toEqual({
      title: "Slow login",
      body: "",
      labels: [],
    });
    expect(AzureCommentRequest.safeParse({ body: "" }).success).toBe(false);
    expect(AzureUpdateIssueRequest.parse({ status: "completed" })).toEqual({
      status: "completed",
    });
  });

  it("round-trips the Azure pull-request write contracts", () => {
    const repo = azure("https://dev.azure.com/acme/Widgets/_git/widgets");
    if (!repo) throw new Error("expected an Azure DevOps remote");
    const created = AzureCreatePullRequestRequest.parse({
      title: "Add retry",
      sourceBranch: "refs/heads/feature/retry",
      targetBranch: "main",
      draft: true,
    });
    expect(created).toEqual({
      title: "Add retry",
      sourceBranch: "refs/heads/feature/retry",
      targetBranch: "main",
      draft: true,
    });
    expect(
      AzureCreatePullRequestRequest.safeParse({ title: "", sourceBranch: "a", targetBranch: "b" })
        .success,
    ).toBe(false);

    const comment = AzurePullRequestComment.parse({
      id: 1,
      author: "Ada",
      body: "Looks good",
      createdAt: "2026-01-01T00:00:00.000Z",
      url: "https://dev.azure.com/acme/Widgets/_git/widgets/pullrequest/7",
    });
    expect(AzurePullRequestComment.parse(comment)).toEqual(comment);
    expect(AzurePullRequestCommentRequest.parse({ body: "Looks good" })).toEqual({
      body: "Looks good",
    });
    expect(AzurePullRequestCommentRequest.safeParse({ body: "" }).success).toBe(false);
    expect(AzurePullRequestCommentResponse.safeParse({ repo, comment }).success).toBe(true);
    expect(AzurePullRequestCommentsResponse.safeParse({ repo, comments: [comment] }).success).toBe(
      true,
    );

    expect(AzureMergePullRequestRequest.parse({})).toEqual({
      deleteSourceBranch: false,
      transitionWorkItems: false,
      bypassPolicy: false,
    });
    expect(
      AzureMergePullRequestRequest.parse({
        commitMessage: "Merge retry",
        deleteSourceBranch: true,
        transitionWorkItems: true,
        bypassPolicy: true,
      }),
    ).toEqual({
      commitMessage: "Merge retry",
      deleteSourceBranch: true,
      transitionWorkItems: true,
      bypassPolicy: true,
    });

    const pr = {
      id: "p-az:7",
      projectId: "p-az",
      number: 7,
      title: "Add retry",
      state: "open",
      url: "https://dev.azure.com/acme/Widgets/_git/widgets/pullrequest/7",
      author: "Ada",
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
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      mergedAt: null,
      closedAt: null,
    };
    expect(AzurePullRequestResponse.parse({ repo, pr })).toEqual({ repo, pr });
  });

  it("round-trips a local project that carries an Azure DevOps remote (read-only surfacing)", () => {
    const azureDevOps = azure("https://dev.azure.com/acme/Widgets/_git/widgets");
    const project = Project.parse({
      id: "p1",
      name: "Widgets",
      slug: "widgets",
      path: "/tmp/widgets",
      defaultBranch: "main",
      defaultProvider: null,
      autonomy: null,
      timezone: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
      kind: "local",
      azureDevOps,
    });
    expect(project.kind).toBe("local");
    if (project.kind !== "local") throw new Error("expected local");
    expect(project.azureDevOps?.organization).toBe("acme");
    expect(project.azureDevOps?.project).toBe("Widgets");
    expect(Project.parse(project)).toEqual(project);
  });
});
