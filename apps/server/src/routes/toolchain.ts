import type { MinecraftToolchainResponse, WebToolchainResponse } from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { queryOf } from "./validate";

const toolchainQuery = z.object({
  projectId: z.string().optional(),
  refresh: z.enum(["1", "true"]).optional(),
});

/**
 * `/api/toolchain`: what CodeDen detects of a project's toolchain. Minecraft: JDK, Gradle
 * wrapper, plugin descriptor, server dir, Docker. Web: framework, package manager, pipeline
 * stages, deploy markers. Bounded probes, cached per project folder; `refresh=1` re-probes,
 * `projectId` narrows to one project.
 */
export function toolchainRoutes(s: AppServices) {
  return new Hono()
    .get("/minecraft", queryOf(toolchainQuery), async (c) => {
      const q = c.req.valid("query");
      const projects = q.projectId ? [s.projects.get(q.projectId)] : s.projects.list();
      const reports = await Promise.all(
        projects.map((project) =>
          s.minecraftToolchain.detect(project, { refresh: q.refresh !== undefined }),
        ),
      );
      const body: MinecraftToolchainResponse = { reports };
      return c.json(body);
    })
    .get("/web", queryOf(toolchainQuery), async (c) => {
      const q = c.req.valid("query");
      const projects = q.projectId ? [s.projects.get(q.projectId)] : s.projects.list();
      const reports = await Promise.all(
        projects.map((project) =>
          s.webToolchain.detect(project, { refresh: q.refresh !== undefined }),
        ),
      );
      const body: WebToolchainResponse = { reports };
      return c.json(body);
    });
}
