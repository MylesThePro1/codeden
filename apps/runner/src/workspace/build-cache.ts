import { existsSync, mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { BuildCacheEnv } from "@codeden/contracts";

/**
 * The environment shared build caches add to a check or setup run (#100, §9 Build caches):
 * nothing at all when the project opted into none, so the run is exactly as before. The cache
 * folders are resolved under this runner's home, so a runner in a sandbox caches on its own
 * machine, not at a path from the server's.
 */
export function buildCacheProcessEnv(
  cache: BuildCacheEnv | undefined,
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  if (!cache) return {};
  const added: Record<string, string> = {};
  if (cache.cargo) {
    const target = join(home, "cache", cache.projectId, "cargo");
    mkdirSync(target, { recursive: true });
    added.CARGO_TARGET_DIR = target;
  }
  if (cache.go) {
    const projectCache = join(home, "cache", cache.projectId);
    const build = join(projectCache, "gocache");
    const modules = join(projectCache, "gomodcache");
    mkdirSync(build, { recursive: true });
    mkdirSync(modules, { recursive: true });
    added.GOCACHE = build;
    added.GOMODCACHE = modules;
  }
  if (cache.gradle) {
    // A system property Gradle reads as its `org.gradle.caching`; the user's own options stay.
    const flag = "-Dorg.gradle.caching=true";
    const own = env.GRADLE_OPTS?.trim() ?? "";
    added.GRADLE_OPTS = own && !own.split(/\s+/).includes(flag) ? `${own} ${flag}` : own || flag;
  }
  // Only when it really is installed here: the wrapper would fail every Rust build otherwise.
  if (cache.sccache && onPath("sccache", env)) added.RUSTC_WRAPPER = "sccache";
  if (cache.uv) {
    const target = join(home, "cache", cache.projectId, "uv");
    mkdirSync(target, { recursive: true });
    added.UV_CACHE_DIR = target;
  }
  if (cache.turbo) {
    // One Turbo cache directory for the project's worktrees, under the runner's home;
    // Turborepo reads it as TURBO_CACHE_DIR.
    const target = join(home, "cache", cache.projectId, "turbo");
    mkdirSync(target, { recursive: true });
    added.TURBO_CACHE_DIR = target;
  }
  return added;
}

/** Whether `name` is an executable on PATH (Windows runs its `PATHEXT` extensions). */
function onPath(name: string, env: NodeJS.ProcessEnv): boolean {
  const path = env.PATH ?? env.Path ?? "";
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  return path
    .split(delimiter)
    .some((dir) => dir && exts.some((ext) => existsSync(join(dir, `${name}${ext}`))));
}
