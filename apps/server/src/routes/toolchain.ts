import type { MinecraftToolchainResponse } from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { queryOf } from "./validate";

/**
 * `/api/toolchain`: what CodeDen detects of a project's Minecraft toolchain (JDK, Gradle
 * wrapper, plugin descriptor, server dir, Docker). Bounded probes, cached per project folder;
 * `refresh=1` re-probes, `projectId` narrows to one project.
 */
export function toolchainRoutes(s: AppServices) {
  return new Hono().get(
    "/minecraft",
    queryOf(
      z.object({
        projectId: z.string().optional(),
        refresh: z.enum(["1", "true"]).optional(),
      }),
    ),
    async (c) => {
      const q = c.req.valid("query");
      const projects = q.projectId ? [s.projects.get(q.projectId)] : s.projects.list();
      const reports = await Promise.all(
        projects.map((project) =>
          s.minecraftToolchain.detect(project, { refresh: q.refresh !== undefined }),
        ),
      );
      const body: MinecraftToolchainResponse = { reports };
      return c.json(body);
    },
  );
}
