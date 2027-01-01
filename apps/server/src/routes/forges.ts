import {
  AzureCommentRequest,
  AzureCreateIssueRequest,
  AzureCreatePullRequestRequest,
  AzureIssueListQuery,
  AzureListQuery,
  AzureMergePullRequestRequest,
  AzurePullRequestCommentRequest,
  AzureUpdateIssueRequest,
} from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { badRequest, conflict } from "../services/errors";
import { jsonBody, queryOf } from "./validate";

/**
 * `/api/forges/azure` (docs/competitive-gaps.md): the Azure DevOps forge path. A project is
 * found by its folder's `origin` remote; repositories, pull requests (builds as checks) and
 * builds are fetched live and returned in the existing GitHub shapes. Work items are read and
 * written through the project's `IssueTracker` adapter, the same port the factory uses.
 *
 * The PAT is read from the OS keychain and never appears in a response.
 */
export function forgeRoutes(s: AppServices) {
  const project = (id: string) => s.projects.get(id);
  const trackerFor = async (projectId: string) => {
    const tracker = await s.github.trackers.forProjectId(projectId);
    if (!tracker) {
      throw conflict("This project has no issue tracker", "no_issue_tracker");
    }
    return tracker;
  };
  const workItemNumber = (raw: string): number => {
    const number = Number(raw);
    if (!Number.isInteger(number) || number < 1) {
      throw badRequest("Invalid work item number", "invalid_work_item");
    }
    return number;
  };
  const pullRequestNumber = (raw: string): number => {
    const number = Number(raw);
    if (!Number.isInteger(number) || number < 1) {
      throw badRequest("Invalid pull request number", "invalid_pull_request");
    }
    return number;
  };
  return new Hono()
    .get("/azure/status", async (c) => c.json(await s.azure.connection()))
    .get("/azure/projects/:projectId", async (c) =>
      c.json({ repo: await s.azure.repoForProject(project(c.req.param("projectId"))) }),
    )
    .get("/azure/projects/:projectId/repositories", async (c) =>
      c.json(await s.azure.repositories(project(c.req.param("projectId")))),
    )
    .get("/azure/projects/:projectId/pull-requests", queryOf(AzureListQuery), async (c) => {
      const query = c.req.valid("query");
      return c.json(
        await s.azure.pullRequests(project(c.req.param("projectId")), {
          state: query.state,
          limit: query.limit,
        }),
      );
    })
    .post(
      "/azure/projects/:projectId/pull-requests",
      jsonBody(AzureCreatePullRequestRequest),
      async (c) => {
        const created = await s.azure.createPullRequest(
          project(c.req.param("projectId")),
          c.req.valid("json"),
        );
        return c.json(created, 201);
      },
    )
    .get("/azure/projects/:projectId/pull-requests/:number/comments", async (c) => {
      return c.json(
        await s.azure.pullRequestComments(
          project(c.req.param("projectId")),
          pullRequestNumber(c.req.param("number")),
        ),
      );
    })
    .post(
      "/azure/projects/:projectId/pull-requests/:number/comments",
      jsonBody(AzurePullRequestCommentRequest),
      async (c) => {
        return c.json(
          await s.azure.commentOnPullRequest(
            project(c.req.param("projectId")),
            pullRequestNumber(c.req.param("number")),
            c.req.valid("json").body,
          ),
          201,
        );
      },
    )
    .post(
      "/azure/projects/:projectId/pull-requests/:number/merge",
      jsonBody(AzureMergePullRequestRequest),
      async (c) => {
        return c.json(
          await s.azure.mergePullRequest(
            project(c.req.param("projectId")),
            pullRequestNumber(c.req.param("number")),
            c.req.valid("json"),
          ),
        );
      },
    )
    .get("/azure/projects/:projectId/work-items", queryOf(AzureListQuery), async (c) => {
      const query = c.req.valid("query");
      return c.json(
        await s.azure.workItems(project(c.req.param("projectId")), { limit: query.limit }),
      );
    })
    .get("/azure/projects/:projectId/builds", async (c) =>
      c.json(await s.azure.buildsSummary(project(c.req.param("projectId")))),
    )
    .get("/azure/projects/:projectId/issues", queryOf(AzureIssueListQuery), async (c) => {
      const query = c.req.valid("query");
      const tracker = await trackerFor(c.req.param("projectId"));
      return c.json(
        await tracker.listIssues({
          state: query.state,
          limit: query.limit,
          ...(query.labels
            ? {
                labels: query.labels
                  .split(",")
                  .map((l) => l.trim())
                  .filter(Boolean),
              }
            : {}),
        }),
      );
    })
    .get("/azure/projects/:projectId/issues/:number", async (c) => {
      const tracker = await trackerFor(c.req.param("projectId"));
      return c.json(await tracker.getIssue(workItemNumber(c.req.param("number"))));
    })
    .post("/azure/projects/:projectId/issues", jsonBody(AzureCreateIssueRequest), async (c) => {
      const tracker = await trackerFor(c.req.param("projectId"));
      return c.json(await tracker.createIssue(c.req.valid("json")));
    })
    .post(
      "/azure/projects/:projectId/issues/:number/comments",
      jsonBody(AzureCommentRequest),
      async (c) => {
        const tracker = await trackerFor(c.req.param("projectId"));
        return c.json(
          await tracker.comment(workItemNumber(c.req.param("number")), c.req.valid("json").body),
        );
      },
    )
    .patch(
      "/azure/projects/:projectId/issues/:number",
      jsonBody(AzureUpdateIssueRequest),
      async (c) => {
        const tracker = await trackerFor(c.req.param("projectId"));
        const number = workItemNumber(c.req.param("number"));
        const change = c.req.valid("json");
        if (change.labels) await tracker.setLabels(number, change.labels);
        if (change.status) await tracker.setStatus(number, change.status);
        return c.json({ ok: true });
      },
    );
}
