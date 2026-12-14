import { readdirSync } from "node:fs";
import { lstat, opendir, readFile, rename, stat, statfs, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Settings } from "@codeden/contracts";

export const GiB = 1024 ** 3;
const REFRESH_MS = 300_000;
/** Rest at least this many times as long as the last scan took, so a slow disk isn't always scanning. */
const REST_FACTOR = 10;
/**
 * A saved measurement older than this is walked again even when the folder's mtime and size
 * look unchanged: a directory's mtime doesn't change when a file inside a subdirectory changes.
 */
const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SNAPSHOT_VERSION = 1;
/** Small PCs still overlap some I/O; big ones don't flood the disk with hundreds of requests. */
const WALK_CONCURRENCY = Math.min(8, Math.max(4, availableParallelism() - 1));
type Size = { bytes: number; singleLinkBytes: number };
interface Saved extends Size {
  path: string;
  scannedAt: number;
  mtimeMs: number;
  dirSize: number;
}
interface Snapshot {
  version: number;
  total: number;
  dirs: Record<string, Saved>;
}
/** Windows paths compare case-insensitively: one workspace must never be measured twice. */
const key = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

export async function free(home: string) {
  const fs = await statfs(home);
  return fs.bavail * fs.bsize;
}

/**
 * The size of a directory tree, walked asynchronously with bounded concurrency. Never follows
 * links, including pnpm junctions. Dirent types decide what to stat, so a file costs one
 * `lstat` and a directory one `opendir`.
 */
export async function measure(root: string): Promise<Size> {
  let bytes = 0,
    singleLinkBytes = 0;
  const queue: { path: string; dir: boolean }[] = [{ path: root, dir: true }];
  let pending = 1;
  const worker = async () => {
    while (pending > 0) {
      const task = queue.pop();
      if (!task) {
        await setImmediate();
        continue;
      }
      try {
        if (task.dir) {
          const dir = await opendir(task.path);
          for await (const entry of dir) {
            if (entry.isSymbolicLink()) continue;
            const path = join(task.path, entry.name);
            if (entry.isDirectory()) {
              queue.push({ path, dir: true });
              pending += 1;
            } else if (entry.isFile()) {
              queue.push({ path, dir: false });
              pending += 1;
            }
          }
        } else {
          const s = await lstat(task.path, { throwIfNoEntry: false });
          if (!s?.isFile()) continue;
          bytes += s.size;
          if (s.nlink === 1) singleLinkBytes += s.size;
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      } finally {
        pending -= 1;
      }
    }
  };
  await Promise.all(Array.from({ length: WALK_CONCURRENCY }, worker));
  return { bytes, singleLinkBytes };
}

export function children(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink())
      .map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}

export function inventory(home: string) {
  const base = join(home, "wt");
  return children(base)
    .filter((dir) => dir !== join(base, ".trash"))
    .flatMap(children);
}

/**
 * Per-workspace sizes with a persisted snapshot (#8): a restart starts warm, a folder whose
 * root mtime and size match its saved scan is not walked again, allocations only invalidate
 * their own path, and the walk is asynchronous and bounded so the server's event loop and a
 * session start never wait behind it.
 */
export class StorageMeter {
  private cache = new Map<string, { size: Promise<Size>; at: number }>();
  private total = 0;
  private nextRefresh = 0;
  private refreshing?: Promise<number>;
  private snapshot: Snapshot = { version: SNAPSHOT_VERSION, total: 0, dirs: {} };
  private readonly loaded: Promise<void>;
  private saving?: Promise<void>;
  constructor(
    readonly home: string,
    private readonly sizeOf: (path: string) => Promise<Size> = measure,
  ) {
    this.loaded = this.load();
  }
  private get snapshotFile() {
    return join(this.home, "storage-meter.json");
  }
  private async load() {
    try {
      const saved = JSON.parse(await readFile(this.snapshotFile, "utf8")) as Snapshot;
      if (saved?.version !== SNAPSHOT_VERSION || !saved.dirs) return;
      this.snapshot = saved;
      this.total = saved.total ?? 0;
    } catch {
      /* No snapshot yet, or it is unreadable: start from zero. */
    }
  }
  private save() {
    this.saving ??= (async () => {
      const file = this.snapshotFile;
      const tmp = `${file}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(this.snapshot));
        await rename(tmp, file);
      } catch {
        /* A read-only home only loses the warm start. */
      }
    })().finally(() => {
      this.saving = undefined;
    });
    return this.saving;
  }
  /** Measure `path` again on the next refresh. It doesn't bring that refresh forward (see `blocked`). */
  invalidate(path: string) {
    this.cache.delete(key(path));
  }
  size(path: string) {
    const id = key(path);
    const cached = this.cache.get(id);
    // `at` stays 0 while the walk runs, so concurrent callers share it instead of starting another.
    if (cached && (cached.at === 0 || Date.now() - cached.at < REFRESH_MS)) return cached.size;
    const entry = { size: this.loaded.then(() => this.measure(path)), at: 0 };
    this.cache.set(id, entry);
    entry.size.then(
      () => {
        entry.at = Date.now();
      },
      () => this.cache.delete(id),
    );
    return entry.size;
  }
  private async measure(path: string): Promise<Size> {
    const id = key(path);
    const saved = this.snapshot.dirs[id];
    if (saved && Date.now() - saved.scannedAt < SNAPSHOT_MAX_AGE_MS) {
      const now = await stat(path).catch(() => null);
      if (now && now.mtimeMs === saved.mtimeMs && now.size === saved.dirSize)
        return { bytes: saved.bytes, singleLinkBytes: saved.singleLinkBytes };
    }
    const size = await this.sizeOf(path);
    const now = await stat(path).catch(() => null);
    this.snapshot.dirs[id] = {
      path,
      ...size,
      scannedAt: Date.now(),
      mtimeMs: now?.mtimeMs ?? 0,
      dirSize: now?.size ?? 0,
    };
    return size;
  }
  refresh(): Promise<number> {
    if (!this.refreshing) {
      const started = Date.now();
      this.refreshing = this.scan().finally(() => {
        const took = Date.now() - started;
        this.nextRefresh = Date.now() + Math.max(REFRESH_MS, took * REST_FACTOR);
        this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }
  private async scan() {
    await this.loaded;
    const dirs = [...inventory(this.home), join(this.home, "box-backups")];
    const ids = new Set(dirs.map(key));
    // One at a time: each walk already uses WALK_CONCURRENCY workers, and a refresh must not
    // multiply that by every workspace in the home.
    let total = 0;
    for (const dir of dirs) total += (await this.size(dir)).bytes;
    this.total = total;
    for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id);
    for (const id of Object.keys(this.snapshot.dirs))
      if (!ids.has(id)) delete this.snapshot.dirs[id];
    this.snapshot.total = total;
    await this.save();
    return total;
  }
  /**
   * Why no new workspace may be made, or null. Every session start asks, so it answers from the
   * last measured total and refreshes a stale one in the background: scanning every workspace
   * first held all starts back for as long as the scan took. Free disk space is always read now.
   */
  async blocked(policy: Settings["worktrees"], extraBytes = 0) {
    if ((await free(this.home)) < policy.reserveGiB * GiB + extraBytes)
      return "Free disk space is below the workspace reserve";
    if (Date.now() >= this.nextRefresh) void this.refresh().catch(() => undefined);
    if (this.total + extraBytes >= policy.budgetGiB * GiB)
      return "Workspace storage budget reached";
    return null;
  }
}
