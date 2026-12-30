import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BuildCacheEnv, Project } from "@codeden/contracts";
import { readProjectConfig } from "../projects/project-config";

/**
 * Shared build caches across a project's worktrees (#100, §9 Build caches). Every worktree
 * compiles cold otherwise: the same dependency graph is rebuilt dozens of times a day. A
 * project opts in with keys in its own `.codeden/project.json`, and only the checks and setup
 * runs CodeDen launches get the environment; nothing changes when it opts into none. The
 * runner resolves the cache folders, under its own home.
 */

/** A project's cache folder under the runner's home, so the storage meter counts it. */
export function buildCacheDir(home: string, projectId: string): string {
  return join(home, "cache", projectId);
}

/**
 * The shared build caches a project opted into, from its own folder (never a worktree's, as
 * with its checks): undefined when none, so the environment of a run is exactly as before.
 */
export function buildCacheEnv(
  project: Pick<Project, "id" | "path"> | null,
): BuildCacheEnv | undefined {
  if (!project) return undefined;
  const config = readProjectConfig(project.path);
  if (!config) return undefined;
  const cache: BuildCacheEnv = {
    projectId: project.id,
    ...(config.sharedCargoTarget ? { cargo: true } : {}),
    ...(config.sharedGoCache ? { go: true } : {}),
    ...(config.gradleBuildCache && !gradleCacheDisabled(project.path) ? { gradle: true } : {}),
    ...(config.sccache ? { sccache: true } : {}),
    ...(config.sharedUvCache ? { uv: true } : {}),
    ...(config.sharedTurbo ? { turbo: true } : {}),
  };
  return Object.keys(cache).length > 1 ? cache : undefined;
}

/** Whether the project turns Gradle's build cache off itself: then CodeDen leaves it be. */
function gradleCacheDisabled(projectPath: string): boolean {
  try {
    return readFileSync(join(projectPath, "gradle.properties"), "utf8")
      .split(/\r?\n/)
      .map((line) => line.replace(/\s/g, ""))
      .some((line) => line === "org.gradle.caching=false");
  } catch {
    return false;
  }
}
