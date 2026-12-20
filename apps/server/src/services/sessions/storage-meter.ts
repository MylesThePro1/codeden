import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { lstat, readdir, rename, statfs, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, gzip } from "node:zlib";
import { INSTALL_CACHE_DIR_NAME, type Settings } from "@codeden/contracts";

export const GiB = 1024 ** 3;
const REFRESH_MS = 300_000;
/** Rest at least this many times as long as the last scan took, so a slow disk isn't always scanning. */
const REST_FACTOR = 10;
const SNAPSHOT_VERSION = 2;
/** Most entries a snapshot may hold: a corrupt file can't make a start allocate forever. */
const SNAPSHOT_LIMIT = 2_000_000;
/** A walk stops at this depth: a pathological tree can't recurse forever. */
const MAX_DEPTH = 128;
const gzipAsync = promisify(gzip);
type Size = { bytes: number; singleLinkBytes: number };
type DirEntry = { mtimeMs: number; bytes: number; singleLinkBytes: number; children: string[] };
type CacheEntry = { size: Size; at: number };
/** [path, mtimeMs, bytes, singleLinkBytes]; a directory's children are rebuilt from the paths. */
type SavedDir = [string, number, number, number];
/** [path, bytes, singleLinkBytes, measuredAt] */
type SavedCache = [string, number, number, number];
interface SnapshotFile {
  version: number;
  at: number;
  dirs: SavedDir[];
  cache: SavedCache[];
}

const zero: Size = { bytes: 0, singleLinkBytes: 0 };
/** A cancelled walk rejects with an AbortError (a DOMException from `throwIfAborted`). */
export const isAborted = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "name" in error &&
  (error as { name: unknown }).name === "AbortError";
const count = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
const pathEntry = (path: unknown): path is string => typeof path === "string" && path.length > 0;

export async function free(home: string) {
  const fs = await statfs(home);
  return fs.bavail * fs.bsize;
}

async function dirMtime(path: string) {
  try {
    const s = await lstat(path);
    return s.isDirectory() && !s.isSymbolicLink() ? s.mtimeMs : -1;
  } catch {
    return -1;
  }
}

/** Bound concurrent fs work. */
function limiter(max: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => queue.push(resolve));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

const limit = limiter(16);

/**
 * Bound each slice of directory work. Never follow links, including pnpm junctions: a
 * junction is a symbolic link to `lstat` (checked by `dirMtime`), so it is skipped even when
 * `readdir` reports it as a directory. The explicit stack keeps the walk iterative.
 */
async function measure(
  root: string,
  dirs: Map<string, DirEntry>,
  signal?: AbortSignal,
): Promise<Size> {
  const rootMtime = await dirMtime(root);
  if (rootMtime < 0) return zero;
  const seen = new Set<string>();
  let bytes = 0;
  let singleLinkBytes = 0;
  const stack: Array<[string, number]> = [[root, 0]];
  while (stack.length) {
    signal?.throwIfAborted();
    const [dir, depth] = stack.pop() as [string, number];
    if (seen.has(dir) || depth > MAX_DEPTH) continue;
    seen.add(dir);
    const mtimeMs = dir === root ? rootMtime : await limit(() => dirMtime(dir));
    if (mtimeMs < 0) continue;
    const cached = dirs.get(dir);
    if (cached && cached.mtimeMs === mtimeMs) {
      bytes += cached.bytes;
      singleLinkBytes += cached.singleLinkBytes;
      for (const child of cached.children) if (!seen.has(child)) stack.push([child, depth + 1]);
      continue;
    }
    let entries: import("node:fs").Dirent[];
    try {
      entries = await limit(() => readdir(dir, { withFileTypes: true }));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    let dirBytes = 0;
    let dirSingle = 0;
    const children: string[] = [];
    for (const entry of entries) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.isSymbolicLink()) continue;
        children.push(file);
        if (!seen.has(file)) stack.push([file, depth + 1]);
      } else if (entry.isFile()) {
        if (entry.isSymbolicLink()) continue;
        const s = await limit(() => lstat(file).catch(() => null));
        if (!s?.isFile() || s.isSymbolicLink()) continue;
        dirBytes += s.size;
        if (s.nlink === 1) dirSingle += s.size;
      }
    }
    dirs.set(dir, { mtimeMs, bytes: dirBytes, singleLinkBytes: dirSingle, children });
    bytes += dirBytes;
    singleLinkBytes += dirSingle;
  }
  return { bytes: Math.round(bytes), singleLinkBytes };
}

/** Run `fn` over `items` with at most `max` in flight, in order. */
export async function eachLimit<T>(
  items: readonly T[],
  max: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const worker = async () => {
    while (index < items.length) {
      const item = items[index++];
      if (item === undefined) continue;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(max, items.length) }, worker));
}

export function children(dir: string) {
  try {
    return (
      readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.isSymbolicLink())
        .map((e) => join(dir, e.name))
        // A junction can look like a plain directory to readdir; lstat knows better.
        .filter((path) => {
          try {
            return !lstatSync(path).isSymbolicLink();
          } catch {
            return false;
          }
        })
    );
  } catch {
    return [];
  }
}
export function inventory(home: string, roots: readonly string[] = [join(home, "wt")]) {
  return roots.flatMap((base) =>
    children(base)
      .filter((dir) => dir !== join(base, ".trash") && dir !== join(base, INSTALL_CACHE_DIR_NAME))
      .flatMap(children),
  );
}
export class StorageMeter {
  private cache = new Map<string, CacheEntry>();
  private dirs = new Map<string, DirEntry>();
  private pending = new Map<string, Promise<Size>>();
  private total = 0;
  private nextRefresh = 0;
  private refreshing?: Promise<number>;
  private readonly walk: (path: string, signal?: AbortSignal) => Promise<Size>;
  private readonly snapshotPath: string;
  private dirty = false;
  private saving?: Promise<void>;
  /** When the newest size in the cache was measured (also restored from the snapshot). */
  private lastAt = 0;
  constructor(
    readonly home: string,
    sizeOf?: (path: string, signal?: AbortSignal) => Promise<Size>,
    private readonly rootsOf?: string[] | (() => readonly string[]),
  ) {
    this.walk = sizeOf ?? ((path, signal) => measure(path, this.dirs, signal));
    this.snapshotPath = join(home, "storage-meter.json.gz");
    this.restore();
  }
  /** Every managed workspaces root (#172): legacy `<home>/wt` plus the configured folder. */
  roots(): string[] {
    const roots = typeof this.rootsOf === "function" ? this.rootsOf() : this.rootsOf;
    return roots?.length ? [...roots] : [join(this.home, "wt")];
  }
  /** Measure `path` again on the next refresh. It doesn't bring that refresh forward (see `blocked`). */
  invalidate(path: string) {
    this.cache.delete(path);
    const prefix = path.endsWith(sep) ? path : path + sep;
    for (const key of this.dirs.keys()) {
      if (key === path || key.startsWith(prefix)) this.dirs.delete(key);
    }
    void this.persist();
  }
  /** Last known size for `path`. Schedules a background measurement when stale or missing. */
  size(path: string) {
    const cached = this.cache.get(path);
    if (cached && Date.now() - cached.at < REFRESH_MS) return Promise.resolve(cached.size);
    if (cached) {
      void this.enqueue(path).catch(() => undefined);
      return Promise.resolve(cached.size);
    }
    void this.enqueue(path).catch(() => undefined);
    return Promise.resolve(zero);
  }
  /**
   * Cached size when it is fresh, otherwise a walk (joined with one already running).
   * Used by the storage report's background scan, so it can update one row when it ends.
   */
  ensure(path: string, signal?: AbortSignal): Promise<Size> {
    const cached = this.cache.get(path);
    if (cached && Date.now() - cached.at < REFRESH_MS) return Promise.resolve(cached.size);
    return this.enqueue(path, signal);
  }
  /** Await a fresh measurement of `path`. */
  measurePath(path: string, signal?: AbortSignal) {
    return this.enqueue(path, signal);
  }
  /** Last known size, without scheduling anything. */
  peek(path: string): Size | undefined {
    return this.cache.get(path)?.size;
  }
  /** When the newest cached size was measured. */
  lastMeasuredAt(): number {
    return this.lastAt;
  }
  /** No measured size is known yet. */
  unknownSize(path: string) {
    return !this.cache.has(path);
  }
  /** A measurement is in flight or stale. */
  pendingSize(path: string) {
    if (this.pending.has(path)) return true;
    const cached = this.cache.get(path);
    return !cached || Date.now() - cached.at >= REFRESH_MS;
  }
  refresh(signal?: AbortSignal): Promise<number> {
    if (!this.refreshing) {
      const started = Date.now();
      this.refreshing = this.scan(signal).finally(() => {
        const took = Date.now() - started;
        this.nextRefresh = Date.now() + Math.max(REFRESH_MS, took * REST_FACTOR);
        this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }
  private async scan(signal?: AbortSignal) {
    const dirs = [...inventory(this.home, this.roots()), join(this.home, "box-backups")];
    let total = 0;
    await eachLimit(dirs, 4, async (dir) => {
      try {
        total += (await this.measurePath(dir, signal)).bytes;
      } catch (error) {
        if (!isAborted(error)) throw error;
      }
    });
    if (signal?.aborted) return total;
    this.total = total;
    for (const path of this.cache.keys()) if (!dirs.includes(path)) this.cache.delete(path);
    await this.persist();
    return this.total;
  }
  private enqueue(path: string, signal?: AbortSignal) {
    const running = this.pending.get(path);
    if (running) return running;
    const job = this.walk(path, signal)
      .then((size) => {
        this.cache.set(path, { size, at: Date.now() });
        this.lastAt = Date.now();
        return size;
      })
      .finally(() => {
        if (this.pending.get(path) === job) this.pending.delete(path);
      });
    this.pending.set(path, job);
    return job;
  }
  /**
   * Loads the last run's directory tree and sizes, so a restart answers at once and its first
   * scan stats each directory instead of reading everything under unchanged ones again. Every
   * directory is keyed by its own mtime, so a change deep inside a workspace is still found.
   */
  private restore() {
    let saved: SnapshotFile;
    try {
      const raw = gunzipSync(readFileSync(this.snapshotPath)).toString("utf8");
      saved = JSON.parse(raw) as SnapshotFile;
    } catch {
      return;
    }
    if (saved?.version !== SNAPSHOT_VERSION || !count(saved.at)) return;
    this.lastAt = saved.at;
    if (Array.isArray(saved.cache))
      for (const entry of saved.cache.slice(0, SNAPSHOT_LIMIT)) {
        const [path, bytes, singleLinkBytes, at] = Array.isArray(entry) ? entry : [];
        if (!pathEntry(path) || !count(bytes) || !count(singleLinkBytes) || !count(at)) continue;
        this.cache.set(path, { size: { bytes, singleLinkBytes }, at });
      }
    if (Array.isArray(saved.dirs))
      for (const entry of saved.dirs.slice(0, SNAPSHOT_LIMIT)) {
        const [path, mtimeMs, bytes, singleLinkBytes] = Array.isArray(entry) ? entry : [];
        if (!pathEntry(path) || !count(mtimeMs) || !count(bytes) || !count(singleLinkBytes))
          continue;
        this.dirs.set(path, { mtimeMs, bytes, singleLinkBytes, children: [] });
      }
    // The saved paths are the tree: a directory's children are the saved paths under it.
    for (const path of this.dirs.keys()) {
      this.dirs.get(dirname(path))?.children.push(path);
    }
  }
  /** Writes the saved tree and sizes (best effort: without the file the next start scans again). */
  private persist(): Promise<void> {
    this.dirty = true;
    if (!this.saving) {
      this.saving = this.flush().finally(() => {
        this.saving = undefined;
        if (this.dirty) void this.persist();
      });
    }
    return this.saving;
  }
  private async flush() {
    while (this.dirty) {
      this.dirty = false;
      const dirs: SavedDir[] = [...this.dirs].map(([path, entry]) => [
        path,
        entry.mtimeMs,
        entry.bytes,
        entry.singleLinkBytes,
      ]);
      const cache: SavedCache[] = [...this.cache].map(([path, entry]) => [
        path,
        entry.size.bytes,
        entry.size.singleLinkBytes,
        entry.at,
      ]);
      const file = `${this.snapshotPath}.tmp`;
      try {
        const body: SnapshotFile = { version: SNAPSHOT_VERSION, at: Date.now(), dirs, cache };
        await writeFile(file, await gzipAsync(JSON.stringify(body)));
        await rename(file, this.snapshotPath);
      } catch {
        /* An unwritable home is not worth failing a scan over. */
      }
    }
  }
  /**
   * Why no new workspace may be made, or null. Every session start asks, so it answers from the
   * last measured total and refreshes a stale one in the background: scanning every workspace
   * first held all starts back for as long as the scan took. Free disk space is always read now.
   */
  async blocked(policy: Settings["worktrees"], extraBytes = 0) {
    // Free space on the volume new workspaces land on (#172), not the home's:
    // a Dev Drive can be full while the home drive is not (and the reverse).
    const roots = this.roots();
    const volume = roots[roots.length - 1] ?? this.home;
    const freeBytes = await free(volume).catch(() => free(this.home));
    if (freeBytes < policy.reserveGiB * GiB + extraBytes)
      return "Free disk space is below the workspace reserve";
    if (Date.now() >= this.nextRefresh) void this.refresh().catch(() => undefined);
    if (this.total + extraBytes >= policy.budgetGiB * GiB)
      return "Workspace storage budget reached";
    return null;
  }
}
