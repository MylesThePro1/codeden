import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { conflict } from "../errors";

/** One entry the delete walk could not remove. */
export interface DeleteFailure {
  path: string;
  message: string;
}

/** What a deletion left behind: nothing when `failed` is empty. */
export interface DeleteFolderResult {
  /** Files, links and folders removed. */
  removed: number;
  failed: DeleteFailure[];
}

/** Roots a project folder is checked against before anything is deleted. */
export interface ProjectFolderGuard {
  /** CodeDen's own data directory (§6). */
  dataHome: string;
  /** Where clones go by default (`~/codeden-projects`). */
  projectsDir: string;
  /** Every other registered project, archived included. */
  otherProjectPaths: readonly string[];
  /** Defaults to `defaultRoots`; tests pass their own. */
  roots?: ProjectRoots;
}

export interface ProjectRoots {
  /** Never deleted, nor swallowed by deleting a folder above them (home, temp, cwd). */
  keep: readonly string[];
  /** Never deleted, nor their contents, nor a folder containing them (the OS's own). */
  system: readonly string[];
}

const samePath = (a: string, b: string) =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** `\\?\C:\x` and `\\?\UNC\server\x` as their plain forms. */
function plainPath(path: string): string {
  if (path.startsWith("\\\\?\\UNC\\")) return `\\\\${path.slice(8)}`;
  return path.startsWith("\\\\?\\") ? path.slice(4) : path;
}

/** Whether `candidate` is `base` or inside it, by path segments (`C:\work` isn't `C:\workspace`). */
function within(base: string, candidate: string): boolean {
  const part = relative(resolve(base), resolve(candidate));
  return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`));
}

/**
 * The protected locations of this machine, read now: the user's home and the other homes
 * beside it, the temp root, the server's cwd, and the OS's own folders on the project's drive.
 */
export function defaultRoots(folder: string): ProjectRoots {
  const home = homedir();
  const root = parse(resolve(folder)).root;
  const siblings = (() => {
    const parent = dirname(home);
    // At the filesystem root (running as root) every folder would look like a sibling home.
    if (parent === parse(parent).root) return [];
    try {
      return readdirSync(parent)
        .filter((name) => name !== basename(home))
        .map((name) => join(parent, name));
    } catch {
      return [];
    }
  })();
  const system = [
    process.env.SystemRoot,
    process.env.windir,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.ProgramData,
    ...(process.platform === "win32"
      ? [
          join(root, "Windows"),
          join(root, "Program Files"),
          join(root, "Program Files (x86)"),
          join(root, "ProgramData"),
        ]
      : [
          "/etc",
          "/usr",
          "/var",
          "/bin",
          "/sbin",
          "/lib",
          "/lib64",
          "/boot",
          "/dev",
          "/proc",
          "/sys",
          "/run",
          "/root",
          "/opt",
          "/srv",
        ]),
  ].filter((value): value is string => Boolean(value));
  return {
    keep: [home, tmpdir(), resolve(process.cwd())],
    system: [...system, ...siblings],
  };
}

function unsafe(message: string): never {
  throw conflict(`${message} No files were deleted.`, "project_folder_unsafe");
}

function details(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The registered root as an absolute, canonical, unprotected path; throws otherwise.
 * The allow-list is the caller's registered project row: this only re-checks what that path
 * may not be. Every check runs before anything is deleted.
 */
function checkedRoot(path: string, guard: ProjectFolderGuard): string {
  if (!isAbsolute(path)) unsafe(`The project path is not absolute: ${path}.`);
  const folder = resolve(plainPath(path));
  if (folder === parse(folder).root) unsafe(`A drive or filesystem root can never be deleted.`);

  let entry: ReturnType<typeof lstatSync>;
  try {
    entry = lstatSync(folder);
  } catch {
    throw conflict(
      `The project folder is missing or unreadable: ${folder}`,
      "project_folder_missing",
    );
  }
  if (!entry.isDirectory() || entry.isSymbolicLink())
    unsafe(`The project folder is a link or not a directory: ${folder}.`);

  // A link anywhere in the path would make its target the thing on disk, not the registered
  // folder (a junction to C:\Windows reads as an ordinary directory to stat).
  let real: string;
  try {
    real = plainPath(realpathSync.native(folder));
  } catch {
    throw conflict(
      `The project folder is missing or unreadable: ${folder}`,
      "project_folder_missing",
    );
  }
  if (!samePath(real, folder))
    unsafe(`The project folder resolves to ${real}, not the registered path: it is linked.`);

  const dataHome = resolve(guard.dataHome);
  if (within(folder, dataHome) || within(dataHome, folder))
    unsafe(`The folder is, contains or is inside CodeDen's own data folder (${dataHome}).`);

  const projectsDir = resolve(guard.projectsDir);
  if (within(folder, projectsDir))
    unsafe(
      `The folder is or contains the directory CodeDen clones projects into (${projectsDir}).`,
    );

  const roots = guard.roots ?? defaultRoots(folder);
  for (const kept of roots.keep) {
    if (within(folder, resolve(kept)))
      unsafe(`The folder is or contains a protected location (${kept}).`);
  }
  // A project under the OS temp folder is ordinary even where temp sits under /var (macOS).
  const inTemp = within(tmpdir(), folder);
  for (const system of roots.system) {
    const resolved = resolve(system);
    if (within(folder, resolved) || (!inTemp && within(resolved, folder)))
      unsafe(`The folder is inside, or contains, a protected system location (${system}).`);
  }
  for (const other of guard.otherProjectPaths) {
    const resolved = resolve(other);
    if (within(folder, resolved) || within(resolved, folder))
      unsafe(`The folder overlaps another project (${other}).`);
  }
  return folder;
}

/**
 * Check the whole tree before deleting anything: every real folder stays on this filesystem
 * (a mount point inside would be emptied with its parent) and nothing is a special file.
 * Links are leaves here: they are unlinked later, never followed.
 */
function preflight(folder: string): void {
  const device = lstatSync(folder).dev;
  const pending = [folder];
  while (pending.length > 0) {
    const dir = pending.pop() as string;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      throw conflict(
        `The project folder changed while checking it: ${dir}`,
        "project_folder_changed",
      );
    }
    for (const name of entries) {
      const entryPath = join(dir, name);
      let entry: ReturnType<typeof lstatSync>;
      try {
        entry = lstatSync(entryPath);
      } catch {
        throw conflict(
          `The project folder changed while checking it: ${entryPath}`,
          "project_folder_changed",
        );
      }
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.dev !== device)
          unsafe(`The folder contains another filesystem mounted at ${entryPath}.`);
        pending.push(entryPath);
      } else if (!entry.isFile()) {
        unsafe(`The folder contains a special file that won't be deleted: ${entryPath}.`);
      }
    }
  }
}

/**
 * Remove `folder` entry by entry, never following a link (a symlink or junction is unlinked,
 * its target untouched). Failures don't stop the rest: what remains is reported, so a partial
 * deletion is never mistaken for a complete one.
 */
function remove(folder: string): DeleteFolderResult {
  let removed = 0;
  const failed: DeleteFailure[] = [];
  const fail = (path: string, error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    // Gone between the check and now is not a failure.
    if (code !== "ENOENT") failed.push({ path, message: details(error) });
  };
  const visit = (path: string): void => {
    let entry: ReturnType<typeof lstatSync>;
    try {
      entry = lstatSync(path);
    } catch (error) {
      fail(path, error);
      return;
    }
    // A link is the only thing removed: never what it points at.
    if (entry.isSymbolicLink()) {
      try {
        unlinkSync(path);
        removed += 1;
      } catch (error) {
        // Windows may need RemoveDirectory for a directory link; that removes the link too.
        try {
          rmdirSync(path);
          removed += 1;
        } catch {
          fail(path, error);
        }
      }
      return;
    }
    if (entry.isDirectory()) {
      let names: string[];
      try {
        names = readdirSync(path);
      } catch (error) {
        fail(path, error);
        return;
      }
      for (const name of names) visit(join(path, name));
      try {
        if (readdirSync(path).length > 0) return; // the children's failures are recorded
        rmdirSync(path);
        removed += 1;
      } catch (error) {
        fail(path, error);
      }
      return;
    }
    try {
      unlinkSync(path);
      removed += 1;
    } catch (error) {
      fail(path, error);
    }
  };
  visit(folder);
  return { removed, failed };
}

/**
 * Permanently delete one registered project root and its contents (#182). The caller passes a
 * path it took from the project row, never from a request, and has already checked that no
 * session of the project is active. Refuses a linked root, a drive root, CodeDen's data folder
 * (or anything inside it), the clone directory, home/temp/cwd and the OS folders, and any path
 * overlapping another registered project. A link inside the tree is unlinked, never followed.
 */
export function deleteProjectFolder(path: string, guard: ProjectFolderGuard): DeleteFolderResult {
  const folder = checkedRoot(path, guard);
  preflight(folder);
  return remove(folder);
}
