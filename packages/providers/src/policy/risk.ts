import { currentGitBranch } from "../util/git-head";
import { agentPermissionsCommand } from "./agent-permissions";
import {
  allowsAtFull,
  asksAtEveryLevel,
  mostSevere,
  type RiskAssessment,
  risky,
  SAFE,
} from "./assessment";
import { listOnlyReads, locationsThrough, ranLists, withFunctions } from "./blocks";
import { codedenCommand, pathsOf } from "./codeden-command";
import { binName, DISCARD, unwrap } from "./command-words";
import { copyWrites } from "./copies";
import { redefinesFolderCommands } from "./current-folder";
import { classifyDelete, listedPaths } from "./deletes";
import { downloadWrites } from "./downloads";
import { dumpsEnvironment } from "./env-dumps";
import { type ListOutput, namesOnly } from "./env-names";
import { externalAction, ghEnvOf } from "./external-actions";
import { allInList, feedOf, TOO_MANY_LOCATIONS, withKept } from "./first-in-list";
import { classifyGit, discardsWork } from "./git";
import { inlineCodePaths, inlineCodeWrites } from "./inline-code";
import { inlineScripts } from "./inline-scripts";
import { classifyInstall } from "./installs";
import { itemWrites } from "./item-writes";
import { MAX_LOCATIONS, moveTo } from "./locations";
import {
  isInside,
  isSecretPath,
  isTempRoot,
  isUnknownDir,
  isWritable,
  resolveAgainst,
} from "./paths";
import { powershellRunsCode } from "./powershell-reads";
import { projectConfigCommand } from "./project-config";
import { providerLoginCommand } from "./provider-logins";
import { dotnetWrites } from "./ps-dotnet";
import {
  codeOf,
  codeScripts,
  MAX_DEPTH,
  readings,
  scriptContext,
  scriptsOf,
  tooDeep,
} from "./ran-scripts";
import { programDenial } from "./read-only";
import { registryChange, registryExports } from "./registry";
import { pipesDownloadIntoInterpreter } from "./remote-scripts";
import { codedenFolderRisk, folderRisk, runFolders } from "./run-folder";
import { crontabChange } from "./schedules";
import { secretArgument, toolOutputs } from "./secrets";
import type { SimpleCommand } from "./shell";
import { shellReadings } from "./shell-readings";
import { type Feed, within } from "./stdin-scripts";
import { classifyRead, classifyWrite, type RiskContext } from "./targets";
import { UNRESOLVED, unresolvedRisk, unresolvedTarget } from "./variables";
import { gitWrites, toolWrites } from "./write-tools";

export { classifyFetch, classifyGlob, classifyRead, classifyWrite } from "./targets";
/**
 * Risky-action classifier for the `auto`, `full` and `unrestricted` autonomy levels (§11.2).
 * Provider-neutral:
 * adapters translate their tool calls into `classifyCommand` / `classifyWrite` /
 * `classifyRead` / `classifyFetch` calls. A risky result is turned into an approval request;
 * everything else runs freely. Writes inside the worktree, the extra roots and the OS temp
 * directory are not risky; secrets files are, wherever they are. This file judges command lines;
 * `./targets`, a file, a search or a fetch.
 */
export type { RiskAssessment, RiskContext };

/** Why a script that isn't all written out asks (`eval "$CMD"`, `… | sh`; `./ran-scripts`). */
const UNKNOWN = "Runs a command that is only known when it runs";

/**
 * Classify a shell command (any shell: POSIX, PowerShell or cmd), in each way its shell may read
 * its escapes (`./shell-readings`). Downloads piped into an interpreter (`curl … | sh`,
 * `irm … | iex`) are found on the parsed pipeline in `classifyList`; here, a download run through
 * a substitution (`iex (irm …)`, `bash -c "$(curl …)"`, `bash <(curl …)`). CodeDen's own home and
 * credentials, then the agent CLIs' logins, are looked for first, across the whole command, so an
 * earlier ordinary risk (`cat .env; …`) can't hide them.
 */
export function classifyCommand(command: string, given: RiskContext): RiskAssessment {
  // Check for whole-disk searches that should be refused regardless of autonomy level.
  // Commands like `find /` search the entire filesystem and pose a risk on a single-user machine.
  const wholeDiskMatch = isWholeDiskSearch(command);
  if (wholeDiskMatch) {
    return risky("other", `Whole-disk search refused: ${wholeDiskMatch[0]}`);
  }

  // Check for heavy build/test commands that should respect build lane limits.
  // When all build lanes are taken, these commands will ask instead of running freely,
  // preventing thrashing on machines at 100% CPU.
  const heavyBuildMatch = isHeavyBuildCommand(command);
  if (heavyBuildMatch) {
    // Mark as risky so the permission hook can check build lane availability.
    // The actual lane check happens in the provider's policy hook.
    // Returning risky ensures the command goes through the approval process.
    return risky("other", `Heavy build/test command detected: ${heavyBuildMatch[0]}`);
  }

  // `CDPATH` sends a `cd` to a relative folder anywhere it lists, and `GIT_DIR`, `GIT_WORK_TREE`
  // or another `PATH` a `cd` to the repository's top folder elsewhere (#614). A function or an
  // alias may make `pwd`, `Get-Location` or `git` print any folder (#663).
  const ctx = {
    ...given,
    cdPath: given.cdPath || /\bCDPATH\b/.test(command),
    gitEnv:
      given.gitEnv ||
      /\bGIT_(?:DIR|WORK_TREE)\b|\bPATH\b/.test(command) ||
      /\benv:path\b|SetEnvironmentVariable/i.test(command),
    redefines: given.redefines || redefinesFolderCommands(command),
  };
  // Every part is weighed, and the most severe verdict returned (#627): a risk Full allows (a
  // downloaded script, a force push) must not hide a later write outside the worktree.
  const found: RiskAssessment[] = [];
  // The call operator runs what a variable or expression names (`& $cmd`, `. $profile`), also
  // inside a block. The lexer ends the command at `&`, so the parsed words no longer show it.
  if (/(?:^|[;|&{(\r\n])\s*[&.]\s+\$/.test(command)) {
    found.push(risky("other", "Runs a command that is only known when it runs"));
  }
  if (
    /\b(iex|invoke-expression)\b[^|]*\b(irm|iwr|invoke-restmethod|invoke-webrequest|downloadstring)\b/i.test(
      command,
    )
  ) {
    found.push(risky("network", "Executes a downloaded script"));
  }
  if (
    /\b(bash|sh|zsh)\s+(-c\s+)?["']?\$\(\s*(curl|wget)\b/i.test(command) ||
    /<\(\s*(curl|wget)\b/i.test(command)
  ) {
    found.push(risky("network", "Executes a downloaded script"));
  }
  for (const list of shellReadings(command, ctx.shell ?? "auto", ctx)) {
    // What every level asks about, looked for across the whole command first: CodeDen's own home
    // and credentials (and a command run there), an agent CLI's login, then a write of an agent's
    // own allow-list.
    // Every verdict, not the first (#70 review): a Full-allows home read early in the line
    // must not hide a credential access later in it. Checked in order, as before: a verdict
    // Full does not allow ends the search here, so the common dangerous command costs one
    // walk over the home checks, not four.
    const homeChecks = allInList(list, ctx, 0, codedenCommand);
    const checks: RiskAssessment[] = [...homeChecks];
    const home = homeChecks.length > 0 ? mostSevere(homeChecks) : undefined;
    if (!home || allowsAtFull(home)) {
      for (const check of [
        (cmd: SimpleCommand, here: RiskContext) => codedenFolderRisk(cmd, here),
        (cmd: SimpleCommand, here: RiskContext) => providerLoginCommand(cmd, here),
        (cmd: SimpleCommand, here: RiskContext) => agentPermissionsCommand(cmd, here),
      ]) {
        checks.push(...allInList(list, ctx, 0, check));
      }
    }
    const always = checks.length > 0 ? mostSevere(checks) : undefined;
    // A verdict Full allows (#50: a home read, or sibling-worktree work) never ends the
    // search: the command is also judged on its own, so a force push, a secrets read or a
    // publish elsewhere in it still asks at Full.
    if (always && !allowsAtFull(always)) {
      found.push(always);
    } else {
      if (always) found.push(always);
      found.push(classifyList(list, ctx, 0));
    }
  }
  return mostSevere(found);
}

/** A script nested deeper than is followed (`MAX_DEPTH`): what it runs isn't read. */
const TOO_DEEP: RiskAssessment = {
  risky: true,
  action: "outside_worktree",
  reason: "Runs a command nested too deep to read",
  always: true,
};

/**
 * Classify commands in order, and return the most severe verdict of them all (`mostSevere`), not
 * the first: Full allows some risks, and one of those must not hide a later one it asks about
 * (`git push --force && rm -rf ~/x`, #627). A `cd` moves where later relative paths resolve;
 * commands in substitutions and subshells are classified too, without their `cd` leaking out, and
 * so are those in blocks and called functions, whose `cd` may (`./blocks`). `output`: where the
 * list's output goes, which decides whether an environment listing that keeps only the names is a
 * dump (`./env-names`): substitutions hand theirs to another command, except a `(…).Name` group,
 * which keeps only the names itself.
 */
function classifyList(
  list: SimpleCommand[],
  given: RiskContext,
  depth: number,
  output: ListOutput = "shown",
): RiskAssessment {
  const found: RiskAssessment[] = [];
  if (pipesDownloadIntoInterpreter(list)) {
    found.push(risky("network", "Pipes a downloaded script straight into a shell"));
  }
  const names = namesOnly(list, output);
  // Where the shell may be: one location, unless a pop or a block may or may not happen.
  let heres = [withFunctions(list, given)];
  let head = 0;
  for (const [i, cmd] of list.entries()) {
    if (!cmd.piped) head = i;
    const shown = output === "shown" && list[i + 1]?.piped !== true;
    const at = { namesOnly: names.listings.has(i), shown, ...feedOf(list, i, head) };
    for (const here of heres) {
      const inside = within(here, cmd, at);
      for (const [k, nested] of cmd.nested.entries()) {
        const into = k === 0 && names.projections.has(i) ? "names" : "feeds";
        found.push(classifyList(nested, inside, depth, into));
      }
      for (const ran of ranLists(cmd, inside)) {
        found.push(classifyList(ran.list, ran.ctx, depth, shown ? "shown" : "feeds"));
      }
      const placed = { ...at, inside };
      for (const one of withKept(cmd)) found.push(classifySimple(one, here, depth, placed));
    }
    heres = locationsThrough(cmd, heres);
    if (heres.length > MAX_LOCATIONS) return mostSevere([...found, TOO_MANY_LOCATIONS]);
  }
  return mostSevere(found);
}

/**
 * Where a simple command stands in its list. `namesOnly`: it lists the environment but only the
 * names reach the agent (`./env-names`). `shown`: its output reaches the agent, not another command.
 * `source` and `filtered`: the pipe it reads (`Feed`; `./deletes`, `./stdin-scripts`).
 */
interface Placement extends Feed {
  namesOnly: boolean;
  shown: boolean;
  /** The context of what the command runs inside itself, which reads its input (`within`). */
  inside: RiskContext;
}

/**
 * One simple command's verdict. Anything but a read run outside the worktree asks as a write there
 * (`./run-folder`, #614), so Full asks too: that beats a risk Full lets through (a force push in
 * another repository), while a write outside the worktree the checks found keeps its own reason.
 * What a shell's inline script or `Start-Process` runs is judged where it runs instead, unless the
 * shell is handed another repository (`GIT_DIR=… bash -c …`), which its script would use.
 */
function classifySimple(
  cmd: SimpleCommand,
  ctx: RiskContext,
  depth: number,
  at: Placement,
): RiskAssessment {
  const verdict = classifyActions(cmd, ctx, depth, at);
  // A verdict Full allows (#50) is not the end of the search: the folder it runs in may
  // still be one Full asks about, and a destructive verdict outranks it.
  if (
    verdict.risky &&
    !allowsAtFull(verdict) &&
    (verdict.action === "outside_worktree" || asksAtEveryLevel(verdict))
  ) {
    return verdict;
  }
  const { tokens, assigns } = unwrap(cmd.words);
  const scripts =
    depth < MAX_DEPTH ? inlineScripts(binName(tokens[0]), tokens.slice(1), cmd, at.source) : [];
  const gitVars = assigns.some((a) => /^GIT_(?:DIR|WORK_TREE)=/.test(a));
  const folder = scripts.length > 0 && !gitVars ? undefined : folderRisk(cmd, ctx);
  return folder ? mostSevere([folder, verdict]) : verdict;
}

/**
 * What one simple command does: the classifier's checks, wherever it runs. Every check is made,
 * and the most severe verdict returned: `sudo rm -rf ~/x` is a delete outside the worktree, not
 * only an elevated command, and so is the script an elevated `Start-Process` runs.
 */
function classifyActions(
  cmd: SimpleCommand,
  ctx: RiskContext,
  depth: number,
  at: Placement,
): RiskAssessment {
  const { tokens, assigns, elevated, chdir } = unwrap(cmd.words);
  const found: RiskAssessment[] = [];
  if (elevated) found.push(risky("other", "Runs a command with elevated privileges"));
  const bin = binName(tokens[0]);
  const args = tokens.slice(1);
  // A block that never closes can't be read, so it asks unless the command only reads.
  if (cmd.unparsed && programDenial(bin, args) !== undefined) {
    found.push(risky("other", "Runs a block that never closes, so what it runs can't be read"));
  }
  // PowerShell code run from a block, a member name or an expression asks wherever it runs:
  // the other checks see the commands it spells out, not the ones it builds.
  const powershell = powershellRunsCode(cmd);
  if (powershell) found.push(risky("other", powershell));

  // Inline scripts (`bash -c "…"`, `eval "…"`), the commands of cmd's `for` loop, what
  // Start-Process starts, a script read on the input and what another tool runs (`./ran-scripts`).
  const ran: RiskAssessment[] = [];
  // What a tool runs on the files it is given comes after the command's own verdict.
  const late: RiskAssessment[] = [];
  for (const script of scriptsOf(cmd, ctx, depth, at)) {
    if (script.elevated) found.push(risky("other", "Runs a command with elevated privileges"));
    const output = at.shown && !script.feeds ? "shown" : "feeds";
    const there = scriptContext(script, cmd, { ...ctx, stdin: at.inside.stdin });
    const lists = readings(script, there);
    const into = script.commands ? late : ran;
    for (const list of lists) into.push(classifyList(list, there, depth + 1, output));
    if (script.dynamic && !lists.every(listOnlyReads))
      ran.push(risky("other", `${UNKNOWN} (${bin})`));
  }
  if (tooDeep(cmd, ctx, depth, at)) found.push(TOO_DEEP);
  for (const script of codeScripts(cmd, ctx, depth, at)) {
    for (const list of shellReadings(script.text, script.dialect, ctx)) {
      const guess = classifyList(list, ctx, depth + 1, "feeds");
      if (guess.risky && (guess.action === "outside_worktree" || guess.action === "secrets")) {
        ran.push(guess);
      }
    }
  }
  const code = codeOf(cmd, at, ctx);
  if (code.unknown) ran.push(risky("other", `${UNKNOWN} (${bin})`));
  // A risk that was read comes before one that is only "unknown".
  const unknown = (r: RiskAssessment) => r.risky && r.reason.startsWith(UNKNOWN);
  found.push(...ran.filter((r) => !unknown(r)), ...ran.filter(unknown));

  // A target a variable only names when the command runs counts as outside (`./variables`).
  const write = (target: string, where: RiskContext): RiskAssessment =>
    unresolvedTarget(cmd, target, where)
      ? unresolvedRisk(`Writes ${target}, ${UNRESOLVED}`)
      : classifyWrite(target, where);
  for (const target of cmd.writes) {
    if (!DISCARD.test(target)) found.push(write(target, ctx));
  }
  // Where `sudo -D dir` or `env -C dir` runs it, its own paths resolve.
  const here = chdir.reduce((at, dir) => moveTo(dir, at), ctx);

  if (bin === "git") {
    const verdict = classifyGit(args, {
      ownBranch: ctx.ownBranch,
      currentBranch: ctx.currentBranch ?? (() => currentGitBranch(ctx.cwd)),
      defaultBranch: ctx.defaultBranch,
      inWorktree: isInside(resolveAgainst(".", ctx), ctx.cwd, ctx),
    });
    // `git checkout <ref> -- .codeden/project.json` writes CodeDen's project config.
    found.push(verdict.risky ? verdict : (projectConfigCommand(cmd, ctx) ?? SAFE));
    // Discarding uncommitted work (`reset --hard`, `clean`, …) in another folder — another
    // session's worktree included — asks at Full, unlike in the session's own (#50/#70).
    if (
      !verdict.risky &&
      discardsWork(args) &&
      runFolders(cmd, ctx).some(
        (dir) => isUnknownDir(dir) || !(isWritable(dir, ctx) || isTempRoot(dir, ctx)),
      )
    ) {
      found.push(
        risky("git_destructive", "Discards uncommitted work outside the session's own worktree"),
      );
    }
    for (const target of gitWrites(args)) found.push(write(target, here));
    return mostSevere([...found, ...late]);
  }

  found.push(
    classifyInstall(
      bin,
      args.map((a) => a.toLowerCase()),
    ),
  );
  found.push(classifyDelete(cmd, ctx, at.source));
  const registry = registryChange(bin, args, tokens);
  if (registry) found.push(registry);
  found.push(crontabChange(bin, args) ?? SAFE);
  // Publishing, deploying, messaging and destroying data ask even at Full. A credentials read
  // found below keeps its own, more precise reason (and asks at Full too).
  const external = externalAction(bin, args, ctx.ownRepo, ghEnvOf(assigns, ctx.env));

  const copies = copyWrites(bin, args, ctx);
  const outputs = [...toolOutputs(bin, args), ...registryExports(bin, args)];
  const items = itemWrites(cmd, ctx, at.source);
  const downloads = downloadWrites(cmd, ctx);
  const written = [...copies.words, ...outputs, ...items.words, ...downloads.words];
  const targets = [...outputs, ...items.targets, ...downloads.targets];
  // A copy's destination is judged as written: into temp, its targets are named after the
  // files copied, which stay in that folder whatever they are called.
  const dest = copies.words.find((word) => unresolvedTarget(cmd, word, ctx));
  if (dest !== undefined) found.push(unresolvedRisk(`Writes ${dest}, ${UNRESOLVED}`));
  else for (const target of copies.targets) found.push(classifyWrite(target, ctx));
  for (const target of targets) found.push(write(target, ctx));
  for (const target of toolWrites(bin, args)) found.push(write(target, here));
  // PowerShell's .NET file calls (`[IO.File]::Delete(…)`, `./ps-dotnet`).
  const dotnet = dotnetWrites(cmd);
  const handed = dotnet.piped && at.source ? listedPaths(at.source, ctx) : [];
  for (const target of [...dotnet.targets, ...handed]) found.push(classifyWrite(target, ctx));
  if (dotnet.unknown) found.push(unresolvedRisk(`Writes ${UNRESOLVED}`));
  for (const item of dotnet.reads) found.push(classifyRead(item, ctx));
  // A one-liner's code (`./inline-code`): the rooted paths it names, when it writes or deletes, and
  // every path it names, read as `cat` would read it.
  for (const text of code.code) {
    for (const target of inlineCodeWrites(text)) {
      const write = classifyWrite(target, here);
      if (write.risky && write.action !== "file_change") found.push(write);
    }
    for (const item of inlineCodePaths(text)) found.push(classifyRead(item, here));
  }

  // A file PowerShell's variable syntax reads (`${C:\Users\me\.ssh\id_rsa}`), whatever the command.
  for (const item of cmd.reads ?? []) found.push(classifyRead(item, ctx));

  // Secrets: any argument (or element of a PowerShell list) that reads a credentials file.
  const secret = secretArgument(bin, args, written, isSecretPath, pathsOf(cmd));
  if (secret) found.push(risky("secrets", `Accesses the secrets file ${secret}`));

  if (!at.namesOnly && dumpsEnvironment(bin, args)) {
    found.push(risky("secrets", "Dumps environment variables"));
  }
  // CodeDen's project config: `sed -i`, `git checkout --` and inline code reach it too.
  found.push(projectConfigCommand(cmd, ctx) ?? SAFE);
  const all = [...found, ...late];
  if (external && !all.some((risk) => risk.risky && risk.action === "secrets")) {
    all.push(external);
  }
  return mostSevere(all);
}

/**
 * Heavy build/test command patterns that should respect build lane limits.
 * When all build lanes are taken, these commands ask instead of running freely.
 */
const HEAVY_BUILD_PATTERNS = [
  // Bash/PowerShell build commands
  /^\s*(make|cmake|meson|waf|scons)\b/i,
  // npm/yarn/pnpm build
  /^\s*(npm|yarn|pnpm)\s+run\s+build/i,
  /^\s*(npm|yarn|pnpm)\s+run\s+build-dev/i,
  // Maven/Gradle build
  /^\s*mvn\s+compile/i,
  /^\s*gradlew\s+build/i,
  /^\s*gradle\s+build/i,
  // Go build
  /^\s*go\s+build/i,
  /^\s*go\s+install/i,
  // Rust build
  /^\s*cargo\s+build/i,
  /^\s*cargo\s+install/i,
  // .NET build
  /^\s*dotnet\s+build/i,
  /^\s*dotnet\s+publish/i,
  // Java build (ant)
  /^\s*ant\s+build/i,
  // General build patterns
  /^\s*build\b/i,
  /^\s*test\b/i,
  /^\s*clean\b/i,
];

/** Patterns that indicate whole-disk or wide searches that should be refused. */
const WHOLE_DISK_PATTERNS = [
  // find / searches the entire filesystem
  /^\s*find\s+\/(\s|$)/i,
  // find -xdev limits to current filesystem
  /^\s*find\s+-xdev\s*.*(\/|$)/i,
  // df -h shows disk usage
  /^\s*df\s+-h(\s|$)/i,
  // du shows directory size
  /^\s*du\s+-sh(\s|$)/i,
];

/**
 * Check if a command is a heavy build/test command that should respect build lanes.
 * Returns the pattern match if found, null otherwise.
 */
function isHeavyBuildCommand(command: string): RegExpMatchArray | null {
  for (const pattern of HEAVY_BUILD_PATTERNS) {
    const match = command.match(pattern);
    if (match) return match;
  }
  return null;
}

/**
 * Check if a command is a whole-disk or wide search that should be refused.
 * Returns the pattern match if found, null otherwise.
 */
function isWholeDiskSearch(command: string): RegExpMatchArray | null {
  for (const pattern of WHOLE_DISK_PATTERNS) {
    const match = command.match(pattern);
    if (match) return match;
  }
  return null;
}
