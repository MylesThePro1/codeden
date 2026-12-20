import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { INSTALL_CACHE_DIR_NAME, InstallCacheConfig } from "@codeden/contracts";
import type { ProcessSupervisor } from "../process/supervisor";
import {
  type CopyMethod,
  type CopyOps,
  copyTree,
  defaultCopyOps,
  measureTree,
  removeTree,
} from "./install-copy";
import { LOCK_DIR, type LockOptions, lockDirFor, tryLock, withLock } from "./install-lock";
import { managedRootOf, worktreeRootsOf } from "./trash";

/** What a fresh install cache uses when the server pushed no settings. */
export const DEFAULT_INSTALL_CACHE: InstallCacheConfig = InstallCacheConfig.parse({});

/**
 * Where this workspace's install cache lives: under the workspaces root it belongs to (same
 * volume as its worktrees, so block clones and hardlinks work), or the runner home's cache for
 * a clone outside a managed root.
 */
export function installCacheDirFor(cwd: string, home: string, roots?: readonly string[]): string {
  const root = managedRootOf(cwd, worktreeRootsOf(home, roots));
  return root ? join(root, INSTALL_CACHE_DIR_NAME) : join(resolve(home), "cache", "install-cache");
}

/** Manifests, lockfiles and config that change what an install produces. */
const KEY_FILES = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  ".npmrc",
  "pnpmfile.cjs",
  ".pnpmfile.cjs",
]);

/** Folders never read for the key (pnpm's own tree is the result, not an input). */
const KEY_SKIP = new Set(["node_modules", ".git", INSTALL_CACHE_DIR_NAME]);

/** Most key files one workspace may have; beyond it the cache gives up rather than hash forever. */
const KEY_FILE_LIMIT = 5000;
/** Largest key file hashed; a bigger one is unusual enough to fall back to a plain install. */
const KEY_FILE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The cache key of one workspace root: a hash over its lockfiles, every package.json (and pnpm
 * config or patch), the pnpm version and the platform. Two worktrees of the same project at the
 * same lockfile share one entry; a manifest, lockfile or pnpm change makes a new one.
 */
export async function installKey(
  root: string,
  env: { pnpmVersion: string; platform?: string; arch?: string; node?: string },
): Promise<string> {
  const hash = createHash("sha256");
  hash.update("codeden-install-cache-v1\0");
  hash.update(`pnpm:${env.pnpmVersion}\0`);
  hash.update(`platform:${env.platform ?? process.platform}-${env.arch ?? process.arch}\0`);
  hash.update(`node:${env.node ?? process.versions.modules}\0`);
  for (const rel of await keyFiles(root)) {
    const file = join(root, rel);
    const info = await lstat(file);
    if (!info.isFile() || info.size > KEY_FILE_MAX_BYTES) {
      throw new Error(`${rel} is too large to key the install cache`);
    }
    hash.update(rel.split(sep).join("/"));
    hash.update("\0");
    hash.update(String(info.size));
    hash.update("\0");
    hash.update(await readFile(file));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 32);
}

async function keyFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!KEY_SKIP.has(entry.name)) stack.push(path);
      } else if (entry.isFile()) {
        const rel = relative(root, path);
        if (KEY_FILES.has(entry.name) || rel.split(sep).includes("patches")) found.push(rel);
        if (found.length > KEY_FILE_LIMIT)
          throw new Error("too many files to key the install cache");
      }
    }
  }
  return found.sort();
}

/**
 * The nearest folder at or above `cwd` that pnpm treats as the workspace root. The walk stops
 * at the checkout's top level (a `.git`), so a lockfile in a folder above the worktree is
 * never mistaken for this project's.
 */
export async function findInstallRoot(cwd: string): Promise<string | null> {
  let dir = resolve(cwd);
  for (;;) {
    if (
      ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package-lock.json", "yarn.lock"].some((name) =>
        existsSync(join(dir, name)),
      )
    ) {
      return dir;
    }
    if (existsSync(join(dir, ".git"))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Flags that don't change which packages (or scripts) an install produces. */
const SAFE_INSTALL_FLAG =
  /^--(frozen-lockfile|offline|prefer-offline|silent|no-color|color|reporter(?:=[A-Za-z-]+)?|config\.confirmModulesPurge=false)$/;

/**
 * Whether a setup command is a plain `pnpm install` whose result the cache may stand in for.
 * Anything that could install a different set (add, update, --prod, --ignore-scripts, a filter,
 * a shell compound) is left to run as it is.
 */
export function isCacheableInstall(command: string): boolean {
  const tokens = command.trim().split(/\s+/);
  if (tokens[0] !== "pnpm") return false;
  const sub = tokens[1];
  if (sub !== "install" && sub !== "i") return false;
  return tokens.slice(2).every((token) => SAFE_INSTALL_FLAG.test(token));
}

interface EntryMeta {
  version: 1;
  key: string;
  bytes: number;
  createdAt: string;
  lastUsedAt: string;
  /** The last full install that filled this entry, to report the time a hit saved. */
  installMs: number | null;
  hits: number;
}

const META = "meta.json";
const MODULES = "node_modules";

async function readMeta(entry: string): Promise<EntryMeta | null> {
  try {
    const meta = JSON.parse(await readFile(join(entry, META), "utf8")) as EntryMeta;
    return meta.version === 1 && typeof meta.bytes === "number" ? meta : null;
  } catch {
    return null;
  }
}

function writeMeta(entry: string, meta: EntryMeta): Promise<void> {
  return writeFile(join(entry, META), JSON.stringify(meta, null, 2));
}

/** Cached entries by key, newest use first not needed: eviction sorts what it reads. */
async function cachedEntries(dir: string): Promise<{ key: string; meta: EntryMeta }[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: { key: string; meta: EntryMeta }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const meta = await readMeta(join(dir, entry.name));
    if (meta) found.push({ key: entry.name, meta });
  }
  return found;
}

/**
 * Remove what an interrupted save left: an entry folder with no meta (a save holds its lock
 * while writing one, so a locked folder is skipped) and an old `.tmp-` folder. Never touches
 * `.locks`.
 */
async function dropIncomplete(dir: string, opts: LockOptions): Promise<void> {
  const now = opts.now ?? Date.now;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || entry.name === LOCK_DIR) continue;
    const path = join(dir, entry.name);
    if (entry.name.startsWith(".")) {
      if (!entry.name.startsWith(".tmp-")) continue;
      const age =
        now() -
        (await stat(path).then(
          (s) => s.mtimeMs,
          () => now(),
        ));
      if (age > 60 * 60_000) await removeTree(path).catch(() => undefined);
      continue;
    }
    if (await readMeta(path)) continue;
    await tryLock(lockDirFor(dir, entry.name), opts, () => removeTree(path));
  }
}

/** Drop least-recently-used entries past the count or size bound, never one in use. */
export async function evictInstallCaches(
  dir: string,
  config: Pick<InstallCacheConfig, "maxEntries" | "maxGiB">,
  keep?: string,
  opts: LockOptions = {},
): Promise<string[]> {
  await dropIncomplete(dir, opts);
  const list = (await cachedEntries(dir)).sort((a, b) =>
    a.meta.lastUsedAt.localeCompare(b.meta.lastUsedAt),
  );
  const maxBytes = config.maxGiB * 1024 ** 3;
  let count = list.length;
  let bytes = list.reduce((sum, e) => sum + e.meta.bytes, 0);
  const removed: string[] = [];
  for (const entry of list) {
    if (count <= config.maxEntries && bytes <= maxBytes) break;
    if (entry.key === keep) continue;
    const gone = await tryLock(lockDirFor(dir, entry.key), opts, async () => {
      await removeTree(join(dir, entry.key));
      return true;
    });
    if (!gone) continue; // another session is using it
    removed.push(entry.key);
    count--;
    bytes -= entry.meta.bytes;
  }
  return removed;
}

function duration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const oneLine = (text: string, limit = 300) => text.replace(/\s+/g, " ").trim().slice(-limit);

export interface CachedInstallOptions {
  command: string;
  cwd: string;
  /** The install cache folder (see `installCacheDirFor`). */
  dir: string;
  config: InstallCacheConfig;
  supervisor: ProcessSupervisor;
  env?: Record<string, string>;
  /** One line of setup output, shown in the session log. */
  emit: (line: string) => void;
  /** pnpm's version here; the key includes it. Null: the cache is skipped. */
  pnpmVersion: () => Promise<string | null>;
  /** Replaced by tests with fake file operations over real temp folders. */
  copyOps?: CopyOps;
  /** Replaced by tests: validates a materialized tree (default: an offline frozen install). */
  validate?: (cwd: string) => Promise<{ ok: boolean; output: string }>;
  now?: () => number;
  lock?: LockOptions;
}

export type CachedInstallResult =
  | { hit: true; step: { command: string; exitCode: 0; ok: true } }
  | { hit: false; save: (installMs: number) => Promise<void> };

/**
 * Try to serve one setup command from the install cache. Null when the command isn't a plain
 * pnpm install, the workspace has no lockfile, node_modules already exists, or the cache is
 * off: the command then runs as usual. A hit has already materialized and validated the tree;
 * a miss (or any cache error) leaves the worktree alone so the full install can run, and a
 * returned `save` stores its result afterwards.
 */
export async function cachedInstall(
  opts: CachedInstallOptions,
): Promise<CachedInstallResult | null> {
  if (!opts.config.enabled || !isCacheableInstall(opts.command)) return null;
  const modules = join(opts.cwd, MODULES);
  if (existsSync(modules)) return null;
  const root = await findInstallRoot(opts.cwd);
  if (!root) return null;
  // Only the workspace root's own node_modules is cached: a package folder below it has
  // its own, and the cached tree would be the wrong one.
  const same = (a: string, b: string) =>
    process.platform === "win32"
      ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
      : resolve(a) === resolve(b);
  if (!same(opts.cwd, root)) return null;
  let pnpmVersion: string | null;
  try {
    pnpmVersion = await opts.pnpmVersion();
  } catch {
    pnpmVersion = null;
  }
  if (!pnpmVersion) {
    opts.emit("[install cache] skipped: pnpm's version is unknown here");
    return null;
  }
  let key: string;
  try {
    key = await installKey(root, { pnpmVersion });
  } catch (error) {
    opts.emit(`[install cache] skipped: ${oneLine(String(error))}`);
    return null;
  }
  const now = opts.now ?? Date.now;
  const ops = opts.copyOps ?? defaultCopyOps;
  const lock = opts.lock ?? {};
  const entry = join(opts.dir, key);
  const lockDir = lockDirFor(opts.dir, key);
  await mkdir(dirname(lockDir), { recursive: true });

  const restored = await withLock(lockDir, lock, async () => {
    const meta = await readMeta(entry);
    if (!meta) return null;
    const started = now();
    try {
      // Copied to its final path: a link inside the tree is rewritten to it, so a later
      // rename would leave the link dangling.
      const method: CopyMethod = await copyTree(join(entry, MODULES), modules, ops, [
        "block-clone",
        "hardlink",
        "copy",
      ]);
      await retargetModulesYaml(modules);
      const valid = opts.validate ? await opts.validate(opts.cwd) : await validateInstall(opts);
      if (!valid.ok) {
        await removeTree(modules).catch(() => undefined);
        await removeTree(entry).catch(() => undefined);
        opts.emit(
          `[install cache] cached install ${key.slice(0, 8)} did not validate (${oneLine(valid.output) || "no output"}); installing normally`,
        );
        return null;
      }
      // Copy plus validation: what the hit really cost.
      const elapsed = now() - started;
      await writeMeta(entry, {
        ...meta,
        lastUsedAt: new Date(now()).toISOString(),
        hits: meta.hits + 1,
      }).catch(() => undefined);
      const saved = meta.installMs === null ? null : Math.max(0, meta.installMs - elapsed);
      opts.emit(
        `[install cache] hit ${key.slice(0, 8)}: ${method} in ${duration(elapsed)}${saved === null ? "" : `, saved ~${duration(saved)}`}`,
      );
      return {
        hit: true as const,
        step: { command: opts.command, exitCode: 0 as const, ok: true as const },
      };
    } catch (error) {
      // Any failure after the copy leaves no half-validated tree behind for the real install.
      await removeTree(modules).catch(() => undefined);
      throw error;
    }
  }).catch((error: unknown) => {
    opts.emit(
      `[install cache] skipped: ${oneLine(error instanceof Error ? error.message : String(error))}`,
    );
    return null;
  });
  if (restored) return restored;

  opts.emit(`[install cache] miss ${key.slice(0, 8)}: installing normally, then saving it`);
  return {
    hit: false,
    save: async (installMs: number) => {
      try {
        await withLock(lockDir, lock, async () => {
          try {
            const started = now();
            // Directly at its final path, for the same link-rewrite reason as a restore.
            await removeTree(entry).catch(() => undefined);
            const method = await copyTree(join(opts.cwd, MODULES), join(entry, MODULES), ops, [
              "block-clone",
              "copy",
            ]);
            const bytes = await measureTree(join(entry, MODULES));
            const stamp = new Date(now()).toISOString();
            await writeMeta(entry, {
              version: 1,
              key,
              bytes,
              createdAt: stamp,
              lastUsedAt: stamp,
              installMs,
              hits: 0,
            });
            await evictInstallCaches(opts.dir, opts.config, key, lock).catch(() => undefined);
            opts.emit(
              `[install cache] saved ${key.slice(0, 8)}: ${(bytes / 1024 ** 2).toFixed(0)} MiB, ${method}, ${duration(now() - started)}`,
            );
          } catch (error) {
            await removeTree(entry).catch(() => undefined);
            throw error;
          }
        });
      } catch (error) {
        opts.emit(
          `[install cache] not saved: ${oneLine(error instanceof Error ? error.message : String(error))}`,
        );
      }
    },
  };
}

/**
 * Point pnpm's modules metadata at this worktree's virtual store. It records the absolute
 * path of the install that wrote it; left stale, pnpm rebuilds the whole tree instead of
 * checking it, so validation would no longer be incremental. Written as a new file, never in
 * place: a hardlinked cache copy must not change.
 */
async function retargetModulesYaml(modules: string): Promise<void> {
  const file = join(modules, ".modules.yaml");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return;
  }
  const next = text.replace(
    /^virtualStoreDir:.*$/m,
    `virtualStoreDir: ${JSON.stringify(join(modules, ".pnpm"))}`,
  );
  if (next === text) return;
  const tmp = `${file}.codeden-${process.pid}-${randomUUID().slice(0, 8)}`;
  await writeFile(tmp, next);
  await rename(tmp, file);
}

async function validateInstall(
  opts: CachedInstallOptions,
): Promise<{ ok: boolean; output: string }> {
  let tail = "";
  const result = await opts.supervisor.runShell("pnpm install --offline --frozen-lockfile", {
    cwd: opts.cwd,
    timeoutMs: 10 * 60_000,
    ...(opts.env ? { env: opts.env } : {}),
    onOutput: (chunk) => {
      tail = (tail + chunk).slice(-4000);
    },
  });
  return { ok: result.exitCode === 0 && !result.timedOut, output: tail };
}
