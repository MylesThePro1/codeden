import { constants } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

/**
 * How a tree is copied, cheapest first: a ReFS/CoW block clone, hardlinks, then a plain copy.
 * A block clone is all-or-nothing (when the volume refuses one file, the half-made copy is
 * dropped and the next method is tried); a hardlink copy falls back to copying only the files
 * the file system refuses to link, such as store files already at their link limit.
 */
export type CopyMethod = "block-clone" | "hardlink" | "copy";

/** The few file operations a copy needs; tests replace them to fake a file system. */
export interface CopyOps {
  /** Copy one file with a block clone (copy-on-write). Resolves false when unsupported. */
  cloneFile(from: string, to: string): Promise<boolean>;
  linkFile(from: string, to: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
}

export const defaultCopyOps: CopyOps = {
  async cloneFile(from, to) {
    try {
      // On Windows libuv asks ReFS to duplicate the file's extents; elsewhere FICLONE/clonefile.
      await copyFile(from, to, constants.COPYFILE_FICLONE_FORCE);
      return true;
    } catch {
      await rm(to, { force: true }).catch(() => undefined);
      return false;
    }
  },
  linkFile: (from, to) => link(from, to),
  copyFile: (from, to) => copyFile(from, to),
};

/** A method the file system doesn't support here; the copy is retried with the next one. */
class UnsupportedCopy extends Error {
  constructor(readonly method: CopyMethod) {
    super(`${method} is not supported here`);
  }
}

/** The link type Windows needs to recreate `target` at `to` as a junction or symlink. */
async function linkType(target: string, from: string): Promise<"dir" | "file" | "junction"> {
  if (process.platform !== "win32") return "file";
  try {
    const resolved = isAbsolute(target) ? target : join(dirname(from), target);
    if ((await stat(resolved)).isDirectory()) return isAbsolute(target) ? "junction" : "dir";
  } catch {
    /* A dangling link is recreated as a file link. */
  }
  return "file";
}

/**
 * A link's target, moved from the source tree to the destination: an absolute target inside
 * the tree (Windows junctions are absolute) would otherwise point back at the source after
 * a copy. Relative targets and links out of the tree are kept as they are.
 */
function movedLink(target: string, fromRoot: string, toRoot: string): string {
  if (!isAbsolute(target)) return target;
  const rel = relative(resolve(fromRoot), resolve(target));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return target;
  return join(resolve(toRoot), rel);
}

interface Tally {
  linked: number;
  copied: number;
}

/** File operations at once: pnpm links in parallel, so a sequential copy would lose. */
const FILE_OPS = 64;
/** Entries of one folder walked at once (each may recurse). */
const WALK = 32;

/** A counting semaphore: `take()` resolves to its release. */
function semaphore(count: number): () => Promise<() => void> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async () => {
    while (active >= count) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active--;
      waiting.shift()?.();
    };
  };
}

/** Run `fn` over every item, at most `limit` at a time. */
async function eachLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

const fileGate = semaphore(FILE_OPS);

/** A link to make after the tree is copied, so a link to a folder made later still works. */
interface PendingLink {
  to: string;
  raw: string;
  type: "dir" | "file" | "junction";
}

async function copyOne(
  from: string,
  to: string,
  method: CopyMethod,
  ops: CopyOps,
  fromRoot: string,
  toRoot: string,
  tally: Tally,
  links: PendingLink[],
): Promise<void> {
  const info = await lstat(from);
  if (info.isSymbolicLink()) {
    const raw = await readlink(from);
    // The type comes from the source target (the destination may not be made yet).
    links.push({ to, raw, type: await linkType(raw, from) });
    return;
  }
  if (info.isDirectory()) {
    await mkdir(to, { recursive: true });
    const names = await readdir(from);
    await eachLimit(names, WALK, (name) =>
      copyOne(join(from, name), join(to, name), method, ops, fromRoot, toRoot, tally, links),
    );
    return;
  }
  if (!info.isFile()) return;
  const release = await fileGate();
  try {
    if (method === "block-clone") {
      if (!(await ops.cloneFile(from, to))) throw new UnsupportedCopy(method);
      return;
    }
    if (method === "hardlink") {
      try {
        await ops.linkFile(from, to);
        tally.linked++;
        return;
      } catch {
        // One file at the file system's link limit (pnpm's store files are shared by many
        // installs) or another refusal: copy just that file and keep linking the rest.
        tally.copied++;
      }
    }
    await ops.copyFile(from, to);
  } finally {
    release();
  }
}

/**
 * Copy the tree at `from` to `to` (which must not exist) with the cheapest method that works,
 * trying `methods` in order. Symbolic links and junctions are recreated, never followed.
 * Returns the method that succeeded.
 */
export async function copyTree(
  from: string,
  to: string,
  ops: CopyOps = defaultCopyOps,
  methods: readonly CopyMethod[] = ["block-clone", "hardlink", "copy"],
): Promise<CopyMethod> {
  let last: unknown;
  for (const method of methods) {
    await rm(to, { recursive: true, force: true }).catch(() => undefined);
    const tally: Tally = { linked: 0, copied: 0 };
    const links: PendingLink[] = [];
    try {
      await copyOne(from, to, method, ops, from, to, tally, links);
      for (const link of links) {
        const target = movedLink(link.raw, from, to);
        try {
          await symlink(target, link.to, link.type);
        } catch (error) {
          // A junction needs its folder to exist; a plain directory link doesn't.
          if (link.type !== "junction") throw error;
          await symlink(target, link.to, "dir");
        }
      }
      // Nothing could be linked here (another volume, no hardlinks): it was a plain copy.
      return method === "hardlink" && tally.linked === 0 ? "copy" : method;
    } catch (error) {
      await rm(to, { recursive: true, force: true }).catch(() => undefined);
      if (error instanceof UnsupportedCopy) {
        last = error;
        continue;
      }
      throw error;
    }
  }
  throw last instanceof Error ? last : new Error("Could not copy the folder");
}

/** Total size of the files under `dir`, without following links or counting a file twice. */
export async function measureTree(dir: string): Promise<number> {
  const seen = new Set<string>();
  const ioGate = semaphore(32);
  let bytes = 0;
  const walk = async (current: string): Promise<void> => {
    let names: string[];
    try {
      names = await readdir(current);
    } catch {
      return;
    }
    await eachLimit(names, WALK, async (name) => {
      const path = join(current, name);
      const release = await ioGate();
      const info = await lstat(path).catch(() => null);
      release();
      if (!info || info.isSymbolicLink()) return;
      if (info.isDirectory()) return walk(path);
      if (!info.isFile()) return;
      // Hardlinked files (pnpm's store links) count once.
      const id = `${info.dev}:${info.ino}`;
      if (seen.has(id)) return;
      seen.add(id);
      bytes += info.size;
    });
  };
  await walk(dir);
  return bytes;
}

/** Remove a tree without ever following a link out of it. */
export function removeTree(dir: string): Promise<void> {
  return rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
