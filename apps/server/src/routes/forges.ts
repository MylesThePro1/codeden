import { AzureListQuery } from "@codeden/contracts";
import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { queryOf } from "./validate";

/**
 * `/api/forges/azure` (docs/competitive-gaps.md): the read-only Azure DevOps path. A project
 * is found by its folder's `origin` remote; repositories, pull requests (builds as checks) and
 * work items are fetched live and returned in the existing GitHub shapes.
 *
 * Nothing here writes to Azure, and nothing is stored: no projection, no background sync.
 * The PAT is read from the OS keychain and never appears in a response.
 */
export function forgeRoutes(s: AppServices) {
  const project = (id: string) => s.projects.get(id);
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
    .get("/azure/projects/:projectId/work-items", queryOf(AzureListQuery), async (c) => {
      const query = c.req.valid("query");
      return c.json(
        await s.azure.workItems(project(c.req.param("projectId")), { limit: query.limit }),
      );
    })
    .get("/azure/projects/:projectId/builds", async (c) =>
      c.json(await s.azure.buildsSummary(project(c.req.param("projectId")))),
    );
}
