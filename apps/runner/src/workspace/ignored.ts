import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { matchesGlob, type ProjectCleanup } from "@codeden/contracts";
import { CommandError } from "../errors";
import { git, gitText, splitNul } from "../git/exec";

/**
 * Directory names whose contents are regenerable build or cache output, at any depth: a whole
 * ignored directory with one of these names is disposable without a project declaration.
 * Names that could also hold a person's data (`bin`, `out`, `env`, `vendor`) are not here: a
 * project that means them declares them under `cleanup.disposable`.
 */
export const KNOWN_BUILD_DIRS: ReadonlySet<string> = new Set([
  // dependencies
  "node_modules",
  ".pnpm",
  ".yarn",
  ".pnp",
  // JavaScript / TypeScript output and caches
  "dist",
  "build",
  "coverage",
  ".cache",
  ".next",
  ".open-next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".turbo",
  ".vite",
  ".parcel-cache",
  ".webpack",
  ".output",
  ".vercel",
  ".netlify",
  // JVM / Kotlin / Android
  "target",
  ".gradle",
  ".kotlin",
  // Python
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nox",
  ".hypothesis",
  "htmlcov",
  // Rust / Haskell / Dart / .NET
  "dist-newstyle",
  ".stack-work",
  ".dart_tool",
  "obj",
  // Terraform and serverless
  ".terraform",
  ".serverless",
  ".aws-sam",
  // Workers, staging and packaged releases
  ".wrangler",
  ".codeden-dev",
  ".stage",
  "release",
  "dist-worker",
  // Test reports and output
  "playwright-report",
  "test-results",
  // More build tools and caches
  ".nx",
  ".angular",
  ".sass-cache",
  ".rollup.cache",
  ".jest",
  ".nyc_output",
  ".ipynb_checkpoints",
  ".pytype",
  ".pyre",
  ".godot",
  "_build",
  "CMakeFiles",
  "autom4te.cache",
  "storybook-static",
]);

/** Ignored file names that are always regenerable (a compiled, logged or cached artifact). */
const KNOWN_CACHE_FILE =
  /(?:\.(?:pyc|pyo|class|o|obj|tsbuildinfo|eslintcache|log)|\.egg-info)$|^(?:\.DS_Store|Thumbs\.db|next-env\.d\.ts)$/i;

/** Lockfiles the JavaScript package managers write from `package.json`. */
const JS_LOCKFILES = ["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"];

/**
 * An ignored lockfile next to a tracked one of another package manager: the project locks its
 * dependencies with the tracked one, and an install with the other tool writes this one again.
 * Without a tracked one beside it, it may be the only record of the versions in use.
 */
function strayLockfile(entry: string, tracked: ReadonlySet<string>): boolean {
  const at = entry.lastIndexOf("/") + 1;
  return (
    JS_LOCKFILES.includes(entry.slice(at)) &&
    JS_LOCKFILES.some((name) => tracked.has(entry.slice(0, at) + name))
  );
}

/** Larger files are never compared, so they count as possibly the only copy. */
const COPY_LIMIT = 16 * 1024 * 1024;

/**
 * One git-ignored entry, a file or a whole directory (trailing `/`). Only a whole ignored
 * folder named like build output is regenerable output: an ignored file inside a folder git
 * also tracks (`build/local.json` next to tracked build scripts) may be the only copy, however
 * its parent is named.
 */
function known(entry: string): boolean {
  const path = entry.replace(/\/$/, "");
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (entry.endsWith("/") && KNOWN_BUILD_DIRS.has(name)) return true;
  return KNOWN_CACHE_FILE.test(name);
}

/** The main checkout of the repository `cwd` belongs to; null for a bare repository. */
async function mainCheckout(cwd: string): Promise<string | null> {
  const first = (await gitText(cwd, ["worktree", "list", "--porcelain"]))
    .split(/\r?\n\r?\n/)[0]
    ?.split(/\r?\n/);
  if (!first?.[0]?.startsWith("worktree ") || first.includes("bare")) return null;
  const main = first[0].slice("worktree ".length);
  const [a, b] = await Promise.all([realpath(main), realpath(cwd)]).catch(() => [null, null]);
  return a && b && a !== b ? main : null;
}

async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([stat(a), stat(b)]).catch(() => [null, null]);
  if (!x?.isFile() || !y?.isFile() || x.size !== y.size || x.size > COPY_LIMIT) return false;
  const [p, q] = await Promise.all([readFile(a), readFile(b)]);
  return p.equals(q);
}

/**
 * A disposable glob as it is matched: relative, forward slashes, no `..` and no root. The
 * contract already refuses anything else, and this refuses it again at the point of use, so a
 * config that reached the runner another way still can't name a path outside the worktree.
 */
export function disposablePattern(pattern: string): string {
  const path = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const outside =
    !path ||
    path.startsWith("/") ||
    /^[a-z][a-z0-9+.-]*:/i.test(path) ||
    path.split("/").includes("..");
  if (outside)
    throw new CommandError(
      "workspace_protected",
      `cleanup.disposable "${pattern}" must be a relative path inside the worktree`,
    );
  return path;
}

/**
 * Whether an ignored entry matches a disposable glob. Git lists a wholly ignored directory as
 * one entry with a trailing slash (`cache/`), so a pattern for its contents (`cache/**`) also
 * matches the directory itself: everything in it is what the pattern declares disposable.
 */
export function disposable(entry: string, patterns: readonly string[]): boolean {
  const path = entry.replace(/\/$/, "");
  const directory = entry.endsWith("/");
  return patterns.some((pattern) => {
    const raw = disposablePattern(pattern);
    const glob = raw.endsWith("/") ? `${raw}**` : raw;
    if (matchesGlob(path, glob)) return true;
    // A child is tested, not the bare name: `cache` alone would match at any depth, so
    // `cache/**` would also excuse `src/data/cache/`.
    return directory && glob.endsWith("/**") && matchesGlob(`${path}/_`, glob);
  });
}

export interface IgnoredFiles {
  /** Regenerable build or cache output (dependencies, compiled files, caches). */
  known: string[];
  /**
   * Matched by a project `cleanup.disposable` glob, or byte-identical to the file at the same
   * path in the main checkout (such as an `.env` a setup command copied in).
   */
  disposable: string[];
  /** Neither: the removal keeps the worktree (unless teardown is declared), naming them. */
  unknown: string[];
}

/**
 * Classify the ignored files of a checkout (`git ls-files --others --ignored`), never a tracked
 * file: git does not list tracked files as other, whatever `.gitignore` says, and a path git
 * tracks is dropped even if it somehow appears. Disposable globs are matched only against
 * entries inside `cwd`, so they can name nothing outside the worktree. An ignored file
 * byte-identical to the main checkout's is a copy, not the only one.
 */
export async function classifyIgnored(
  cwd: string,
  patterns: readonly string[],
): Promise<IgnoredFiles> {
  // Refuse an outside pattern even when nothing is ignored, not only when one is matched.
  for (const pattern of patterns) disposablePattern(pattern);
  const out = (
    await git(cwd, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "--no-empty-directory",
    ])
  ).stdout;
  const entries = splitNul(out).filter(Boolean);
  if (entries.length === 0) return { known: [], disposable: [], unknown: [] };
  const tracked = new Set(splitNul((await git(cwd, ["ls-files", "-z"])).stdout));
  const main = await mainCheckout(cwd);
  const result: IgnoredFiles = { known: [], disposable: [], unknown: [] };
  for (const entry of entries) {
    if (tracked.has(entry)) continue;
    if (known(entry) || strayLockfile(entry, tracked)) result.known.push(entry);
    else if (disposable(entry, patterns)) result.disposable.push(entry);
    else if (main && !entry.endsWith("/") && (await sameFile(join(cwd, entry), join(main, entry))))
      result.disposable.push(entry);
    else result.unknown.push(entry);
  }
  return result;
}

/** The project's declared cleanup for a checkout, empty when it has no config. */
export function cleanupOf(config: { cleanup?: ProjectCleanup } | null): ProjectCleanup {
  return config?.cleanup ?? { teardown: [], disposable: [] };
}
