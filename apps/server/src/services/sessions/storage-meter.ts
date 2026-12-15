import { readdirSync, readFileSync } from "node:fs";
import { lstat, readdir, rename, statfs, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import type { Settings } from "@codeden/contracts";

export const GiB = 1024 ** 3;
const REFRESH_MS = 300_000;
/** Rest at least this many times as long as the last scan took, so a slow disk isn't always scanning. */
const REST_FACTOR = 10;
/**
 * A saved tree is trusted for at most this long: a file changed deep inside doesn't touch a
 * directory's mtime, so a snapshot can't be trusted forever.
 */
const SNAPSHOT_MAX_AGE_MS = 24 * 3600_000;
const SNAPSHOT_VERSION = 1;
type Size = { bytes: number; singleLinkBytes: number };
type DirEntry = { mtimeMs: number; bytes: number; singleLinkBytes: number; children: string[] };
type CacheEntry = { size: Size; at: number };
/** A measured root and the mtime its tree had, saved so a restart can skip it. */
type SavedRoot = { path: string; size: Size; at: number; mtimeMs: number | null };
interface SnapshotFile {
  version: number;
  at: number;
  roots: SavedRoot[];
}

const zero: Size = { bytes: 0, singleLinkBytes: 0 };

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

/** Bound each slice of directory work. Never follow links, including pnpm junctions. */
async function measure(root: string, dirs: Map<string, DirEntry>): Promise<Size> {
  const rootMtime = await dirMtime(root);
  if (rootMtime < 0) return zero;
  const seen = new Set<string>();
  let bytes = 0;
  let singleLinkBytes = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop() as string;
    if (seen.has(dir)) continue;
    seen.add(dir);
    const mtimeMs = dir === root ? rootMtime : await limit(() => dirMtime(dir));
    if (mtimeMs < 0) continue;
    const cached = dirs.get(dir);
    if (cached && cached.mtimeMs === mtimeMs) {
      bytes += cached.bytes;
      singleLinkBytes += cached.singleLinkBytes;
      for (const child of cached.children) if (!seen.has(child)) stack.push(child);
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
        if (!seen.has(file)) stack.push(file);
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
export class StorageMeter {
  private cache = new Map<string, CacheEntry>();
  private dirs = new Map<string, DirEntry>();
  private pending = new Map<string, Promise<Size>>();
  private total = 0;
  private nextRefresh = 0;
  private refreshing?: Promise<number>;
  private readonly walk: (path: string) => Promise<Size>;
  private readonly snapshotPath: string;
  private dirty = false;
  private saving?: Promise<void>;
  constructor(
    readonly home: string,
    sizeOf?: (path: string) => Promise<Size>,
  ) {
    this.walk = sizeOf ?? ((path) => measure(path, this.dirs));
    this.snapshotPath = join(home, "storage-meter.json");
    this.restore();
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
  /** Await a fresh measurement of `path`. */
  measurePath(path: string) {
    return this.enqueue(path);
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
    const dirs = [...inventory(this.home), join(this.home, "box-backups")];
    this.total = (await Promise.all(dirs.map((dir) => this.measurePath(dir)))).reduce(
      (n, s) => n + s.bytes,
      0,
    );
    for (const path of this.cache.keys()) if (!dirs.includes(path)) this.cache.delete(path);
    await this.persist();
    return this.total;
  }
  private enqueue(path: string) {
    const running = this.pending.get(path);
    if (running) return running;
    const job = this.walk(path)
      .then((size) => {
        this.cache.set(path, { size, at: Date.now() });
        void this.persist();
        return size;
      })
      .finally(() => {
        if (this.pending.get(path) === job) this.pending.delete(path);
      });
    this.pending.set(path, job);
    return job;
  }
  /**
   * Loads the last run's root sizes, so a restart answers at once and its first scan costs a
   * stat per unchanged workspace instead of reading everything under it again.
   */
  private restore() {
    let saved: SnapshotFile;
    try {
      saved = JSON.parse(readFileSync(this.snapshotPath, "utf8")) as SnapshotFile;
    } catch {
      return;
    }
    if (saved.version !== SNAPSHOT_VERSION || !Array.isArray(saved.roots)) return;
    const fresh = Number.isFinite(saved.at) && Date.now() - saved.at < SNAPSHOT_MAX_AGE_MS;
    for (const root of saved.roots) {
      if (typeof root?.path !== "string" || !Number.isFinite(root.at)) continue;
      if (!Number.isFinite(root.size?.bytes) || !Number.isFinite(root.size?.singleLinkBytes))
        continue;
      this.cache.set(root.path, { size: root.size, at: root.at });
      // The saved mtime is what proves a workspace unchanged; without it the root is only a
      // last-known answer and the next scan walks it.
      if (fresh && Number.isFinite(root.mtimeMs))
        this.dirs.set(root.path, {
          mtimeMs: root.mtimeMs as number,
          bytes: root.size.bytes,
          singleLinkBytes: root.size.singleLinkBytes,
          children: [],
        });
    }
  }
  /** Writes the root sizes (best effort: without the file the next start just scans again). */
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
      const roots: SavedRoot[] = [...this.cache].map(([path, entry]) => ({
        path,
        size: entry.size,
        at: entry.at,
        mtimeMs: this.dirs.get(path)?.mtimeMs ?? null,
      }));
      const file = `${this.snapshotPath}.tmp`;
      try {
        const body: SnapshotFile = { version: SNAPSHOT_VERSION, at: Date.now(), roots };
        await writeFile(file, JSON.stringify(body));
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
    if ((await free(this.home)) < policy.reserveGiB * GiB + extraBytes)
      return "Free disk space is below the workspace reserve";
    if (Date.now() >= this.nextRefresh) void this.refresh().catch(() => undefined);
    if (this.total + extraBytes >= policy.budgetGiB * GiB)
      return "Workspace storage budget reached";
    return null;
  }
}
