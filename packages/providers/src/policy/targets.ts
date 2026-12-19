import { agentPermissionsWrite } from "./agent-permissions";
import { type RiskAssessment, risky, SAFE, worktreeRisk } from "./assessment";
import type { FunctionTable } from "./blocks";
import { CODEDEN_WHAT } from "./codeden-command";
import {
  codedenAccess,
  credentialsRisk,
  forReading,
  inConfiguredWorktreeRoots,
  inWorktrees,
  isOwnWorkspacePath,
  looksCredential,
  outsideGuards,
  touchesCodedenCredentials,
  touchesCodedenHome,
} from "./codeden-home";
import {
  isInWorkspace,
  isSecretPath,
  isWritable,
  type PathContext,
  providerPath,
  resolveAgainst,
} from "./paths";
import { projectConfigWrite } from "./project-config";
import { loginRisk, touchesProviderLogin } from "./provider-logins";
import { SHELL_DRIVES } from "./ps-variables";
import { braceAlternatives } from "./secrets";
import type { ShellDialect } from "./shell";
import type { Input } from "./stdin-scripts";

/**
 * What the risk classifier (`./risk`) judges besides command lines (§11.2): a file written or
 * read, a file-name search and a web fetch, and the context every rule reads.
 */

export interface RiskContext extends PathContext {
  /** Hosts the agent may fetch freely. When omitted, web fetches are not flagged. */
  allowedHosts?: readonly string[];
  /** The shell a command runs in, for its quoting rules. Default `auto`. */
  shell?: ShellDialect;
  /** The branch the session owns, which it may force-push with a lease (§11.2). */
  ownBranch?: string;
  /** The branch checked out in the worktree. Defaults to reading `cwd`'s git `HEAD`. */
  currentBranch?: () => string | undefined;
  /**
   * The project's default branch (`SessionOptions.defaultBranch`): protected, so never
   * force-pushed, even with a lease (`./git`).
   */
  defaultBranch?: string;
  /**
   * The project's own GitHub repository, `owner/repo` (`SessionOptions.ownRepo`): `gh` writes
   * to it that only change its issue and pull request pages are approved by Full's allow rule
   * (`./external-actions`). Undefined: every gh write keeps asking.
   */
  ownRepo?: string;
  /** The functions the command line being read has defined (`./blocks`); callers leave it out. */
  functions?: FunctionTable;
  /** What the commands being read get on their input (`./stdin-scripts`); callers leave it out. */
  stdin?: Input;
}

/**
 * Classify a file write/edit. The worktree, extra roots and OS temp are fine, secrets files in
 * the worktree included: writing one (`cp .env.example .env`) reads nothing. A secrets file in
 * temp counts as outside the worktree, so Full autonomy (which only asks for writes outside the
 * worktree) still asks for it. CodeDen's own home (its credential files, and anything else
 * outside the session's own worktree there) and agents' own allow-lists (`./agent-permissions`)
 * ask at every level. CodeDen's project config (`./project-config`) asks at Auto. On Windows a
 * PowerShell drive's item (`HKCU:\…`, `Cert:\…`, or a relative path after a `cd` there) is never
 * in the worktree, except on the shell's own `Env:`, `Variable:`, `Function:` and `Alias:`
 * drives; `FileSystem::C:\x` and `Temp:\x` are the files they name.
 */
export function classifyWrite(target: string, ctx: RiskContext): RiskAssessment {
  const provider = providerPath(target, ctx);
  if (provider?.path !== undefined) return classifyWrite(provider.path, ctx);
  if (provider) {
    if (SHELL_DRIVES.has(provider.drive)) return SAFE;
    return risky("outside_worktree", `Writes ${target}, outside the worktree`);
  }
  const access = codedenAccess(target, ctx);
  if (access) {
    // Ordinary work in another worktree under `<home>/wt/` runs at Full (#50); a secrets
    // file or credential-looking name there keeps the every-level verdict.
    if (
      access === "home" &&
      inWorktrees(target, ctx) &&
      !isSecretPath(target) &&
      !looksCredential(target, ctx)
    ) {
      return worktreeRisk(`Writes ${target}, in another worktree`);
    }
    return credentialsRisk(`Writes ${CODEDEN_WHAT[access]}: ${target}`);
  }
  // Ordinary work in a sibling worktree under a configured root outside the
  // home (#172) runs at Full, like `<home>/wt/`; the session's own folder
  // there is its workspace, handled below.
  if (
    inConfiguredWorktreeRoots(target, ctx) &&
    !isInWorkspace(target, ctx) &&
    !isOwnWorkspacePath(target, ctx) &&
    !isSecretPath(target) &&
    !looksCredential(target, ctx)
  ) {
    if (ctx.modelMayTrain) return credentialsRisk(`Writes ${target}, in another worktree`);
    return worktreeRisk(`Writes ${target}, in another worktree`);
  }
  const permissions = agentPermissionsWrite(target, ctx);
  if (permissions) return permissions;
  if (!isWritable(target, ctx)) {
    const outside = risky("outside_worktree", `Writes ${target}, outside the worktree`);
    return { ...outside, ...outsideGuards(target, ctx) };
  }
  if (isSecretPath(target) && !isInWorkspace(target, ctx)) {
    return risky("outside_worktree", `Writes the secrets file ${target}, outside the worktree`);
  }
  return projectConfigWrite(target, ctx) ?? SAFE;
}

/**
 * Classify a file read or search. Reads anywhere are fine except credential files and CodeDen's
 * own home: anything there outside the session's own worktree and its own artifacts folder, and
 * the agent CLIs' logins (or a folder holding them), ask at every level.
 */
export function classifyRead(target: string, ctx: RiskContext): RiskAssessment {
  const homeCtx = forReading(ctx);
  const access = codedenAccess(target, homeCtx);
  if (access === "credentials") {
    return credentialsRisk(`Reads ${CODEDEN_WHAT.credentials}: ${target}`);
  }
  if (access === "home") {
    // Full may read project/worktree files in other sessions' worktrees under `<home>/wt/`
    // (#50, narrowed on #70 review); the rest of the home — its database, settings and logs
    // included — still asks at every level. Auto still asks for worktree reads, and
    // read-only sessions refuse them like any access to CodeDen's home. A secret-looking
    // name stays a credentials read.
    if (isSecretPath(target) || looksCredential(target, ctx) || !inWorktrees(target, homeCtx)) {
      return credentialsRisk(`Reads ${CODEDEN_WHAT.home}: ${target}`);
    }
    return {
      risky: true,
      action: "outside_worktree",
      reason: `Reads ${CODEDEN_WHAT.home}: ${target}`,
      codeden: true,
      fullAllows: true,
    };
  }
  // A sibling worktree under a configured root outside the home (#172) reads
  // exactly like one under `<home>/wt/`: Full runs it, Auto asks, read-only
  // sessions refuse it. The session's own worktree there stays free.
  if (
    inConfiguredWorktreeRoots(target, homeCtx) &&
    !isInWorkspace(target, ctx) &&
    !isOwnWorkspacePath(target, homeCtx) &&
    !isSecretPath(target) &&
    !looksCredential(target, ctx)
  ) {
    if (ctx.modelMayTrain) return credentialsRisk(`Reads another worktree: ${target}`);
    return {
      risky: true,
      action: "outside_worktree",
      reason: `Reads another worktree: ${target}`,
      codeden: true,
      fullAllows: true,
    };
  }
  if (touchesProviderLogin(target, ctx)) return loginRisk(`Reads an agent CLI's login: ${target}`);
  if (isSecretPath(target)) return risky("secrets", `Reads the secrets file ${target}`);
  return SAFE;
}

/**
 * Classify a file-name search: `pattern` (Claude's Glob, or a search's `--glob` filter) from
 * `base` (default: the current directory). Listing names reads nothing, so only a pattern that
 * reaches CodeDen's own home (its credential files, or anything outside the session's own
 * worktree and artifacts folder there) asks; `{a,b}` alternatives are followed.
 */
export function classifyGlob(
  pattern: string,
  base: string | undefined,
  ctx: RiskContext,
): RiskAssessment {
  if (!pattern.trim()) return SAFE;
  const dir = base ? resolveAgainst(base, ctx) : (ctx.dir ?? ctx.cwd);
  const alts = braceAlternatives(pattern);
  if (alts.some((alt) => touchesCodedenCredentials(alt, { ...ctx, dir }))) {
    return credentialsRisk(`Lists CodeDen's own credential files: ${pattern}`);
  }
  const reading = forReading({ ...ctx, dir });
  const reaching = alts.filter((alt) => touchesCodedenHome(alt, reading));
  if (reaching.length === 0) {
    // Listing a sibling worktree under a configured root (#172) is the same
    // read as under `<home>/wt/`.
    if (
      inConfiguredWorktreeRoots(dir, reading) &&
      !isInWorkspace(dir, ctx) &&
      !isOwnWorkspacePath(dir, reading) &&
      !looksCredential(dir, reading) &&
      !touchesCodedenCredentials(dir, reading)
    ) {
      if (ctx.modelMayTrain) return credentialsRisk(`Lists another worktree: ${pattern}`);
      return {
        risky: true,
        action: "outside_worktree",
        reason: `Lists another worktree: ${pattern}`,
        codeden: true,
        fullAllows: true,
      };
    }
    return SAFE;
  }
  // Listing only another worktree under `<home>/wt/` is a read Full allows (#50, narrowed
  // on #70 review: the rest of the home keeps asking), refused for read-only sessions like
  // the home reads in `classifyRead`.
  if (
    reaching.every(
      (alt) =>
        inWorktrees(alt, reading) &&
        !looksCredential(alt, reading) &&
        !touchesCodedenCredentials(alt, reading),
    )
  ) {
    return {
      risky: true,
      action: "outside_worktree",
      reason: `Lists another worktree: ${pattern}`,
      codeden: true,
      fullAllows: true,
    };
  }
  return credentialsRisk(`Lists CodeDen's own home: ${pattern}`);
}

/** Classify a web fetch. Only flagged when the context has an allowlist of hosts. */
export function classifyFetch(url: string, ctx: RiskContext): RiskAssessment {
  if (!ctx.allowedHosts) return SAFE;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return risky("network", `Fetches an unparseable URL: ${url}`);
  }
  const allowed = ctx.allowedHosts.some((h) => {
    const rule = h.toLowerCase();
    return rule.startsWith("*.") ? host.endsWith(rule.slice(1)) : host === rule;
  });
  return allowed
    ? SAFE
    : risky("network", `Fetches ${host}, which is not on the allowed host list`);
}
