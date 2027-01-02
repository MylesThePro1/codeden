import {
  CODEDEN_CREDENTIAL_FILES,
  CODEDEN_MCP_CONFIG_DIR,
  INVALID_COPY_SUFFIX,
} from "@codeden/contracts";
import { PRIVATE_MCP_CONFIG_NAME, PRIVATE_MCP_FOLDER_PREFIX } from "../util/private-mcp-config";
import type { RiskAssessment } from "./assessment";
import {
  homeOf,
  isInside,
  isWin,
  type PathContext,
  pathApi,
  providerPath,
  resolveAgainst,
  samePath,
} from "./paths";
import { providerLoginFolders, touchesProviderLogin } from "./provider-logins";
import {
  WILDCARD,
  wildcardMatchesNumbered,
  wildcardMatchesSessionFile,
  wildcardPattern,
  wildcardReaches,
} from "./wildcard";

export { wildcardPattern } from "./wildcard";

/**
 * CodeDen's own home (§15, #320). Its credential files are the install token, the runner lock
 * and the remote access store, the copies CodeDen keeps of one it found damaged
 * (`<file>.invalid-<timestamp>`, with the same secrets in it), and every file in the sessions'
 * private MCP config folder (`CODEDEN_MCP_CONFIG_DIR`, each session's MCP bearer token): an
 * agent holding the install token or the runner's token could drive CodeDen itself and approve
 * its own requests, and one holding another session's MCP token could call CodeDen as that
 * session's role. The rest
 * of the home holds the database (other sessions' transcripts, inbox items, MCP token hashes),
 * settings, logs, backups and other sessions' worktrees. Touching anything there asks at every
 * level, Full included — the database (with its `-wal`, `-shm` and `.owner` files), `logs/`,
 * `settings.json`, `backups/`, `orchestrator/`, `runner/` and `server.json` included — and is
 * refused for read-only sessions (§11.2); agents get CodeDen state through its MCP tools. The
 * one allowance is a read (and ordinary work) in another session's worktree under `<home>/wt/`
 * at Full (#50), and even that is withdrawn when the session's model may train
 * (`ctx.modelMayTrain`, #10, #94). The exceptions are the session's own folders under the home: its
 * worktree in `<home>/wt/` (the orchestrator's folder), and, for reading only, its artifacts
 * folder `<home>/artifacts/<session id>` (`SessionOptions.artifactsDir`, `forReading`), so it can
 * look at its own screenshots (#338). The data directory comes from the session
 * (`SessionOptions.codedenHome`); without it, this rule is off.
 */

/** A risky verdict on CodeDen's own home or credentials, which every level asks about. */
export function credentialsRisk(reason: string): RiskAssessment {
  return { risky: true, action: "secrets", reason, codeden: true };
}

/** The credential files in the session's CodeDen home, as absolute paths (none without one). */
export function codedenCredentialFiles(ctx: PathContext): string[] {
  const home = ctx.codedenHome;
  if (!home) return [];
  const p = pathApi(ctx);
  return CODEDEN_CREDENTIAL_FILES.map((file) => p.join(home, file));
}

/**
 * Where copies of the credential files go, as absolute paths: `<file>.invalid-`, followed on
 * disk by a timestamp. A path next to the file whose name starts so is guarded like the file,
 * and so is a wildcard or a search's name filter that matches the start and some number.
 */
export function codedenCredentialCopies(ctx: PathContext): string[] {
  return codedenCredentialFiles(ctx).map((file) => `${file}${INVALID_COPY_SUFFIX}`);
}

/**
 * Folders whose every file is a credential, as absolute paths (none without a home): the
 * sessions' private MCP configs, one folder per session inside.
 */
export function codedenSecretFolders(ctx: PathContext): string[] {
  const home = ctx.codedenHome;
  if (!home) return [];
  return [pathApi(ctx).join(home, CODEDEN_MCP_CONFIG_DIR)];
}

/** The credential files, then the folders that hold them. */
function guardedPaths(ctx: PathContext): string[] {
  const files = codedenCredentialFiles(ctx);
  const p = pathApi(ctx);
  return [
    ...files,
    ...new Set([...files.map((file) => p.dirname(file)), ...codedenSecretFolders(ctx)]),
  ];
}

/** True when `abs` (an absolute path, no wildcards) is a copy of a credential file. */
function isCredentialCopy(abs: string, ctx: PathContext): boolean {
  const p = pathApi(ctx);
  const fold = (name: string) => (isWin(ctx) ? name.toLowerCase() : name);
  return codedenCredentialCopies(ctx).some(
    (copy) =>
      fold(p.basename(abs)).startsWith(fold(p.basename(copy))) &&
      sameLike(p.dirname(abs), p.dirname(copy), ctx),
  );
}

/** `/`-separated, for wildcard matching; Windows paths match in any case. */
export function slashes(value: string, ctx: PathContext): string {
  return isWin(ctx) ? value.replace(/\\/g, "/") : value;
}

/**
 * Variables left in a resolved path (`$f`, `${f}`, `$env:F`, `${env:F}`, `%F%`) could be any name,
 * so they match like `*`. `$CODEDEN_HOME`, `$HOME` and the temp variables at the start resolve
 * first.
 */
const PATH_VARIABLE = /\$\{(?:env:)?\w+\}|\$env:\w+|\$\w+|%\w+%/gi;

/**
 * How many leading characters of `abs` are CodeDen's home or a folder above it, at a folder
 * boundary. That part comes from the session (`$CODEDEN_HOME`, `~`, the working directory), so it
 * is always literal: `[`, `*`, `?` or `$` in the home's own path (`CodeDen [dev]`) are never a
 * pattern. Compared like `samePath`, in any case on Windows.
 */
function literalPrefix(abs: string, ctx: PathContext): number {
  const home = ctx.codedenHome;
  if (!home) return 0;
  const p = pathApi(ctx);
  const value = slashes(abs, ctx);
  const fold = (s: string) => (isWin(ctx) ? s.toLowerCase() : s);
  for (let dir = p.resolve(home); ; dir = p.dirname(dir)) {
    const prefix = slashes(dir, ctx).replace(/\/$/, "");
    const n = prefix.length;
    const atBoundary = value.length === n || value[n] === "/";
    if (n > 0 && atBoundary && fold(value.slice(0, n)) === fold(prefix)) return n;
    if (p.dirname(dir) === dir) return 0;
  }
}

/** `target` as an absolute path, the unknown variables it adds as wildcards. */
export function resolvePattern(target: string, ctx: PathContext): string {
  const abs = resolveAgainst(target, ctx);
  const literal = literalPrefix(abs, ctx);
  return abs.slice(0, literal) + abs.slice(literal).replace(PATH_VARIABLE, "*");
}

/**
 * The wildcards in `abs` (from `resolvePattern`) as a regular expression over `/`-separated
 * paths, or undefined when it has none (or is malformed). Only the agent's part can be a pattern:
 * CodeDen's home, and the folders above it, match literally (`literalPrefix`).
 */
export function agentPattern(abs: string, ctx: PathContext): RegExp | undefined {
  const value = slashes(abs, ctx);
  const literal = literalPrefix(abs, ctx);
  if (!WILDCARD.test(value.slice(literal))) return undefined;
  return wildcardPattern(value, isWin(ctx), literal);
}

/**
 * True when `target` reaches one of CodeDen's credential files: the file itself or a copy of
 * it, a folder that holds one (`<home>`, `<home>/runner`, `<home>/runner/mcp`: copying or
 * searching it reads them), anything in a secret folder (`codedenSecretFolders`), or a wildcard
 * that matches any of them. `~`, `$HOME`, `$CODEDEN_HOME` (and its PowerShell and cmd forms) and
 * relative paths resolve as in the shell. The home itself is always compared literally.
 */
/**
 * `abs` as Win32 resolves it before comparing credential files (#70 review): trailing dots
 * and spaces come off each component, and an NTFS stream (`runner.json::$DATA`,
 * `runner.json:stream`) names the file itself. The drive component and `.`/`..` are kept.
 */
function winAliases(abs: string, ctx: PathContext): string {
  if (!isWin(ctx)) return abs;
  const p = pathApi(ctx);
  const parts = abs
    .split(/[\\/]+/)
    .map((part, i) =>
      i === 0 && /^[a-z]:$/i.test(part)
        ? part
        : part === "." || part === ".."
          ? part
          : part.replace(/[. ]+$/, ""),
    );
  const joined = p.join(...parts.filter((part) => part !== ""));
  const base = p.basename(joined);
  const stream = base.indexOf(":");
  return stream < 0 ? joined : p.join(p.dirname(joined), base.slice(0, stream));
}

/** True when `abs` is the 8.3 short name (`RUNNER~1.JSO`, `INSTAL~1`) of guarded `file`. */
function matchesShortName(abs: string, file: string, ctx: PathContext): boolean {
  if (!isWin(ctx)) return false;
  const p = pathApi(ctx);
  if (!samePath(p.dirname(abs), p.dirname(file), ctx)) return false;
  const base = p.basename(abs).toUpperCase();
  const match = /^([A-Z0-9]{1,8})~[0-9]+(?:\.([A-Z0-9]{1,4}))?$/.exec(base);
  if (!match?.[1]) return false;
  const fold = (s: string) => s.replace(/[^A-Z0-9]/gi, "").toUpperCase();
  const stem = fold(p.basename(file).replace(/\.[^.]*$/, ""));
  const ext = fold(p.extname(file));
  return stem.startsWith(match[1]) && (match[2] ? ext.startsWith(match[2]) : ext === "");
}

/** An NTFS 8.3 short name (`CODEDE~1`, `RUNNER~1.JSO`). */
const SHORT_NAME = /^([A-Z0-9]{1,8})~[0-9]+(?:\.([A-Z0-9]{1,4}))?$/;

/**
 * True when one path segment `actual` names the same folder or file as `expected` on Windows:
 * the same name in any case, with Win32's trailing dots and spaces off, or the 8.3 short name
 * of `expected` (`CODEDE~1` for `.codeden`, `INSTAL~1` for `install-token`). POSIX has no
 * short names, so only an exact segment matches there.
 */
function segmentIs(actual: string, expected: string, ctx: PathContext): boolean {
  if (!isWin(ctx)) return actual === expected;
  const clean = (s: string) => (s === "." || s === ".." ? s : s.replace(/[. ]+$/, ""));
  const a = clean(actual);
  const e = clean(expected);
  if (a.toLowerCase() === e.toLowerCase()) return true;
  // Either spelling may be the short one (a search root named `CODEDE~1` holds the long home).
  return shortOf(a, e) || shortOf(e, a);
}

/** True when `short` is the 8.3 short name of `long` (`CODEDE~1` of `.codeden`). */
function shortOf(short: string, long: string): boolean {
  const match = SHORT_NAME.exec(short.toUpperCase());
  if (!match?.[1]) return false;
  const dotfile = long.startsWith(".") && long.indexOf(".", 1) < 0;
  const dot = dotfile ? -1 : long.lastIndexOf(".");
  const stem = dot > 0 ? long.slice(0, dot) : long;
  const ext = dot > 0 ? long.slice(dot + 1) : "";
  const fold = (s: string) => s.replace(/[^A-Z0-9]/gi, "").toUpperCase();
  return (
    fold(stem).startsWith(match[1]) &&
    (match[2] ? fold(ext).startsWith(match[2]) : fold(ext) === "")
  );
}

/**
 * `abs` (already resolved) split into segments, an NTFS stream off the last one
 * (`codename.db::$DATA` is the file). Trailing dots and spaces are left for `segmentIs`,
 * which takes them off both sides.
 */
function segments(abs: string): string[] {
  const parts = abs.split(/[\\/]+/).filter((part) => part !== "");
  const last = parts.length - 1;
  if (last >= 0) {
    const part = parts[last] as string;
    if (!/^[a-z]:$/i.test(part) && part.includes(":")) parts[last] = part.split(":")[0] as string;
  }
  return parts;
}

/** `root` split into segments, resolved first only when it is not already absolute. */
function rootSegments(root: string, ctx: PathContext): string[] {
  const p = pathApi(ctx);
  return (p.isAbsolute(root) ? root : p.resolve(root))
    .split(/[\\/]+/)
    .filter((part) => part !== "");
}

/**
 * True when `target` is `root` or inside it, comparing segment by segment with Win32 aliases
 * and 8.3 short names taken as the names they stand for (`CODEDE~1\codeden.db` is inside the
 * home, `.codeden.\codeden.db` is the database). `isInside` on POSIX, where none of that
 * exists. A wildcard segment matches none of its root's segments, so a pattern from above the
 * root is decided by its fixed folder, as before.
 */
export function insideLike(target: string, root: string, ctx: PathContext): boolean {
  if (!isWin(ctx)) return isInside(target, root, ctx);
  // The common spelling first: only an alias or short name needs the segment walk.
  if (isInside(target, root, ctx)) return true;
  const parts = segments(target);
  const wanted = rootSegments(root, ctx);
  return (
    parts.length >= wanted.length &&
    wanted.every((seg, i) => segmentIs(parts[i] as string, seg, ctx))
  );
}

/** True when `target` and `root` name the same path, segment by segment (`insideLike`). */
export function sameLike(target: string, root: string, ctx: PathContext): boolean {
  if (!isWin(ctx)) return samePath(target, root, ctx);
  if (samePath(target, root, ctx)) return true;
  const parts = segments(target);
  const wanted = rootSegments(root, ctx);
  return (
    parts.length === wanted.length &&
    wanted.every((seg, i) => segmentIs(parts[i] as string, seg, ctx))
  );
}

/**
 * True when `target` is a literal path inside a credential folder (`<home>/runner`, its
 * `mcp`): listing or naming such a folder asks like a credential access (#70 review minor),
 * unlike the home itself, whose listing asks as a home access. Patterns are not folder paths:
 * `touchesCodedenCredentials` decides those by what they can match, as before.
 */
export function inCredentialFolder(target: string, ctx: PathContext): boolean {
  if (!ctx.codedenHome || !target.trim()) return false;
  const abs = resolvePattern(target, ctx);
  if (agentPattern(abs, ctx) !== undefined) return false;
  const aliased = winAliases(abs, ctx);
  return credentialFolders(ctx).some((folder) => insideLike(aliased, folder, ctx));
}

/** Folders holding credential files, below the home itself (`<home>/runner`, its `mcp`). */
function credentialFolders(ctx: PathContext): string[] {
  if (!ctx.codedenHome) return [];
  return guardedPaths(ctx).filter((folder) => !samePath(folder, ctx.codedenHome as string, ctx));
}

export function touchesCodedenCredentials(target: string, ctx: PathContext): boolean {
  if (!ctx.codedenHome || !target.trim()) return false;
  const abs = resolvePattern(target, ctx);
  // Win32 aliases of a credential file are the file: `runner.json.`, `runner.json::$DATA`,
  // `RUNNER~1.JSO`, `INSTAL~1` (#70 review), and anything under a credential folder is a
  // credential path whatever its name (below).
  const aliased = winAliases(abs, ctx);
  const guarded = guardedPaths(ctx);
  // `sameLike` also takes the short name of a folder in the path (`CODEDE~1\runner\…`, #94).
  if (guarded.some((p) => sameLike(aliased, p, ctx))) return true;
  if (codedenCredentialFiles(ctx).some((file) => matchesShortName(aliased, file, ctx))) {
    return true;
  }
  // Everything under a credential folder (`<home>/runner`, its `mcp`) is a credential path,
  // whatever its name (#70 review): the folder before any wildcard decides patterns, as a
  // literal path decides files. Other home folders keep their name/pattern matching (#320).
  const fixed = fixedFolder(abs, ctx) ?? aliased;
  if (credentialFolders(ctx).some((folder) => insideLike(fixed, folder, ctx))) return true;
  const folders = codedenSecretFolders(ctx);
  if (folders.some((folder) => insideLike(abs, folder, ctx))) return true;
  const pattern = agentPattern(abs, ctx);
  if (pattern === undefined) return isCredentialCopy(aliased, ctx);
  if (guarded.some((p) => pattern.test(slashes(p, ctx)))) return true;
  const glob = slashes(abs, ctx);
  const literal = literalPrefix(abs, ctx);
  const win = isWin(ctx);
  // A wildcard reaches a secret folder's files when it matches a session folder or file in it.
  const inFolder = (f: string) => {
    const start = `${slashes(f, ctx)}/${PRIVATE_MCP_FOLDER_PREFIX}`;
    return wildcardMatchesSessionFile(glob, start, PRIVATE_MCP_CONFIG_NAME, win, literal);
  };
  if (folders.some((f) => inFolder(f) === true)) return true;
  // Copies are numbered: a wildcard reaches them when it matches the start and some number.
  return codedenCredentialCopies(ctx).some(
    (copy) => wildcardMatchesNumbered(glob, slashes(copy, ctx), win, literal) === true,
  );
}

/**
 * The session's own folders inside CodeDen's home: its worktree (`<home>/wt/<project>/<id>`,
 * or the orchestrator's `<home>/orchestrator`) and extra roots there, and, for a call that only
 * reads (`forReading`), its artifacts folder. A working directory that is the home, or holds it,
 * opens nothing; an artifacts folder must lie below a folder of the home (`artifacts/<id>`), so
 * it can never open the home or a whole folder in it such as `artifacts` or `runner`.
 */
function ownFolders(ctx: PathContext): string[] {
  const home = ctx.codedenHome;
  if (!home) return [];
  const p = pathApi(ctx);
  // `sameLike`, not `samePath`: a root spelled as the home itself (`CODEDE~1`, `.codeden.`)
  // is the home, not a folder below it, so it opens nothing (#94 review).
  const below = (root: string) => insideLike(root, home, ctx) && !sameLike(root, home, ctx);
  const artifacts =
    ctx.reading && ctx.artifactsDir && below(p.dirname(p.resolve(ctx.artifactsDir)))
      ? [ctx.artifactsDir]
      : [];
  return [ctx.cwd, ...(ctx.extraRoots ?? [])].filter(below).concat(artifacts);
}

/**
 * `ctx` for a call that only reads (a file read, a listing, a search, a command on the read-only
 * allowlist): the session's own artifacts folder (`artifactsDir`) counts as one of its own
 * folders, so it may read its screenshots, as in its own worktree (#338). Writes, deletes, and
 * anything else in CodeDen's home are judged on `ctx` itself and still ask.
 */
export function forReading(ctx: PathContext): PathContext {
  return ctx.artifactsDir ? { ...ctx, reading: true } : ctx;
}

/**
 * The folder of `abs` (from `resolvePattern`) before its first wildcard, which holds every path
 * it matches; undefined when it has no wildcard.
 */
function fixedFolder(abs: string, ctx: PathContext): string | undefined {
  const value = slashes(abs, ctx);
  const literal = literalPrefix(abs, ctx);
  const at = value.slice(literal).search(WILDCARD);
  if (at < 0) return undefined;
  return value.slice(0, value.lastIndexOf("/", literal + at) + 1) || "/";
}

/**
 * True when `target` reaches into CodeDen's home outside the session's own folders: a path in
 * the home (the home itself included), or a wildcard that can match one (`~/.c*`,
 * `$CODEDEN_HOME/*`). A path or pattern inside the session's own worktree doesn't; one in
 * another session's worktree does. Resolved like `touchesCodedenCredentials`.
 */
export function touchesCodedenHome(target: string, ctx: PathContext): boolean {
  const home = ctx.codedenHome;
  if (!home || !target.trim()) return false;
  const abs = resolvePattern(target, ctx);
  const folder = fixedFolder(abs, ctx);
  const fixed = folder ?? abs;
  // `insideLike`: Win32 aliases and 8.3 short names of the home's own folders are the home
  // (`CODEDE~1\codeden.db`, `.codeden.\settings.json`, #94), and so is a session's own
  // worktree named that way.
  if (ownFolders(ctx).some((root) => insideLike(fixed, root, ctx))) return false;
  if (insideLike(fixed, home, ctx)) return true;
  if (folder === undefined) return false;
  const glob = slashes(abs, ctx);
  const homeGlob = slashes(pathApi(ctx).resolve(home), ctx);
  return wildcardReaches(glob, homeGlob, isWin(ctx), literalPrefix(abs, ctx)) !== false;
}

/**
 * A name in CodeDen's home that may hold a credential even when it isn't one of the guarded
 * files (`token`, `secrets.json`): such a read still asks at every level (#50).
 */
export function looksCredential(target: string, ctx: PathContext): boolean {
  // Win32 aliases of the name (`token.` trailing dot, `token.txt:stream` ADS) are the name.
  const named = pathApi(ctx)
    .basename(target.trim().replace(/^["']|["']$/g, ""))
    .replace(/[. ]+$/, "");
  const base = isWin(ctx) ? (named.split(":")[0] ?? named) : named;
  return /(?:^|[._-])(?:token|secret|credential|auth|password|passwd|key|private)s?(?:[._-]|$)/i.test(
    base,
  );
}

/** The worktrees folder in CodeDen's home (`homePaths.worktrees` on the server). */
const WORKTREES_DIR = "wt";

/** Every managed workspaces root: `<home>/wt` plus any configured folder (#172). */
export function worktreeRootsOf(ctx: PathContext): string[] {
  const home = ctx.codedenHome;
  if (!home) return [];
  const p = pathApi(ctx);
  const roots = [p.join(p.resolve(home), WORKTREES_DIR), ...(ctx.codedenWorktreeRoots ?? [])];
  return roots.filter((root, i) => !roots.slice(0, i).some((other) => samePath(other, root, ctx)));
}

/** The managed workspaces roots outside CodeDen's home: the configured folders (#172). */
export function configuredWorktreeRoots(ctx: PathContext): string[] {
  const home = ctx.codedenHome;
  return worktreeRootsOf(ctx).filter((root) => !home || !insideLike(root, home, ctx));
}

/** The session's own workspace folders wherever they live (may-train check). */
function ownWorkspaces(ctx: PathContext): string[] {
  const roots = worktreeRootsOf(ctx);
  const outside = [ctx.cwd, ...(ctx.extraRoots ?? [])]
    .filter((dir) => !ctx.codedenHome || !insideLike(dir, ctx.codedenHome, ctx))
    .filter((dir) => roots.some((root) => insideLike(dir, root, ctx)));
  return [...ownFolders(ctx), ...outside];
}

/**
 * True when `target` is one of the session's own workspace folders (#172): its worktree or
 * extra roots under any managed root, or, for a reading call, its artifacts folder. Uses
 * `insideLike`, so an 8.3 short name or Win32 alias of the folder still counts (#94).
 */
export function isOwnWorkspacePath(target: string, ctx: PathContext): boolean {
  return ownWorkspaces(ctx).some((own) => insideLike(target, own, ctx));
}

/**
 * True when `target` (or the folder before its first wildcard, which holds every path it
 * matches) is inside `<home>/wt`, where every session's worktree lives (`wt/<project>/<id>`).
 * Those worktrees are the wider local workspace (#50): ordinary reads there run at Full
 * (`fullAllows` on the verdict), and ordinary work — writes, edits, deletes and dev commands
 * — runs at Full too (`worktreeRisk` in `./assessment`). The home itself, a pattern from above
 * it (`<home>/**`), and anything else in the home (the database, settings, logs, another
 * session's artifacts) are not in it, and credential files are judged before this is
 * consulted. None without a home, and none for a session whose model may train (#10, #94):
 * the classifier cannot tell a sibling project's training block from its worktree folder, so
 * a may-train session gets no sibling allowance (its own folders, checked first elsewhere and
 * here, still count as its own).
 */
export function inWorktrees(target: string, ctx: PathContext): boolean {
  if (!inWorktreeRoots(target, ctx)) return false;
  // The session's own workspace counts as its own wherever it lives (#172).
  const abs = resolvePattern(target, ctx);
  const fixed = fixedFolder(abs, ctx) ?? abs;
  return !(ctx.modelMayTrain && !ownWorkspaces(ctx).some((own) => insideLike(fixed, own, ctx)));
}

/**
 * True when `target` is inside a managed workspaces root (`<home>/wt` or a
 * configured folder, #172), without the may-train withdrawal `inWorktrees`
 * applies: callers that must still refuse a may-train session's sibling
 * access (rather than merely not allow it at Full) check membership here.
 */
export function inWorktreeRoots(target: string, ctx: PathContext): boolean {
  const home = ctx.codedenHome;
  if (!home || !target.trim()) return false;
  // A PowerShell drive that isn't the filesystem (`HKCU:\…`, or a relative name after a `cd`
  // there) names registry items, not files under `wt/` — even though relative paths would
  // resolve against the worktree folder the shell came from.
  const provider = providerPath(target, ctx);
  if (provider) return provider.path !== undefined ? inWorktreeRoots(provider.path, ctx) : false;
  const abs = resolvePattern(target, ctx);
  const fixed = fixedFolder(abs, ctx) ?? abs;
  return worktreeRootsOf(ctx).some((root) => insideLike(fixed, root, ctx));
}

/**
 * True when `target` is inside a configured workspaces root outside CodeDen's home (#172).
 * The home and its `wt/` are the home checks' own; this is only for the folders they don't
 * cover, so the legacy behavior stays exactly as it was.
 */
export function inConfiguredWorktreeRoots(target: string, ctx: PathContext): boolean {
  if (!target.trim()) return false;
  const roots = configuredWorktreeRoots(ctx);
  if (roots.length === 0) return false;
  const abs = resolvePattern(target, ctx);
  const fixed = fixedFolder(abs, ctx) ?? abs;
  return roots.some((root) => insideLike(fixed, root, ctx));
}

/**
 * What every level guards that a change to `target`, outside the worktree, reaches (#695):
 * CodeDen's home, when `target` is it or holds it (`codeden`); an agent CLI's login, its folder,
 * anything in that folder (logins, Codex's rules) or a folder holding it, or the user's home,
 * which holds them all (`always`); and a path only known when the command runs (below
 * `UNKNOWN_DIR`), which could be any of these. `cp -r x/. ~`, `rm -rf ~/.codex`, `tar -C ~ …`
 * or `echo x > ~/.codex/auth.json` change them, so the verdict asks at every level,
 * Unrestricted included, which a plain write outside the worktree doesn't.
 */
export function outsideGuards(
  target: string,
  ctx: PathContext,
): { codeden?: true; always?: true; unresolved?: true } {
  if (!target.trim()) return {};
  const abs = resolvePattern(target, ctx);
  if (abs.includes("\0")) return { always: true, unresolved: true };
  const fixed = fixedFolder(abs, ctx) ?? abs;
  if (ctx.codedenHome && isInside(ctx.codedenHome, fixed, ctx)) return { codeden: true };
  const home = homeOf(ctx);
  const logins = providerLoginFolders(ctx);
  const guarded =
    (home !== "" && isInside(home, fixed, ctx)) ||
    logins.some((dir) => isInside(dir, fixed, ctx) || isInside(fixed, dir, ctx)) ||
    touchesProviderLogin(target, ctx);
  return guarded ? { always: true } : {};
}

/**
 * What `target` touches of CodeDen's home: one of its credential files (or a folder holding
 * one), anything else in it, or nothing.
 */
export function codedenAccess(
  target: string,
  ctx: PathContext,
): "credentials" | "home" | undefined {
  if (touchesCodedenCredentials(target, ctx)) return "credentials";
  return touchesCodedenHome(target, ctx) ? "home" : undefined;
}
