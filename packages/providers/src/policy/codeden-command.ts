import { mostSevere, type RiskAssessment, worktreeRisk } from "./assessment";
import {
  codedenAccess,
  credentialsRisk,
  forReading,
  inConfiguredWorktreeRoots,
  inCredentialFolder,
  insideLike,
  inWorktrees,
  isOwnWorkspacePath,
  looksCredential,
  touchesCodedenCredentials,
  touchesCodedenHome,
  worktreeRootsOf,
} from "./codeden-home";
import {
  listsCodedenHome,
  listsWorktreeRoot,
  reachesHomeThroughFolder,
  reachesThroughFolder,
  searchReachesWorktreeRoots,
} from "./codeden-search";
import { binName, CD, DISCARD, unwrap } from "./command-words";
import { isInWorkspace, isSecretPath, type PathContext, resolveAgainst } from "./paths";
import { programDenial } from "./read-only";
import { secretArgument, secretArguments } from "./secrets";
import { type SimpleCommand, type WordPaths, wordPaths } from "./shell";

/** How a verdict names what was touched in CodeDen's home (`codedenAccess`). */
export const CODEDEN_WHAT = {
  credentials: "CodeDen's own credentials",
  home: "CodeDen's own home",
} as const;

/** The paths each word of `cmd` may stand for: itself, and a PowerShell list's elements. */
export const pathsOf =
  (cmd: SimpleCommand): WordPaths =>
  (word, from) =>
    wordPaths(cmd, word, from);

/**
 * One simple command's access to CodeDen's home (§11.2, #320), its credentials first: a
 * redirect onto a path there, any argument (or here-string) that reaches one (read, written,
 * copied or deleted), a listing of a folder there, or a search or listing that reaches it from a
 * folder above (`./codeden-search`). The session's own worktree under the home is not part of
 * it, nor, for a command that only reads (`programDenial`, #70) and whose output feeds no other
 * command, its own artifacts folder (`forReading`, #338): output handed on could name files there to a
 * command that writes or deletes them. Moving into the home with `cd` reads nothing; the command
 * that then reads is caught. `feeds`: the command's output is used by another command (a pipe or
 * a substitution).
 */
export function codedenCommand(
  cmd: SimpleCommand,
  ctx: PathContext,
  feeds: boolean,
): RiskAssessment | undefined {
  const { tokens } = unwrap(cmd.words);
  const bin = binName(tokens[0]);
  const args = tokens.slice(1);
  // A command that only reads may read another worktree under `<home>/wt/` at Full (#50,
  // narrowed on #70 review: the rest of the home keeps asking); one that writes there asks
  // at every level — except ordinary work in another worktree, which Full runs like the
  // session's own workspace (`worktreeRisk`). Its output feeding another command does not
  // count as only reading.
  const reading = !feeds && programDenial(bin, args) === undefined;
  const homeRisk = (reason: string, reads: boolean, target: string): RiskAssessment => {
    // A credential folder's listing (`ls <home>/runner`) asks like a credentials access,
    // not a home read (#70 review minor); listing the home itself still runs at Full.
    const ordinary =
      !isSecretPath(target) && !looksCredential(target, ctx) && !inCredentialFolder(target, ctx);
    // Only a worktree read runs at Full (#50, narrowed on #70 review): the database,
    // settings and logs keep asking at every level, like any other home access.
    if (reads && ordinary && inWorktrees(target, ctx)) {
      return { risky: true, action: "outside_worktree", reason, codeden: true, fullAllows: true };
    }
    if (!reads && ordinary && inWorktrees(target, ctx)) {
      return worktreeRisk(reason.replace("CodeDen's own home", "another worktree"));
    }
    return credentialsRisk(reason);
  };
  // A sibling worktree under a configured root outside the home (#172): the
  // same verdicts `homeRisk` gives under `<home>/wt/`, without the home around
  // it. A read from a folder above the root sweeps every sibling there.
  const siblingRisk = (
    reason: string,
    reads: boolean,
    target: string,
  ): RiskAssessment | undefined => {
    const ordinary =
      !isSecretPath(target) && !looksCredential(target, ctx) && !inCredentialFolder(target, ctx);
    const renamed = reason.replace("CodeDen's own home", "another worktree");
    // As in the home: a secret-looking name there keeps the every-level verdict.
    if (!ordinary) return credentialsRisk(renamed);
    if (reads) {
      // A model that may train gets no sibling allowance (#10, #94), as under wt/.
      if (ctx.modelMayTrain) return credentialsRisk(renamed);
      return {
        risky: true,
        action: "outside_worktree",
        reason: renamed,
        codeden: true,
        fullAllows: true,
      };
    }
    return ctx.modelMayTrain ? credentialsRisk(renamed) : worktreeRisk(renamed);
  };
  const siblingOf = (
    reason: string,
    reads: boolean,
    target: string,
  ): RiskAssessment | undefined => {
    if (isInWorkspace(target, ctx) || isOwnWorkspacePath(target, ctx)) return undefined;
    if (inConfiguredWorktreeRoots(target, ctx)) return siblingRisk(reason, reads, target);
    // Above a root (or the root's parent): only a read sweeps it; a write there
    // is an ordinary write outside the worktree, which the caller judges.
    if (!reads) return undefined;
    const abs = resolveAgainst(target, ctx);
    const root = worktreeRootsOf(ctx).find(
      (candidate) => insideLike(candidate, abs, ctx) && !insideLike(abs, candidate, ctx),
    );
    return root ? siblingRisk(`Reaches CodeDen's own home from ${target}`, reads, root) : undefined;
  };
  // Every site is weighed and the most severe wins (#70 review): an early Full-allows read
  // must not hide a credential access later in the same command (`cat settings.json
  // install-token`, `Get-Content ${…db} ${…runner.json}` in either order).
  const found: RiskAssessment[] = [];
  for (const target of cmd.writes) {
    if (DISCARD.test(target)) continue;
    const access = codedenAccess(target, ctx);
    if (access) found.push(homeRisk(`Writes ${CODEDEN_WHAT[access]}: ${target}`, false, target));
    else {
      const sibling = siblingOf(`Writes CodeDen's own home: ${target}`, false, target);
      if (sibling) found.push(sibling);
    }
  }
  for (const word of cmd.input ?? []) {
    const access = codedenAccess(word, ctx);
    if (access) found.push(homeRisk(`Passes ${CODEDEN_WHAT[access]}: ${word}`, false, word));
    else {
      const sibling = siblingOf(`Passes CodeDen's own home: ${word}`, false, word);
      if (sibling) found.push(sibling);
    }
  }
  // A file PowerShell's variable syntax reads (`${C:\Users\me\.codeden\codeden.db}`).
  for (const item of cmd.reads ?? []) {
    const access = codedenAccess(item, feeds ? ctx : forReading(ctx));
    if (access) {
      found.push(
        homeRisk(`Reads ${CODEDEN_WHAT[access]}: ${item}`, !feeds && access === "home", item),
      );
    } else {
      const sibling = siblingOf(`Reads CodeDen's own home: ${item}`, !feeds, item);
      if (sibling) found.push(sibling);
    }
  }
  if (CD.has(bin)) return found.length > 0 ? mostSevere(found) : undefined;
  const paths = pathsOf(cmd);
  const credential = (a: string) => touchesCodedenCredentials(a, ctx);
  const touched = secretArgument(bin, args, [], credential, paths);
  if (touched) found.push(credentialsRisk(`Accesses CodeDen's own credentials: ${touched}`));
  const through = reachesThroughFolder(bin, args, ctx, feeds, paths);
  if (through) found.push(credentialsRisk(`Reaches CodeDen's own credentials from ${through}`));
  const home = reading ? forReading(ctx) : ctx;
  const inHome = (a: string) => touchesCodedenHome(a, home);
  for (const opened of secretArguments(bin, args, [], inHome, paths)) {
    found.push(homeRisk(`Accesses CodeDen's own home: ${opened}`, reading, opened));
  }
  const listed = listsCodedenHome(bin, args, home);
  if (listed) found.push(homeRisk(`Lists CodeDen's own home: ${listed}`, reading, listed));
  const below = reachesHomeThroughFolder(bin, args, home, feeds, paths);
  if (below) found.push(homeRisk(`Reaches CodeDen's own home from ${below}`, reading, below));
  // The same words judged against configured workspaces roots outside the home (#172):
  // the sibling rules apply exactly as they do under `<home>/wt/`. A folder above a
  // root is only a sweep for a recursive search (`searchReachesWorktreeRoots`).
  const rootOnly = (a: string) => !inHome(a) && inConfiguredWorktreeRoots(a, ctx);
  for (const opened of secretArguments(bin, args, [], rootOnly, paths)) {
    const sibling = siblingOf(`Accesses CodeDen's own home: ${opened}`, reading, opened);
    if (sibling) found.push(sibling);
  }
  const listedRoot = listsWorktreeRoot(bin, args, home);
  if (listedRoot) {
    const sibling = siblingOf(`Lists CodeDen's own home: ${listedRoot}`, reading, listedRoot);
    if (sibling) found.push(sibling);
  }
  const swept = searchReachesWorktreeRoots(bin, args, home, paths);
  if (swept) {
    const sibling = siblingOf(`Reaches CodeDen's own home from ${swept}`, reading, swept);
    if (sibling) found.push(sibling);
  }
  return found.length > 0 ? mostSevere(found) : undefined;
}
