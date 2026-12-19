import type {
  AndroidToolchainResponse,
  GameToolchainResponse,
  LinuxToolchainResponse,
  MinecraftToolchainResponse,
} from "@codeden/contracts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppServices } from "../services/container";
import { queryOf } from "./validate";

const listQuery = z.object({
  projectId: z.string().optional(),
  refresh: z.enum(["1", "true"]).optional(),
});

/**
 * `/api/toolchain`: what CodeDen detects of a project's toolchain. Bounded probes, cached
 * per project folder; `refresh=1` re-probes, `projectId` narrows to one project.
 * - `minecraft`: JDK, Gradle wrapper, plugin descriptor, server dir, Docker.
 * - `linux`: host distro and package manager, build/test/packaging/container/cross-compile,
 *   GUI, observability, runtime, session, TUI, system, i18n, accessibility, release and
 *   virtualization tools, and the project's packaging markers and toolkit signals.
 * - `android`: JDK, Android CLI/sdkmanager/avdmanager, SDK tree, adb + devices, emulator
 *   acceleration, Gradle wrapper, Android project markers.
 * - `game`: engine project markers, Godot/Unity/Unreal tools, Blender/REAPER, git-lfs,
 *   middleware config presence and shader/profiler tools, probed on the runner's machine.
 */
export function toolchainRoutes(s: AppServices) {
  return new Hono()
    .get("/minecraft", queryOf(listQuery), async (c) => {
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
    .get("/linux", queryOf(listQuery), async (c) => {
      const q = c.req.valid("query");
      const projects = q.projectId ? [s.projects.get(q.projectId)] : s.projects.list();
      const reports = await Promise.all(
        projects.map((project) =>
          s.linuxToolchain.detect(project, { refresh: q.refresh !== undefined }),
        ),
      );
      const body: LinuxToolchainResponse = { reports };
      return c.json(body);
    })
    .get("/android", queryOf(listQuery), async (c) => {
      const q = c.req.valid("query");
      const projects = q.projectId ? [s.projects.get(q.projectId)] : s.projects.list();
      const reports = await Promise.all(
        projects.map((project) =>
          s.androidToolchain.detect(project, { refresh: q.refresh !== undefined }),
        ),
      );
      const body: AndroidToolchainResponse = { reports };
      return c.json(body);
    })
    .get("/game", queryOf(listQuery), async (c) => {
      const q = c.req.valid("query");
      const projects = q.projectId ? [s.projects.get(q.projectId)] : s.projects.list();
      const reports = await Promise.all(
        projects.map((project) =>
          s.gameToolchain.detect(project, { refresh: q.refresh !== undefined }),
        ),
      );
      const body: GameToolchainResponse = { reports };
      return c.json(body);
    });
}
