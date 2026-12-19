import type { IosToolchainResponse, MinecraftToolchainResponse } from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { queryOf } from "./validate";

/**
 * `/api/toolchain`: what CodeDen detects of a project's Minecraft toolchain (JDK, Gradle
 * wrapper, plugin descriptor, server dir, Docker) and of this host's iOS/macOS toolchain
 * (Xcode, Swift, xtool, WSL). Bounded probes, cached; `refresh=1` re-probes,
 * `projectId` narrows the Minecraft reports to one project.
 */
export function toolchainRoutes(s: AppServices) {
  return new Hono()
    .get(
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
    )
    .get("/ios", queryOf(z.object({ refresh: z.enum(["1", "true"]).optional() })), async (c) => {
      const q = c.req.valid("query");
      const report = await s.iosToolchain.detect(s.projects.list(), {
        refresh: q.refresh !== undefined,
      });
      const body: IosToolchainResponse = { report };
      return c.json(body);
    });
}
