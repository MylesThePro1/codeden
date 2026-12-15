import { readdirSync } from "node:fs";
import { lstat, readdir, statfs } from "node:fs/promises";
import { join } from "node:path";
import type { Settings } from "@codeden/contracts";

export const GiB = 1024 ** 3;
const REFRESH_MS = 300_000;
/** Rest at least this many times as long as the last scan took, so a slow disk isn't always scanning. */
const REST_FACTOR = 10;
/** Max concurrent directory reads to avoid I/O thrash. */
const CONCURRENCY = 4;

export type Size = { bytes: number; singleLinkBytes: number };
type MeasureResult = { size: Size; mtimeMs: number };
type CachedSize = { size: Size; at: number; mtimeMs?: number };

export async function free(home: string) {
  const fs = await statfs(home);
  return fs.bavail * fs.bsize;
}

async function measureDir(
  root: string,
  onProgress?: () => void,
): Promise<{ size: Size; mtimeMs: number }> {
  let bytes = 0,
    singleLinkBytes = 0;
  let rootMtimeMs = 0;
  try {
    const rootStat = await lstat(root);
    rootMtimeMs = rootStat.mtimeMs;
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return { size: { bytes, singleLinkBytes }, mtimeMs: rootMtimeMs };
    }
  } catch {
    return { size: { bytes, singleLinkBytes }, mtimeMs: 0 };
  }

  // Async bounded walk using a queue
  const queue: string[] = [root];
  let active = 0;
  let resolve: (() => void) | undefined;
  const done = new Promise<void>((r) => (resolve = r));

  async function processDir(dir: string) {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const file = join(dir, entry.name);
        if (entry.isDirectory()) {
          queue.push(file);
        } else if (entry.isFile()) {
          try {
            const s = await lstat(file);
            if (s.isFile()) {
              bytes += s.size;
              if (s.nlink === 1) singleLinkBytes += s.size;
            }
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
              // ignore other errors for individual files
            }
          }
        }
        // periodic yield not necessary with async, but we can be nice
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    } finally {
      active--;
      pump();
    }
  }

  function pump() {
    while (active < CONCURRENCY && queue.length > 0) {
      const dir = queue.shift();
      if (!dir) continue;
      active++;
      void processDir(dir);
    }
    if (active === 0 && queue.length === 0) {
      resolve?.();
    }
  }

  pump();
  await done;
  onProgress?.();
  return { size: { bytes, singleLinkBytes }, mtimeMs: rootMtimeMs };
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

function createLimiter(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((r) => waiters.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = waiters.shift();
      if (next) next();
    }
  };
}

export class StorageMeter {
  private cache = new Map<string, CachedSize>();
  private inflight = new Map<string, Promise<{ size: Size; pending: boolean }>>();
  private total = 0;
  private nextRefresh = 0;
  private refreshing?: Promise<number>;
  private readonly limit = createLimiter(2);

  private readonly sizeOf: (path: string) => Promise<MeasureResult>;
  constructor(
    readonly home: string,
    sizeOf:
      | ((path: string) => Promise<MeasureResult>)
      | ((path: string) => Promise<Size>) = measureDir,
  ) {
    this.sizeOf = async (path: string) => {
      const r: unknown = await (sizeOf as (path: string) => Promise<unknown>)(path);
      if (r && typeof r === "object" && "size" in r && "mtimeMs" in r) return r as MeasureResult;
      return { size: r as Size, mtimeMs: Date.now() };
    };
  }

  /** Measure `path` again on the next refresh. */
  invalidate(path: string) {
    this.cache.delete(path);
  }

  /** Get cached size if fresh enough; if not, return null to indicate pending (caller should show pending). */
  getCached(path: string): Size | null {
    const cached = this.cache.get(path);
    if (cached && Date.now() - cached.at < REFRESH_MS) return cached.size;
    return null;
  }

  /** Get last known size even if stale (for showing while remeasuring), or null if never measured. */
  getLastKnown(path: string): Size | null {
    const cached = this.cache.get(path);
    return cached ? cached.size : null;
  }

  /** Start measuring in background if needed; returns cached size if available. */
  async size(path: string): Promise<Size> {
    const cached = this.cache.get(path);
    if (cached && Date.now() - cached.at < REFRESH_MS) return cached.size;
    try {
      const result = await this.sizeOf(path);
      this.cache.set(path, { size: result.size, at: Date.now(), mtimeMs: result.mtimeMs });
      return result.size;
    } catch (e) {
      if (cached) return cached.size;
      throw e;
    }
  }

  /** Measure and update cache, return result with pending info. Skips walk when root mtime unchanged. */
  async measureAndCache(path: string): Promise<{ size: Size; pending: boolean }> {
    const cached = this.cache.get(path);
    // Cheap mtime check: if root mtime unchanged since last measure, skip the walk.
    if (cached?.mtimeMs !== undefined) {
      try {
        const st = await lstat(path);
        if (st.mtimeMs === cached.mtimeMs) {
          this.cache.set(path, { ...cached, at: Date.now() });
          return { size: cached.size, pending: false };
        }
      } catch {
        // fall through to full measure
      }
    } else if (cached && Date.now() - cached.at < REFRESH_MS) {
      return { size: cached.size, pending: false };
    }
    const existing = this.inflight.get(path);
    if (existing) return existing;
    const work = (async () => {
      try {
        const result = await this.limit(() => this.sizeOf(path));
        this.cache.set(path, { size: result.size, at: Date.now(), mtimeMs: result.mtimeMs });
        return { size: result.size, pending: false };
      } catch {
        const c = this.cache.get(path);
        if (c) return { size: c.size, pending: false };
        return { size: { bytes: 0, singleLinkBytes: 0 }, pending: true };
      } finally {
        this.inflight.delete(path);
      }
    })();
    this.inflight.set(path, work);
    return work;
  }

  /** Return last-known size immediately and schedule a background remeasure when stale/missing. */
  peek(path: string): { size: Size; pending: boolean } {
    const cached = this.cache.get(path);
    if (cached && Date.now() - cached.at < REFRESH_MS) return { size: cached.size, pending: false };
    if (cached) {
      // stale but known: return it and refresh in background
      void this.measureAndCache(path).catch(() => undefined);
      return { size: cached.size, pending: false };
    }
    // never measured: schedule background and report pending
    void this.measureAndCache(path).catch(() => undefined);
    return { size: { bytes: 0, singleLinkBytes: 0 }, pending: true };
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
    // Measure with bounded concurrency
    const results = await Promise.all(
      dirs.map(async (dir) => {
        try {
          const r = await this.measureAndCache(dir);
          return r.size.bytes;
        } catch {
          return 0;
        }
      }),
    );
    this.total = results.reduce((n, b) => n + b, 0);
    for (const path of this.cache.keys()) if (!dirs.includes(path)) this.cache.delete(path);
    return this.total;
  }

  async blocked(policy: Settings["worktrees"], extraBytes = 0) {
    if ((await free(this.home)) < policy.reserveGiB * GiB + extraBytes)
      return "Free disk space is below the workspace reserve";
    if (Date.now() >= this.nextRefresh) void this.refresh().catch(() => undefined);
    if (this.total + extraBytes >= policy.budgetGiB * GiB)
      return "Workspace storage budget reached";
    return null;
  }
}
