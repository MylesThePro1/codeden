import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuildCacheEnv } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { buildCacheProcessEnv } from "../src/workspace/build-cache";

const hasCargo = spawnSync("cargo", ["--version"], { stdio: "ignore" }).status === 0;

const cache = (patch: Partial<BuildCacheEnv>): BuildCacheEnv => ({ projectId: "p1", ...patch });

describe("shared build cache environment (#100)", () => {
  it("adds nothing when the project opted into none", () => {
    expect(buildCacheProcessEnv(undefined, "C:/home", { GRADLE_OPTS: "-Xmx2g" })).toEqual({});
  });

  it("points Cargo at the project's shared target under the runner's home, and makes it", () => {
    const home = mkdtempSync(join(tmpdir(), "codeden-cargo-"));
    const target = join(home, "cache", "p1", "cargo");
    expect(buildCacheProcessEnv(cache({ cargo: true }), home, {})).toEqual({
      CARGO_TARGET_DIR: target,
    });
    expect(existsSync(target)).toBe(true);
    // Never another project's folder: each project has its own.
    expect(buildCacheProcessEnv(cache({ cargo: true, projectId: "p2" }), home, {})).toEqual({
      CARGO_TARGET_DIR: join(home, "cache", "p2", "cargo"),
    });
  });

  it("enables Gradle caching without dropping the user's own options", () => {
    const flag = "-Dorg.gradle.caching=true";
    expect(
      buildCacheProcessEnv(cache({ gradle: true }), "C:/home", { GRADLE_OPTS: "-Xmx2g" }),
    ).toEqual({ GRADLE_OPTS: `-Xmx2g ${flag}` });
    expect(buildCacheProcessEnv(cache({ gradle: true }), "C:/home", { GRADLE_OPTS: flag })).toEqual(
      { GRADLE_OPTS: flag },
    );
    expect(buildCacheProcessEnv(cache({ gradle: true }), "C:/home", {})).toEqual({
      GRADLE_OPTS: flag,
    });
  });

  it("uses sccache only when it is installed", () => {
    expect(buildCacheProcessEnv(cache({ sccache: true }), "C:/home", { PATH: "" })).toEqual({});

    it("sets GOCACHE and GOMODCACHE when sharedGoCache is true", () => {
      const home = mkdtempSync(join(tmpdir(), "codeden-go-"));
      const env = buildCacheProcessEnv(cache({ goCache: true, goModCache: true, projectId: "p1" }), home, {});
      expect(env).toEqual({
        GOCACHE: home + "/cache/p1/go",
        GOMODCACHE: home + "/cache/p1/modcache",
      });
      expect(existsSync(env.GOCACHE)).toBe(true);
      expect(existsSync(env.GOMODCACHE)).toBe(true);
    });

    it("sets no Go cache env when sharedGoCache is false", () => {
      const home = mkdtempSync(join(tmpdir(), "codeden-go-"));
      const env = buildCacheProcessEnv(cache({ projectId: "p1" }), home, {});
      expect(env).toEqual({});
    });

    it("two sessions for the same project hit the same cache directories", () => {
      const home = mkdtempSync(join(tmpdir(), "codeden-go-"));
      const cache1 = buildCacheProcessEnv(cache({ goCache: true, goModCache: true, projectId: "p1" }), home, {});
      const cache2 = buildCacheProcessEnv(cache({ goCache: true, goModCache: true, projectId: "p1" }), home, {});
      expect(cache1.GOCACHE).toEqual(cache2.GOCACHE);
      expect(cache1.GOMODCACHE).toEqual(cache2.GOMODCACHE);
    });

    it("cache paths are not shared between two projects", () => {
      const home = mkdtempSync(join(tmpdir(), "codeden-go-"));
      const p1Env = buildCacheProcessEnv(cache({ goCache: true, goModCache: true, projectId: "p1" }), home, {});
      const p2Env = buildCacheProcessEnv(cache({ goCache: true, goModCache: true, projectId: "p2" }), home, {});
      expect(p1Env.GOCACHE).not.toEqual(p2Env.GOCACHE);
      expect(p1Env.GOMODCACHE).not.toEqual(p2Env.GOMODCACHE);
    });
});
    expect(buildCacheProcessEnv(cache({ sccache: true }), "C:/home", { PATH: "" })).toEqual({});
  });

  it.skipIf(!hasCargo)("a second worktree reuses the dependency built in the shared target", () => {
    const home = mkdtempSync(join(tmpdir(), "codeden-cargo-build-"));
    // One dependency, outside the worktrees, so both build the exact same package.
    const dep = join(home, "dep");
    mkdirSync(join(dep, "src"), { recursive: true });
    writeFileSync(
      join(dep, "Cargo.toml"),
      '[package]\nname = "shared_dep"\nversion = "0.1.0"\nedition = "2021"\n',
    );
    writeFileSync(join(dep, "src", "lib.rs"), "pub fn answer() -> u32 { 42 }\n");
    const worktree = (name: string) => {
      const dir = join(home, name);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "Cargo.toml"),
        '[package]\nname = "hello"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nshared_dep = { path = "../dep" }\n',
      );
      writeFileSync(
        join(dir, "src", "main.rs"),
        'fn main() { println!("{}", shared_dep::answer()); }\n',
      );
      return dir;
    };
    const env = {
      ...process.env,
      ...buildCacheProcessEnv(cache({ cargo: true }), home, process.env),
    };
    const build = (cwd: string) => {
      const r = spawnSync("cargo", ["build"], { cwd, env, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return `${r.stdout}${r.stderr}`;
    };
    expect(build(worktree("one"))).toMatch(/Compiling shared_dep/);
    // The second worktree finds the dependency's fingerprint in the shared target.
    expect(build(worktree("two"))).not.toMatch(/Compiling shared_dep/);
  });
});
