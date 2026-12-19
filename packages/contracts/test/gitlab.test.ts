import { describe, expect, it } from "vitest";
import {
  GitLabConnection,
  GitLabMergeRequest,
  GitLabProjectResponse,
  GitLabRepo,
  GitLabSyncStatus,
} from "../src";

const ts = "2026-12-16T10:00:00.000Z";

function roundTrip<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
  return schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));
}

const checks = {
  state: "success" as const,
  total: 1,
  passed: 1,
  failed: 0,
  pending: 0,
  checks: [
    {
      name: "pipeline #9",
      status: "completed",
      conclusion: "success",
      url: "https://gitlab.com/group/sub/repo/-/pipelines/9",
      startedAt: ts,
      completedAt: ts,
    },
  ],
};

const mergeRequest = {
  id: "p1:7",
  projectId: "p1",
  number: 7,
  globalId: 700,
  title: "Add the thing",
  state: "opened",
  prState: "open" as const,
  url: "https://gitlab.com/group/sub/repo/-/merge_requests/7",
  author: "alice",
  sourceBranch: "feat/thing",
  targetBranch: "main",
  headSha: "abc123",
  draft: false,
  mergeStatus: "mergeable",
  mergeable: "mergeable" as const,
  checks,
  createdAt: ts,
  updatedAt: ts,
  mergedAt: null,
  closedAt: null,
};

const repo = {
  host: "gitlab.com",
  path: "group/sub/repo",
  remoteUrl: "https://gitlab.com/group/sub/repo.git",
  defaultBranch: "main",
};

describe("GitLab contracts", () => {
  it("round-trips a detected repository, a connection and a sync status", () => {
    expect(roundTrip(GitLabRepo, repo)).toEqual(repo);
    const connection = {
      connected: true,
      hosts: [{ host: "gitlab.com", login: "alice" }],
      message: null,
    };
    expect(roundTrip(GitLabConnection, connection)).toEqual(connection);
    const sync = {
      projectId: "p1",
      host: "gitlab.com",
      path: "group/sub/repo",
      lastSyncAt: ts,
      lastError: null,
    };
    expect(roundTrip(GitLabSyncStatus, sync)).toEqual(sync);
  });

  it("round-trips a merge request with the check shape PRs already use", () => {
    expect(roundTrip(GitLabMergeRequest, mergeRequest)).toEqual(mergeRequest);
  });

  it("round-trips the project response and never carries a token", () => {
    const response = {
      connection: {
        connected: true,
        hosts: [{ host: "gitlab.com", login: "alice" }],
        message: null,
      },
      repo,
      sync: null,
      issues: [],
      mergeRequests: [mergeRequest],
      capabilityGaps: ["reviews"],
    };
    expect(roundTrip(GitLabProjectResponse, response)).toEqual(response);
    // glab owns the token: a token in the input is not part of any GitLab shape.
    const withToken = roundTrip(GitLabConnection, {
      connected: true,
      hosts: [],
      message: null,
      token: "glpat-secret",
    });
    expect(withToken).not.toHaveProperty("token");
  });
});
