import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { copyFile, link, readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import type { InstallCacheConfig, RunnerEvent } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import {
  cachedInstall,
  evictInstallCaches,
  installCacheDirFor,
  installKey,
  isCacheableInstall,
} from "../src/workspace/install-cache";
import { type CopyOps, copyTree } from "../src/workspace/install-copy";
import { runSetup } from "../src/workspace/setup";
import { removeDir, tempDir, write } from "./helpers";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0).reverse()) removeDir(dir);
});

const config = (over: Partial<InstallCacheConfig> = {}): InstallCacheConfig => ({
  enabled: true,
  maxEntries: 8,
  maxGiB: 20,
  ...over,
});

/** A session worktree (a full checkout) under a workspaces root. */
function project(name = "one") {
  const root = tempDir("coden-install-");
  dirs.push(root);
  const cwd = join(root, "wt", "demo", name);
  mkdirSync(cwd, { recursive: true });
  write(cwd, "package.json", '{"name":"demo","packageManager":"pnpm@10.12.1"}');
  write(cwd, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
  return { root, cwd, cache: join(root, ".install-cache") };
}

/** Real files, with the primitives the copy uses replaceable by a test. */
function ops(over: Partial<CopyOps> = {}): CopyOps {
  return {
    cloneFile: async (from, to) => {
      await copyFile(from, to);
      return true;
    },
    linkFile: (from, to) => link(from, to),
    copyFile: (from, to) => copyFile(from, to),
    ...over,
  };
}

function seed(modules: string) {
  write(modules, "one/index.js", "one");
  write(modules, ".pnpm/two@1/node_modules/two/index.js", "two");
  write(modules, ".modules.yaml", `layoutVersion: 5\nvirtualStoreDir: ${join(modules, ".pnpm")}\n`);
  // pnpm's top-level links are junctions on Windows: an absolute target inside the tree.
  symlinkSync(
    join(modules, ".pnpm", "two@1", "node_modules", "two"),
    join(modules, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type Save = { hit: false; save: (installMs: number) => Promise<void> };
const saveOf = (result: unknown) => (result as Save).save;

const install = (cwd: string, dir: string, extra: Record<string, unknown> = {}) =>
  cachedInstall({
    command: "pnpm install",
    cwd,
    dir,
    config: config(),
    supervisor: new ProcessSupervisor(),
    emit: () => undefined,
    pnpmVersion: async () => "10.12.1",
    validate: async () => ({ ok: true, output: "" }),
    ...extra,
  });

describe("install cache", () => {
  it("recognizes only plain pnpm installs", () => {
    expect(isCacheableInstall("pnpm install")).toBe(true);
    expect(isCacheableInstall("pnpm i --frozen-lockfile")).toBe(true);
    expect(isCacheableInstall("pnpm install --offline --reporter=append-only")).toBe(true);
    expect(isCacheableInstall("pnpm add left-pad")).toBe(false);
    expect(isCacheableInstall("pnpm install --prod")).toBe(false);
    expect(isCacheableInstall("pnpm install --ignore-scripts")).toBe(false);
    expect(isCacheableInstall("cd sub && pnpm install")).toBe(false);
    expect(isCacheableInstall("npm install")).toBe(false);
  });

  it("keeps entries under the workspaces root, or the home cache for a clone", () => {
    const home = tempDir("coden-home-");
    const root = tempDir("coden-root-");
    dirs.push(home, root);
    expect(installCacheDirFor(join(root, "demo", "sess"), home, [root])).toBe(
      join(root, ".install-cache"),
    );
    expect(installCacheDirFor(join(home, "ws", "sess"), home)).toBe(
      join(home, "cache", "install-cache"),
    );
  });

  it("keys on lockfile, manifests, pnpm version and platform", async () => {
    const { root } = project();
    const a = await installKey(root, { pnpmVersion: "10.12.1", platform: "win32", arch: "x64" });
    const b = await installKey(root, { pnpmVersion: "10.12.1", platform: "win32", arch: "x64" });
    expect(a).toBe(b);
    expect(
      await installKey(root, { pnpmVersion: "10.13.0", platform: "win32", arch: "x64" }),
    ).not.toBe(a);
    expect(
      await installKey(root, { pnpmVersion: "10.12.1", platform: "linux", arch: "x64" }),
    ).not.toBe(a);
    write(root, "pnpm-lock.yaml", "lockfileVersion: '9.0'\nimporters: {}\n");
    expect(
      await installKey(root, { pnpmVersion: "10.12.1", platform: "win32", arch: "x64" }),
    ).not.toBe(a);
  });

  it("materializes a matching entry with a block clone and validates it", async () => {
    const first = project("first");
    const miss = await install(first.cwd, first.cache, { copyOps: ops() });
    expect(miss).toMatchObject({ hit: false });
    seed(join(first.cwd, "node_modules"));
    await saveOf(miss)(60_000);

    const second = project("second");
    const lines: string[] = [];
    let clones = 0;
    const hit = await install(second.cwd, first.cache, {
      emit: (line: string) => lines.push(line),
      copyOps: ops({
        cloneFile: async (from, to) => {
          clones++;
          await copyFile(from, to);
          return true;
        },
      }),
    });
    expect(hit).toMatchObject({ hit: true, step: { command: "pnpm install", ok: true } });
    expect(clones).toBeGreaterThan(0);
    expect(lines.join("\n")).toContain("hit");
    expect(lines.join("\n")).toContain("block-clone");
    expect(await readFile(join(second.cwd, "node_modules", "one", "index.js"), "utf8")).toBe("one");
    // The link points into this worktree's tree, not the cache's or the first worktree's.
    expect(await readlink(join(second.cwd, "node_modules", "linked"))).toBe(
      join(second.cwd, "node_modules", ".pnpm", "two@1", "node_modules", "two"),
    );
    // pnpm's metadata follows the worktree; the cached copy is left as it was.
    expect(await readFile(join(second.cwd, "node_modules", ".modules.yaml"), "utf8")).toContain(
      JSON.stringify(join(second.cwd, "node_modules", ".pnpm")),
    );
    const key = await installKey(first.cwd, { pnpmVersion: "10.12.1" });
    expect(
      await readFile(join(first.cache, key, "node_modules", ".modules.yaml"), "utf8"),
    ).toContain(join(first.cwd, "node_modules", ".pnpm"));
  });

  it("falls back to hardlinks, then a plain copy", async () => {
    const first = project("first");
    const miss = await install(first.cwd, first.cache);
    seed(join(first.cwd, "node_modules"));
    await saveOf(miss)(1000);

    const second = project("second");
    const lines: string[] = [];
    const noClone = ops({
      cloneFile: async () => false,
      linkFile: async () => {
        throw Object.assign(new Error("no links here"), { code: "EXDEV" });
      },
    });
    const hit = await install(second.cwd, first.cache, {
      emit: (line: string) => lines.push(line),
      copyOps: noClone,
    });
    expect(hit).toMatchObject({ hit: true });
    expect(lines.join("\n")).toContain("copy");

    const third = project("third");
    const links: string[] = [];
    const hardlinks = ops({
      cloneFile: async () => false,
      linkFile: (from, to) => {
        links.push(to);
        return link(from, to);
      },
    });
    const linked = await install(third.cwd, first.cache, { copyOps: hardlinks });
    expect(linked).toMatchObject({ hit: true });
    expect(links.length).toBeGreaterThan(0);
  });

  it("misses on a changed lockfile and leaves the worktree alone", async () => {
    const first = project("first");
    const miss = await install(first.cwd, first.cache);
    seed(join(first.cwd, "node_modules"));
    await saveOf(miss)(1000);

    const second = project("second");
    write(second.cwd, "pnpm-lock.yaml", "lockfileVersion: '9.0'\nimporters:\n  .: {}\n");
    const changed = await install(second.cwd, first.cache);
    expect(changed).toMatchObject({ hit: false });
    expect(existsSync(join(second.cwd, "node_modules"))).toBe(false);
  });

  it("discards an entry that no longer validates and installs normally", async () => {
    const first = project("first");
    const miss = await install(first.cwd, first.cache);
    seed(join(first.cwd, "node_modules"));
    await saveOf(miss)(1000);
    const key = await installKey(first.cwd, { pnpmVersion: "10.12.1" });

    const second = project("second");
    const lines: string[] = [];
    const failed = await install(second.cwd, first.cache, {
      emit: (line: string) => lines.push(line),
      validate: async () => ({ ok: false, output: "ERR_PNPM_OUTDATED_LOCKFILE" }),
    });
    expect(failed).toMatchObject({ hit: false });
    expect(lines.join("\n")).toContain("did not validate");
    expect(existsSync(join(second.cwd, "node_modules"))).toBe(false);
    expect(existsSync(join(first.cache, key))).toBe(false);
  });

  it("evicts least-recently-used entries past the count bound", async () => {
    const root = tempDir("coden-lru-");
    dirs.push(root);
    const cache = join(root, "cache");
    let clock = 1_000;
    const now = () => (clock += 1_000);
    const keys: string[] = [];
    for (let i = 0; i < 3; i++) {
      const p = project(`p${i}`);
      // A different lockfile per project, so each is its own entry.
      write(p.cwd, "pnpm-lock.yaml", `lockfileVersion: '9.0'\n# ${i}\n`);
      const miss = await install(p.cwd, cache, { config: config({ maxEntries: 2 }), now });
      seed(join(p.cwd, "node_modules"));
      await saveOf(miss)(1000);
      keys.push(await installKey(p.cwd, { pnpmVersion: "10.12.1" }));
    }
    const left = readdirSync(cache).filter((name) => !name.startsWith("."));
    expect(left.sort()).toEqual(keys.slice(1).sort());
  });

  it("evicts by the total size bound as well as the count", async () => {
    const root = tempDir("coden-size-");
    dirs.push(root);
    const cache = join(root, "cache");
    const keys: string[] = [];
    for (let i = 0; i < 2; i++) {
      const p = project(`s${i}`);
      write(p.cwd, "pnpm-lock.yaml", `lockfileVersion: '9.0'\n# ${i}\n`);
      const miss = await install(p.cwd, cache);
      seed(join(p.cwd, "node_modules"));
      await saveOf(miss)(1000);
      keys.push(await installKey(p.cwd, { pnpmVersion: "10.12.1" }));
    }
    // Far below one byte of budget: the sum is over the bound whatever the files weigh.
    await evictInstallCaches(cache, { maxEntries: 10, maxGiB: 1e-12 }, keys[1]);
    const left = readdirSync(cache).filter((name) => !name.startsWith("."));
    expect(left).toEqual([keys[1]]);
  });

  it("never evicts an entry a session is using", async () => {
    const first = project("first");
    const miss = await install(first.cwd, first.cache);
    seed(join(first.cwd, "node_modules"));
    await saveOf(miss)(1000);
    const key = await installKey(first.cwd, { pnpmVersion: "10.12.1" });

    const second = project("second");
    const reached = deferred<void>();
    const gate = deferred<void>();
    const running = install(second.cwd, first.cache, {
      validate: async () => {
        reached.resolve();
        await gate.promise;
        return { ok: true, output: "" };
      },
    });
    // The restore holds the entry's lock from here until validation finishes.
    await reached.promise;
    await evictInstallCaches(first.cache, config({ maxEntries: 1 }));
    expect(existsSync(join(first.cache, key))).toBe(true);
    gate.resolve();
    expect(await running).toMatchObject({ hit: true });
  });

  it("serializes concurrent restores of one entry without corrupting it", async () => {
    const first = project("first");
    const miss = await install(first.cwd, first.cache);
    seed(join(first.cwd, "node_modules"));
    await saveOf(miss)(1000);

    const a = project("a");
    const b = project("b");
    const slow = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, output: "" };
    };
    const results = await Promise.all([
      install(a.cwd, first.cache, { validate: slow }),
      install(b.cwd, first.cache, { validate: slow }),
    ]);
    expect(results.map((r) => r?.hit)).toEqual([true, true]);
    for (const p of [a, b]) {
      expect(await readFile(join(p.cwd, "node_modules", "one", "index.js"), "utf8")).toBe("one");
    }
    const left = (await readdir(first.cache)).filter((name) => !name.startsWith("."));
    expect(left).toHaveLength(1);
  });

  it("reuses an entry from runSetup and reports it in the session log", async () => {
    const first = project("first");
    const miss = await install(first.cwd, first.cache);
    seed(join(first.cwd, "node_modules"));
    await saveOf(miss)(30_000);

    const second = project("second");
    const events: RunnerEvent[] = [];
    const steps = await runSetup({
      sessionId: "s1",
      cwd: second.cwd,
      commands: ["pnpm install"],
      supervisor: new ProcessSupervisor(),
      emit: (event) => events.push(event),
      installCache: {
        dir: first.cache,
        config: config(),
        pnpmVersion: async () => "10.12.1",
        copyOps: ops(),
        validate: async () => ({ ok: true, output: "" }),
      },
    });
    expect(steps).toEqual([{ command: "pnpm install", exitCode: 0, ok: true }]);
    const output = events
      .map((e) => (e.kind === "workspace.setup" ? (e.output ?? "") : ""))
      .join("");
    expect(output).toContain("install cache");
    expect(output).toContain("hit");
    expect(output).toContain("saved");
  });

  it("does nothing when turned off", async () => {
    const p = project();
    expect(await install(p.cwd, p.cache, { config: config({ enabled: false }) })).toBeNull();
  });

  it("leaves a folder with an existing node_modules to the real install", async () => {
    const p = project();
    seed(join(p.cwd, "node_modules"));
    expect(await install(p.cwd, p.cache)).toBeNull();
  });

  it("leaves a pnpm install below the workspace root alone", async () => {
    const p = project();
    const sub = join(p.cwd, "apps", "web");
    mkdirSync(sub, { recursive: true });
    expect(await install(sub, p.cache)).toBeNull();
  });

  it("copies trees with empty folders and recreates links", async () => {
    const from = tempDir("coden-copy-from-");
    const to = tempDir("coden-copy-to-");
    dirs.push(from, to);
    write(from, "empty/.keep", "");
    write(from, "dir/file.txt", "x");
    symlinkSync(
      join(from, "dir"),
      join(from, "link"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const target = join(to, "out");
    const method = await copyTree(from, target, ops());
    expect(method).toBe("block-clone");
    expect(await readFile(join(target, "dir", "file.txt"), "utf8")).toBe("x");
    expect((await readdir(join(target, "empty"))).length).toBe(1);
    expect(await readlink(join(target, "link"))).toBe(join(target, "dir"));
  });
});
