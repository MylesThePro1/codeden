import { Hono } from "hono";
import type { AppServices } from "../services/container";

/**
 * `/api/gitlab/*`: the glab connection (read from glab's own login, never its token).
 * `/api/projects/:id/gitlab/*`: one project's detected GitLab repo and its read-only sync.
 */
export function gitlabRoutes(s: AppServices) {
  return new Hono().get("/connection", async (c) => c.json(await s.gitlab.connection()));
}

export function projectGitlabRoutes(s: AppServices) {
  return new Hono()
    .get("/:id/gitlab", async (c) => c.json(await s.gitlab.get(c.req.param("id"))))
    .post("/:id/gitlab/sync", async (c) => c.json(await s.gitlab.sync(c.req.param("id"))));
}
