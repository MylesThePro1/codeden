import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { GroupSkillName, type SharedSkillFile } from "@codeden/contracts";
import { gitText } from "../git/exec";

/**
 * The runner's copies of a project group's skills (#199): native `<skill dir>/<name>/SKILL.md`
 * folders in a session's workspace, written before the provider starts.
 *
 * A copy is hidden from git (its own `.gitignore` of `*`) and marked with the hash of what was
 * written, so git, checkpoints, diffs and pull requests never see it, and the runner only ever
 * replaces or removes a folder that is still exactly its own. A folder of the same name the
 * project has itself wins and is left alone; a folder that leads outside the workspace (a link)
 * is never written through.
 */

/** Marker file in a shared skill folder: the hash of the `SKILL.md` written with it. */
export const SHARED_SKILL_MARKER = ".codeden-shared-skill";
const SKILL_FILE = "SKILL.md";
const GITIGNORE = ".gitignore";
/** The only files a folder the runner wrote may hold. */
const OWN_FILES = new Set([SKILL_FILE, GITIGNORE, SHARED_SKILL_MARKER]);

/** What a sync did, per skill folder name (the runner logs it). */
export interface SharedSkillsSync {
  written: string[];
  /** The workspace has a skill of that name of its own: the project's wins. */
  skipped: string[];
  removed: string[];
  /** Skill folders that lead outside the workspace or are links: left alone. */
  blocked: string[];
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

const lstat = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

const isFile = (path: string) => lstat(path)?.isFile() ?? false;

/** The real path of `path`, or of its nearest existing ancestor, stays inside `cwd`. */
function insideWorkspace(cwd: string, path: string): boolean {
  let existing = path;
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  const rel = relative(realpathSync(cwd), realpathSync(existing));
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * A folder the runner wrote and that is still as it left it: a real directory holding only its
 * three files, none tracked by git, with a `SKILL.md` matching the marker's hash.
 */
function isOurs(folder: string, tracked: (folder: string) => boolean): boolean {
  if (!lstat(folder)?.isDirectory() || tracked(folder)) return false;
  const marker = join(folder, SHARED_SKILL_MARKER);
  const skill = join(folder, SKILL_FILE);
  if (!isFile(marker) || !isFile(skill)) return false;
  if (!readdirSync(folder).every((name) => OWN_FILES.has(name))) return false;
  return readFileSync(marker, "utf8").trim() === hash(readFileSync(skill, "utf8"));
}

/** Tells whether a folder under `root` holds a file git tracks (the project's committed skills). */
async function trackedIn(cwd: string, root: string): Promise<(folder: string) => boolean> {
  let listed: string[] = [];
  try {
    const out = await gitText(cwd, ["ls-files", "--full-name", "-z", "--", root]);
    const top = (await gitText(cwd, ["rev-parse", "--show-toplevel"])).trim();
    listed = out
      .split("\0")
      .filter(Boolean)
      .map((p) => join(top, p));
  } catch {
    // Not a git checkout: nothing is tracked.
  }
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  const files = listed.map(real);
  return (folder) => {
    const prefix = `${real(folder)}/`;
    return files.some((f) => f.replaceAll("\\", "/").startsWith(prefix.replaceAll("\\", "/")));
  };
}

/** Write a file, replacing a link or anything else at the path instead of writing through it. */
function writeOwn(path: string, text: string): void {
  rmSync(path, { recursive: true, force: true });
  writeFileSync(path, text, "utf8");
}

/**
 * Bring a workspace's shared skills in line with `skills`, in each of the provider's skill
 * folders (`ProviderCapabilities.skillDirs`, relative to `cwd`): write what is new, keep what
 * the project has of that name, and remove the runner's copies that are no longer listed (a
 * project that left its group loses them on the next open).
 */
export async function syncSharedSkills(
  cwd: string,
  dirs: readonly string[],
  skills: readonly SharedSkillFile[],
): Promise<SharedSkillsSync> {
  const result: SharedSkillsSync = { written: [], skipped: [], removed: [], blocked: [] };
  const wanted = new Map(
    skills.filter((s) => GroupSkillName.safeParse(s.name).success).map((s) => [s.name, s]),
  );
  for (const dir of dirs) {
    const root = join(cwd, dir);
    const rootStat = lstat(root);
    if ((rootStat && !rootStat.isDirectory()) || !insideWorkspace(cwd, root)) {
      if (rootStat || wanted.size > 0) result.blocked.push(dir);
      continue;
    }
    const tracked = await trackedIn(cwd, root);
    if (rootStat) {
      for (const name of readdirSync(root)) {
        const folder = join(root, name);
        if (!wanted.has(name) && isOurs(folder, tracked)) {
          rmSync(folder, { recursive: true, force: true });
          result.removed.push(name);
        }
      }
    }
    for (const skill of wanted.values()) {
      const folder = join(root, skill.name);
      if (lstat(folder) && !isOurs(folder, tracked)) {
        // The project's own skill of that name (or something else): never overwrite it.
        result.skipped.push(skill.name);
        continue;
      }
      mkdirSync(folder, { recursive: true });
      writeOwn(join(folder, GITIGNORE), "*\n");
      writeOwn(join(folder, SKILL_FILE), skill.content);
      writeOwn(join(folder, SHARED_SKILL_MARKER), `${hash(skill.content)}\n`);
      result.written.push(skill.name);
    }
  }
  return result;
}
