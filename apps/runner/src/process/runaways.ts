import { homedir } from "node:os";
import { basename, relative, resolve } from "node:path";
import type { Usage } from "./job";

const MINUTE = 60_000;
/** Search tools: one that takes this long is reading the whole disk. */
const SEARCHES = new Set(["find", "grep", "egrep", "fgrep", "rg", "fd", "ls", "du", "tree"]);
const SEARCH_MS = 10 * MINUTE;
/**
 * A search whose root lies outside the workspace gets this long before the runner ends it and
 * tells the agent (#638). Inside the workspace a search may be slow and still be wanted.
 */
export const OUTSIDE_SEARCH_MS = 2 * MINUTE;
/** Anything else is stuck when it is this old and has kept a core at least half busy throughout. */
const STUCK_MS = 60 * MINUTE;
const BUSY_SHARE = 0.5;

/**
 * Whether a program an agent started has clearly run away, so that ending it can't lose anything.
 * Java isn't judged: build daemons serve many builds, live for hours and end by themselves. Nor is
 * the agent's own program (`own`).
 */
export function isRunaway(usage: Usage, own: ReadonlySet<string>, now = Date.now()): boolean {
  const age = now - usage.startedAt;
  if (own.has(usage.name) || /^javaw?$/.test(usage.name)) return false;
  if (SEARCHES.has(usage.name)) return age > SEARCH_MS;
  return age > STUCK_MS && usage.cpuMs > age * BUSY_SHARE;
}

/** A command line split into words: quotes group, backslashes stay (Windows paths). */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  let word = "";
  let has = false;
  let quote: '"' | "'" | null = null;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) out.push(word);
      word = "";
      has = false;
    } else {
      word += ch;
      has = true;
    }
  }
  if (has) out.push(word);
  return out;
}

/** A program's name as the process table names it: lower case, no folder or extension. */
function programOf(token: string | undefined): string {
  if (!token) return "";
  const base = basename(token.replaceAll("\\", "/")).toLowerCase();
  return base.replace(/\.(exe|cmd|bat|com)$/, "");
}

/** The command text inside a shell wrapper (`cmd /c`, `sh -c`, `powershell -Command`). */
function unwrap(argv: string[]): string | null {
  const program = programOf(argv[0]);
  const args = argv.slice(1);
  if (program === "cmd") {
    const i = args.findIndex((a) => /^\/[cCkK]$/.test(a));
    return i >= 0 && i + 1 < args.length ? args.slice(i + 1).join(" ") : null;
  }
  if (["sh", "bash", "zsh", "dash", "ash", "ksh"].includes(program)) {
    const i = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    return i >= 0 && i + 1 < args.length ? (args[i + 1] as string) : null;
  }
  if (program === "powershell" || program === "pwsh") {
    const i = args.findIndex((a) => /^-(c|command)$/i.test(a));
    return i >= 0 && i + 1 < args.length ? args.slice(i + 1).join(" ") : null;
  }
  return null;
}

interface ToolSpec {
  /** Short options that take a value (the rest of their cluster, or the next word). */
  shortValues: string;
  /** Long options (`--name`) that take a value (with `=`, or the next word). */
  longValues: readonly string[];
  /** Options that supply the pattern themselves, so no positional pattern is expected. */
  patternOptions?: readonly string[];
}

const GREP_LONG = [
  "regexp",
  "file",
  "max-count",
  "after-context",
  "before-context",
  "context",
  "include",
  "exclude",
  "exclude-dir",
  "exclude-from",
  "label",
  "binary-files",
  "devices",
  "directories",
  "group-separator",
  "color",
  "colour",
];
const GREP: ToolSpec = {
  shortValues: "efmABCdD",
  longValues: GREP_LONG,
  patternOptions: ["e", "f", "regexp", "file"],
};
const RG: ToolSpec = {
  shortValues: "efgtTABCmjdrEM",
  longValues: [
    "regexp",
    "file",
    "glob",
    "iglob",
    "type",
    "type-not",
    "type-add",
    "type-clear",
    "max-count",
    "max-depth",
    "max-filesize",
    "max-columns",
    "replace",
    "context",
    "after-context",
    "before-context",
    "threads",
    "sort",
    "sortr",
    "encoding",
    "engine",
    "color",
    "colors",
    "path-separator",
    "pre",
    "pre-glob",
    "ignore-file",
  ],
  patternOptions: ["e", "f", "regexp", "file", "files", "type-list"],
};
const TOOLS: Record<string, ToolSpec> = {
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  rg: RG,
  fd: {
    shortValues: "teExXd",
    longValues: [
      "type",
      "extension",
      "exclude",
      "exec",
      "exec-batch",
      "batch-size",
      "max-depth",
      "min-depth",
      "size",
      "changed-within",
      "changed-before",
      "ignore-file",
      "base-directory",
      "search-path",
      "color",
      "format",
      "owner",
    ],
    // fd's first positional is its pattern, then come the starting paths.
    patternOptions: [],
  },
  ls: {
    shortValues: "IwT",
    longValues: [
      "ignore",
      "hide",
      "block-size",
      "format",
      "sort",
      "time",
      "time-style",
      "quoting-style",
      "indicator-style",
      "tabsize",
      "width",
    ],
  },
  du: {
    shortValues: "dXBt",
    longValues: ["max-depth", "block-size", "threshold", "exclude", "exclude-from", "time-style"],
  },
  tree: {
    shortValues: "LIPoHT",
    longValues: [
      "filelimit",
      "exclude",
      "include",
      "pattern",
      "timefmt",
      "charset",
      "sort",
      "maxdepth",
    ],
  },
};

/** A filesystem search found in a command line, with the path arguments as written. */
export interface SearchCommand {
  /** The search program (lower case, no folder or extension). */
  program: string;
  /** Path arguments as written; empty when the tool defaults to the current folder. */
  roots: string[];
}

/**
 * The search a command line runs, also through a shell wrapper (`sh -c`, `cmd /c`,
 * `powershell -Command`); `null` when it runs none of the search tools. Relative roots are
 * left as written: the caller resolves them against the process's folder.
 */
export function parseSearch(line: string, depth = 0): SearchCommand | null {
  if (depth > 3) return null;
  const argv = splitCommand(line);
  if (argv.length === 0) return null;
  const program = programOf(argv[0]);
  if (!SEARCHES.has(program)) {
    const inner = unwrap(argv);
    return inner ? parseSearch(inner, depth + 1) : null;
  }
  const args = argv.slice(1);
  if (program === "find") {
    // Everything before the first expression (`-name`, `!`, `(` ...) is a starting path.
    const roots: string[] = [];
    for (const arg of args) {
      if (/^[-!(,)]/.test(arg)) break;
      roots.push(arg);
    }
    return { program, roots };
  }
  const spec = TOOLS[program];
  if (!spec) return null;
  const positionals: string[] = [];
  let havePattern = spec.patternOptions === undefined;
  let optionsEnded = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (!optionsEnded && arg === "--") {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && arg.startsWith("--") && arg.length > 2) {
      const eq = arg.indexOf("=");
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (eq < 0 && spec.longValues.includes(name)) i++;
      if (spec.patternOptions?.includes(name)) havePattern = true;
      continue;
    }
    if (!optionsEnded && arg.startsWith("-") && arg.length > 1 && arg !== "-") {
      const cluster = arg.slice(1);
      for (let k = 0; k < cluster.length; k++) {
        const ch = cluster[k] as string;
        if (!spec.shortValues.includes(ch)) continue;
        if (k === cluster.length - 1) i++;
        if (spec.patternOptions?.includes(ch)) havePattern = true;
        break;
      }
      continue;
    }
    positionals.push(arg);
  }
  // With a positional pattern, the first positional is that pattern; the rest are roots.
  return { program, roots: havePattern ? positionals : positionals.slice(1) };
}

/** A Windows (Git Bash / MSYS) drive path `/c/Users` as `C:/Users`; other paths as they are. */
function nativePath(root: string): string {
  if (process.platform !== "win32") return root;
  const msys = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(root);
  if (!msys) return root;
  const drive = (msys[1] as string).toUpperCase();
  const rest = msys[2] ?? "";
  return rest ? `${drive}:/${rest}` : `${drive}:/`;
}

/** `root` as written, resolved against `cwd` (with `~` the user's home). */
export function resolveSearchRoot(root: string, cwd: string): string {
  if (root === "~" || root.startsWith("~/") || root.startsWith("~\\")) {
    return root.length <= 2 ? resolve(homedir()) : resolve(homedir(), root.slice(2));
  }
  return resolve(cwd, nativePath(root));
}

/** True when `path` is `dir` itself or below it. */
function within(dir: string, path: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !/^[a-zA-Z]:/.test(rel));
}

/** A long-running search with its root outside the workspace, and how long it has run. */
export interface OutsideSearch {
  /** The root that lies outside the workspace, resolved. */
  root: string;
  /** Whole minutes it has run. */
  minutes: number;
}

/**
 * The outside search a process runs, when it has run past `OUTSIDE_SEARCH_MS`: one of the
 * search tools whose starting path lies outside `workspace` (#638). `cwd` is where the
 * process runs, when known; without it, relative roots are taken against the workspace.
 */
export function outsideSearch(
  usage: Usage,
  commandLine: string | null | undefined,
  cwd: string,
  workspace: string,
  now = Date.now(),
): OutsideSearch | null {
  if (!commandLine) return null;
  const age = now - usage.startedAt;
  if (age <= OUTSIDE_SEARCH_MS) return null;
  const search = parseSearch(commandLine);
  if (!search) return null;
  const roots = search.roots.length > 0 ? search.roots : ["."];
  for (const root of roots) {
    const resolved = resolveSearchRoot(root, cwd);
    if (!within(workspace, resolved)) {
      return { root: resolved, minutes: Math.round(age / MINUTE) };
    }
  }
  return null;
}
