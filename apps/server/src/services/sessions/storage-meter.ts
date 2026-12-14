import { lstatSync, readdirSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Settings } from "@codeden/contracts";

export const GiB = 1024 ** 3;
const REFRESH_MS = 300_000;
/** Rest at least this many times as long as the last scan took, so a slow disk isn't always scanning. */
const REST_FACTOR = 10;
type Size = { bytes: number; singleLinkBytes: number };
export async function free(home: string) {
  const fs = await statfs(home);
  return fs.bavail * fs.bsize;
}
/** Bound each slice of directory work. Never follow links, including pnpm junctions. */
async function measure(root: string): Promise<Size> {
  let bytes = 0,
    singleLinkBytes = 0;
  const stack = [root];
  let batch = performance.now();
  while (stack.length) {
    const dir = stack.pop() as string;
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (performance.now() - batch > 8) {
          await setImmediate();
          batch = performance.now();
        }
        const file = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(file);
        else if (entry.isFile()) {
          const s = lstatSync(file, { throwIfNoEntry: false });
          if (!s?.isFile()) continue;
          bytes += s.size;
          if (s.nlink === 1) singleLinkBytes += s.size;
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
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
  private cache = new Map<string, { size: Promise<Size>; at: number }>();
  private serial = Promise.resolve();
  private total = 0;
  private nextRefresh = 0;
  private refreshing?: Promise<number>;
  constructor(
    readonly home: string,
    private readonly sizeOf: (path: string) => Promise<Size> = measure,
  ) {}
  /** Measure `path` again on the next refresh. It doesn't bring that refresh forward (see `blocked`). */
  invalidate(path: string) {
    this.cache.delete(path);
  }
  size(path: string) {
    const cached = this.cache.get(path);
    if (cached && Date.now() - cached.at < REFRESH_MS) return cached.size;
    const size = this.serial.then(() => this.sizeOf(path));
    this.serial = size.then(
      () => {},
      () => {
        this.cache.delete(path);
      },
    );
    this.cache.set(path, { size, at: Date.now() });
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
    const dirs = [...inventory(this.home), join(this.home, "box-backups")];
    this.total = (await Promise.all(dirs.map((dir) => this.size(dir)))).reduce(
      (n, s) => n + s.bytes,
      0,
    );
    for (const path of this.cache.keys()) if (!dirs.includes(path)) this.cache.delete(path);
    return this.total;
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
