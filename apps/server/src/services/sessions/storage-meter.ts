import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { rename, stat, statfs, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Settings } from "@codeden/contracts";

export const GiB = 1024 ** 3;
const REFRESH_MS = 300_000;
/** Rest at least this many times as long as the last scan took, so a slow disk isn't always scanning. */
const REST_FACTOR = 10;
/**
 * A workspace whose root directory still has the same mtime and size is reused for at most this
 * long: a file changed deep inside doesn't touch the root, so the snapshot can't be trusted forever.
 */
const SKIP_MAX_AGE_MS = 24 * 3600_000;
const SNAPSHOT_VERSION = 1;
type Size = { bytes: number; singleLinkBytes: number };
interface Saved extends Size {
  path: string;
  mtimeMs: number;
  size: number;
  /** When this path was really walked (a skipped scan doesn't refresh it). */
  at: number;
}
interface SnapshotFile {
  version: number;
  entries: Saved[];
}
export async function free(home: string) {
  const fs = await statfs(home);
  return fs.bavail * fs.bsize;
}
/**
 * Bytes under `root`, never following links (including pnpm junctions), yielding to the event
 * loop every 8 ms so a big workspace doesn't hold the server.
 */
async function measure(root: string): Promise<Size> {
  let bytes = 0;
  let singleLinkBytes = 0;
  const stack = [root];
  let batch = performance.now();
  while (stack.length) {
    const dir = stack.pop() as string;
    try {
      const info = lstatSync(dir);
      if (info.isSymbolicLink() || !info.isDirectory()) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (performance.now() - batch > 8) {
          await setImmediate();
          batch = performance.now();
        }
        const path = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(path);
        else if (entry.isFile()) {
          const s = lstatSync(path, { throwIfNoEntry: false });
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
const key = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
export class StorageMeter {
  private cache = new Map<string, { size: Promise<Size>; at: number }>();
  private snapshot = new Map<string, Saved>();
  private serial = Promise.resolve();
  private total = 0;
  /** The roots `total` is the sum of (the workspaces and box backups of the last scan). */
  private counted = new Set<string>();
  private nextRefresh = 0;
  private refreshing?: Promise<number>;
  private dirty = false;
  private saving?: Promise<void>;
  private readonly snapshotPath: string;
  constructor(
    readonly home: string,
    private readonly sizeOf: (path: string) => Promise<Size> = measure,
    snapshotPath = join(home, "storage-meter.json"),
  ) {
    this.snapshotPath = snapshotPath;
    this.snapshot = this.load();
    this.recount();
  }
  /** Measure `path` again on the next refresh. It doesn't bring that refresh forward (see `blocked`). */
  invalidate(path: string) {
    const k = key(path);
    this.cache.delete(k);
    const saved = this.snapshot.get(k);
    if (!saved) return;
    if (this.counted.delete(k)) this.total = Math.max(0, this.total - saved.bytes);
    this.snapshot.delete(k);
    void this.persist();
  }
  size(path: string) {
    const k = key(path);
    const cached = this.cache.get(k);
    if (cached && Date.now() - cached.at < REFRESH_MS) return cached.size;
    const saved = this.snapshot.get(k);
    if (saved && Date.now() - saved.at < REFRESH_MS) {
      const size = Promise.resolve<Size>(saved);
      this.cache.set(k, { size, at: saved.at });
      return size;
    }
    const size = this.serial
      .then(() => this.sizeOf(path))
      .then(async (measured) => {
        await this.remember(k, path, measured);
        return measured;
      });
    this.serial = size.then(
      () => {},
      () => {
        this.cache.delete(k);
      },
    );
    this.cache.set(k, { size, at: Date.now() });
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
    const sizes = await Promise.all(dirs.map((dir) => this.sizeUnchanged(dir)));
    this.counted = new Set(dirs.map(key));
    this.total = sizes.reduce((n, s) => n + s.bytes, 0);
    // Workspaces that are gone no longer belong in the snapshot; the trash and the other
    // measured folders stay, they are just not part of the total.
    const base = `${key(join(this.home, "wt"))}${process.platform === "win32" ? "\\" : "/"}`;
    const trash = key(join(this.home, "wt", ".trash"));
    for (const k of this.snapshot.keys())
      if (k.startsWith(base) && !this.counted.has(k) && k !== trash) this.snapshot.delete(k);
    await this.persist();
    return this.total;
  }
  /**
   * The saved size of `dir` when its root directory is exactly as it was, else a real walk. A
   * workspace that never changed is the common case, and the whole point: a scan costs a stat
   * per unchanged workspace instead of reading everything under it again.
   */
  private async sizeUnchanged(dir: string): Promise<Size> {
    const k = key(dir);
    const saved = this.snapshot.get(k);
    if (!saved) return this.size(dir);
    const info = await stat(dir, { throwIfNoEntry: false });
    if (!info) {
      this.cache.delete(k);
      this.snapshot.delete(k);
      return { bytes: 0, singleLinkBytes: 0 };
    }
    if (
      info.isDirectory() &&
      info.mtimeMs === saved.mtimeMs &&
      info.size === saved.size &&
      Date.now() - saved.at < SKIP_MAX_AGE_MS
    )
      return saved;
    // Changed: drop both the saved size and any fresh cached one, so this is a real walk.
    this.cache.delete(k);
    this.snapshot.delete(k);
    return this.size(dir);
  }
  /** Saves what a walk found, with the root's mtime and size, so the next scan can skip it. */
  private async remember(k: string, path: string, measured: Size) {
    const info = await stat(path, { throwIfNoEntry: false }).catch(() => undefined);
    if (!info?.isDirectory()) {
      this.snapshot.delete(k);
      return;
    }
    this.snapshot.set(k, {
      path,
      bytes: measured.bytes,
      singleLinkBytes: measured.singleLinkBytes,
      mtimeMs: info.mtimeMs,
      size: info.size,
      at: Date.now(),
    });
    void this.persist();
  }
  /** The total from the saved snapshot, so a restarted server answers before its first scan. */
  private recount() {
    const dirs = [...inventory(this.home), join(this.home, "box-backups")];
    this.counted = new Set(dirs.map(key));
    this.total = dirs.reduce((n, dir) => n + (this.snapshot.get(key(dir))?.bytes ?? 0), 0);
  }
  private load(): Map<string, Saved> {
    try {
      const parsed = JSON.parse(readFileSync(this.snapshotPath, "utf8")) as SnapshotFile;
      if (parsed.version !== SNAPSHOT_VERSION || !Array.isArray(parsed.entries)) return new Map();
      const out = new Map<string, Saved>();
      for (const e of parsed.entries) {
        const valid = [e?.bytes, e?.singleLinkBytes, e?.mtimeMs, e?.size, e?.at].every((n) =>
          Number.isFinite(n),
        );
        if (typeof e?.path === "string" && valid) out.set(key(e.path), e);
      }
      return out;
    } catch {
      return new Map();
    }
  }
  /** Writes the snapshot (best effort: without it the next start just scans again). */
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
      const file = `${this.snapshotPath}.tmp`;
      try {
        const body: SnapshotFile = {
          version: SNAPSHOT_VERSION,
          entries: [...this.snapshot.values()],
        };
        await writeFile(file, JSON.stringify(body));
        await rename(file, this.snapshotPath);
      } catch {
        /* A missing or unwritable home is not worth failing a scan over. */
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
