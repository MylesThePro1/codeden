import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeTree } from "./install-copy";

/** Folder of per-entry locks under an install cache. */
export const LOCK_DIR = ".locks";

export interface LockOptions {
  /** Give up waiting for another session's lock after this long. */
  timeoutMs?: number;
  /** A lock older than this (or whose process is gone) is stale and taken over. */
  staleMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  alive?: (pid: number) => boolean;
}

interface LockOwner {
  pid: number;
  token: string;
  startedAt: number;
}

interface LockHandle {
  release(): Promise<void>;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function readOwner(dir: string): Promise<LockOwner | null> {
  try {
    const owner = JSON.parse(await readFile(join(dir, "owner.json"), "utf8")) as LockOwner;
    return typeof owner.pid === "number" && typeof owner.token === "string" ? owner : null;
  } catch {
    return null;
  }
}

async function acquireFileLock(dir: string, opts: LockOptions): Promise<LockHandle> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const alive = opts.alive ?? processAlive;
  const staleMs = opts.staleMs ?? 30 * 60_000;
  const deadline = now() + (opts.timeoutMs ?? 5 * 60_000);
  for (;;) {
    try {
      await mkdir(dir, { recursive: false });
      const token = randomUUID();
      await writeFile(
        join(dir, "owner.json"),
        JSON.stringify({ pid: process.pid, token, startedAt: now() } satisfies LockOwner),
      );
      return {
        async release() {
          if ((await readOwner(dir))?.token !== token) return;
          await removeTree(dir).catch(() => undefined);
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = await readOwner(dir);
      const since =
        owner?.startedAt ??
        (await stat(dir).then(
          (s) => s.mtimeMs,
          () => now(),
        ));
      const stale = now() - since > staleMs || (owner !== null && !alive(owner.pid));
      if (stale) {
        // Take the stale lock away; another waiter may do the same, one of us wins the mkdir.
        await removeTree(dir).catch(() => undefined);
        continue;
      }
      if (now() >= deadline) throw new Error(`${dir} is held by another session`);
      await sleep(100);
    }
  }
}

/** In-process queues per lock, so two tasks of this runner never wait on each other's file. */
const tails = new Map<string, Promise<void>>();

/** Wait for `previous`, but not forever: a hung holder must not hang every later session. */
async function waitFor(previous: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      previous,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("waiting for an install cache lock timed out")),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Run `fn` holding both the in-process and the on-disk lock for `dir`. */
export async function withLock<T>(
  dir: string,
  opts: LockOptions,
  fn: () => Promise<T>,
): Promise<T> {
  const key = dir.toLowerCase();
  const previous = tails.get(key) ?? Promise.resolve();
  let open!: () => void;
  const gate = new Promise<void>((r) => {
    open = r;
  });
  const tail = previous.then(() => gate);
  tails.set(key, tail);
  try {
    await waitFor(previous, opts.timeoutMs ?? 5 * 60_000);
    const lock = await acquireFileLock(dir, opts);
    try {
      return await fn();
    } finally {
      await lock.release();
    }
  } finally {
    open();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

/** Like `withLock`, but never waits: undefined when the lock is taken (an entry in use). */
export async function tryLock<T>(
  dir: string,
  opts: LockOptions,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  const key = dir.toLowerCase();
  if (tails.has(key)) return undefined;
  let open!: () => void;
  const gate = new Promise<void>((r) => {
    open = r;
  });
  tails.set(key, gate);
  try {
    const lock = await acquireFileLock(dir, { ...opts, timeoutMs: 0 }).catch(() => null);
    if (!lock) return undefined;
    try {
      return await fn();
    } finally {
      await lock.release();
    }
  } finally {
    open();
    if (tails.get(key) === gate) tails.delete(key);
  }
}

/** The lock folder of one cache entry. */
export const lockDirFor = (dir: string, key: string) => join(dir, LOCK_DIR, `${key}.lock`);
