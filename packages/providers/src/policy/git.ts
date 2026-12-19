import { type RiskAssessment, risky, SAFE } from "./assessment";

/** What the git rules know about the session. */
export interface GitContext {
  /** The branch the session owns (SessionOptions.ownBranch). */
  ownBranch?: string;
  /** The branch checked out in the worktree, read when needed. */
  currentBranch?: () => string | undefined;
  /** The project's default branch (SessionOptions.defaultBranch), never force-pushed. */
  defaultBranch?: string;
  /** True when the command runs in the session's worktree (not `cd`'d or `-C`'d elsewhere). */
  inWorktree: boolean;
}

/**
 * Git rules of the risk classifier (§11.2): force pushes, deleting refs, global config. `args`
 * keep their case (`-D` is not `-d`, branch names are case-sensitive).
 */
/** A git command's subcommand and its words, skipping global options (`-C dir`, `-c k=v`). */
function subcommandOf(args: string[]): {
  sub: string | undefined;
  raw: string[];
  elsewhere: boolean;
} {
  let i = 0;
  let elsewhere = false;
  while (i < args.length && args[i]?.startsWith("-")) {
    const option = args[i] as string;
    if (option === "-C" || option.startsWith("--git-dir") || option.startsWith("--work-tree")) {
      elsewhere = true;
    }
    i +=
      option === "-c" || option === "-C" || option === "--git-dir" || option === "--work-tree"
        ? 2
        : 1;
  }
  return { sub: args[i]?.toLowerCase(), raw: args.slice(i + 1), elsewhere };
}

export function classifyGit(
  args: string[],
  ctx: GitContext = { inWorktree: false },
): RiskAssessment {
  const { sub, raw, elsewhere } = subcommandOf(args);
  const rest = raw.map((a) => a.toLowerCase());
  if (sub === "push") {
    return classifyPush(raw, { ...ctx, inWorktree: ctx.inWorktree && !elsewhere });
  }
  if (sub === "branch" && deletesUnmerged(raw)) {
    return risky("git_destructive", "Deletes a branch with unmerged work (-D)");
  }
  if (sub === "tag" && rest.some((a) => a === "-d" || a === "--delete")) {
    return risky("git_destructive", "Deletes a tag");
  }
  if (sub === "update-ref" && rest.includes("-d")) return risky("git_destructive", "Deletes a ref");
  if (sub === "config" && (rest.includes("--global") || rest.includes("--system"))) {
    if (writesConfig(rest)) return risky("outside_worktree", "Changes global git configuration");
  }
  return SAFE;
}

/**
 * True when `args` runs a git command that discards uncommitted work: `reset --hard`,
 * `clean`, a `checkout`/`restore` of paths (or a forced checkout), `switch --discard-changes`.
 * In the session's own worktree these run as before; outside it — another session's worktree
 * included — they ask at Full like other destructive git (#50 follow-up to #70, whose
 * dangerous set keeps a sibling `reset --hard` asking).
 */
export function discardsWork(args: string[]): boolean {
  const { sub, raw } = subcommandOf(args);
  const rest = raw.map((a) => a.toLowerCase());
  if (sub === "reset") return rest.includes("--hard");
  if (sub === "clean") return true;
  if (sub === "restore") return !rest.includes("--staged") || rest.includes("--worktree");
  if (sub === "switch") return rest.includes("--discard-changes");
  if (sub === "checkout") {
    return (
      rest.includes("--") ||
      rest.some((a) => /^-[a-z]*f/.test(a) || a === "--force") ||
      raw.some((a) => a === "." || a === ".." || a.startsWith("./") || a.startsWith("../"))
    );
  }
  return false;
}

/**
 * `git branch` deleting without the merged check: `-D`, or `-d`/`--delete` with `--force`.
 * A plain `-d` refuses to delete unmerged work, so it is safe.
 */
function deletesUnmerged(args: string[]): boolean {
  const short = args.filter((a) => /^-[a-zA-Z]+$/.test(a));
  if (short.some((a) => a.includes("D"))) return true;
  const deletes = args.includes("--delete") || short.some((a) => a.includes("d"));
  const force = args.includes("--force") || short.some((a) => a.includes("f"));
  return deletes && force;
}

/** `git push` options that take the next word as their value. */
const PUSH_VALUED = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

/** Branch names whose history is never force-pushed without asking. */
const PROTECTED_BRANCHES = new Set(["main", "master", "develop", "trunk"]);

/**
 * True for a branch Full may force-push with a lease: never a protected one. Compared without
 * case, since a ref on Windows may be the same file however it is spelled.
 */
function isProtectedBranch(branch: string, ctx: GitContext): boolean {
  const name = branch.toLowerCase();
  return PROTECTED_BRANCHES.has(name) || name === ctx.defaultBranch?.toLowerCase();
}

/**
 * Force pushes and remote deletions ask. A force push with a lease (`--force-with-lease`) of
 * the session's own branch doesn't: it only rewrites the session's own work, and the lease
 * refuses if someone else pushed there since. Full also runs a lease push of another
 * unprotected branch of the session's worktree (the one checked out, or an explicit
 * `refs/heads/…` target), since the lease refuses when the remote moved; Auto still asks.
 */
function classifyPush(args: string[], ctx: GitContext): RiskAssessment {
  const flags = args.filter((a) => a.startsWith("-")).map((a) => a.toLowerCase());
  const operands = args.filter((a, i) => !a.startsWith("-") && !PUSH_VALUED.has(args[i - 1] ?? ""));
  if (operands.some((a) => a.startsWith("+") && a.length > 1)) {
    return risky("git_destructive", "Force-pushes a refspec");
  }
  if (
    flags.includes("--delete") ||
    flags.includes("-d") ||
    operands.some((a) => a.startsWith(":") && a.length > 1)
  ) {
    return risky("git_destructive", "Deletes a remote branch");
  }
  const hard = flags.some((a) => a === "--force" || a === "--mirror" || /^-[a-z]*f[a-z]*$/.test(a));
  if (hard) return risky("git_destructive", "Force-pushes, which can overwrite remote history");
  const lease = flags.some((a) => a.startsWith("--force-with-lease"));
  if (!lease) return SAFE;
  const refspecs = operands.slice(1);
  if (pushesOwnBranch(flags, refspecs, ctx)) return SAFE;
  const targets = leasedBranchTargets(flags, refspecs, operands[0], ctx);
  if (targets?.every((branch) => !isProtectedBranch(branch, ctx))) {
    return {
      risky: true,
      action: "git_destructive",
      reason: `Force-pushes ${targets.join(", ")} with a lease, an unprotected branch`,
      fullApproves: true,
    };
  }
  return risky("git_destructive", "Force-pushes, which can overwrite remote history");
}

/**
 * The branches a lease push updates, when every one of them is known to be a branch: the
 * session's own worktree, `origin` (or no remote, which git resolves to the tracked one), no
 * `--all`/`--branches`/`--tags`/`--mirror`/`--prune`, and each refspec a branch push (HEAD or
 * the checked-out branch as its source, or an explicit `refs/heads/…` destination). Undefined
 * when any of that can't be told, so an ambiguous push (a tag named like a branch) keeps asking.
 */
function leasedBranchTargets(
  flags: string[],
  refspecs: string[],
  remote: string | undefined,
  ctx: GitContext,
): string[] | undefined {
  if (!ctx.inWorktree) return undefined;
  if (remote !== undefined && remote !== "origin") return undefined;
  if (flags.some((a) => ["--all", "--branches", "--tags", "--mirror", "--prune"].includes(a))) {
    return undefined;
  }
  // Options that can send the push somewhere else or run something there: not this rule's call.
  if (
    flags.some(
      (a) =>
        a === "--repo" ||
        a.startsWith("--repo=") ||
        a === "--receive-pack" ||
        a === "--exec" ||
        a === "-o" ||
        a === "--push-option",
    )
  ) {
    return undefined;
  }
  const current = ctx.currentBranch?.();
  const specs = refspecs.length > 0 ? refspecs : [current ?? ""];
  const targets: string[] = [];
  for (const spec of specs) {
    const [src = "", dst] = spec.split(":");
    let target: string | undefined;
    if (dst !== undefined) {
      // An explicit destination: only a branch one, never a tag or another ref.
      target = dst.replace(/^refs\/heads\//, "");
      if (dst.startsWith("refs/") && !dst.startsWith("refs/heads/")) return undefined;
    } else if (src === "HEAD" || src === "@" || (current !== undefined && src === current)) {
      target = current;
    } else if (src.startsWith("refs/heads/")) {
      target = src.slice("refs/heads/".length);
    }
    if (!target) return undefined;
    targets.push(target);
  }
  // `--force-with-lease=<ref>:<expect>` protects <ref>, which must be a branch being pushed:
  // a lease on another ref would not guard the one overwritten.
  const leaseRefs = flags
    .filter((a) => a.startsWith("--force-with-lease="))
    .map((a) => a.slice("--force-with-lease=".length).split(":")[0] ?? "")
    .filter((ref) => ref !== "")
    .map((ref) => ref.replace(/^refs\/heads\//, ""));
  if (leaseRefs.some((ref) => !targets.includes(ref))) return undefined;
  return targets;
}

/** True when every ref the push updates is the session's own branch. */
function pushesOwnBranch(flags: string[], refspecs: string[], ctx: GitContext): boolean {
  const own = ctx.ownBranch;
  if (!own || !ctx.inWorktree) return false;
  if (flags.some((a) => ["--all", "--branches", "--tags", "--mirror", "--prune"].includes(a))) {
    return false;
  }
  const current = () => ctx.currentBranch?.();
  if (refspecs.length === 0) return current() === own;
  return refspecs.every((spec) => {
    const [src = "", dst] = spec.split(":");
    const target = (dst ?? (src === "HEAD" || src === "@" ? current() : src))?.replace(
      /^refs\/heads\//,
      "",
    );
    return target === own;
  });
}

/** `git config` options and subcommands that change the configuration. */
const CONFIG_WRITES = new Set([
  "--unset",
  "--unset-all",
  "--add",
  "--replace-all",
  "--edit",
  "-e",
  "--rename-section",
  "--remove-section",
  "set",
  "unset",
  "edit",
  "rename-section",
  "remove-section",
]);
/** `git config` options and subcommands that only read. */
const CONFIG_READS = new Set([
  "--get",
  "--get-all",
  "--get-regexp",
  "--get-urlmatch",
  "--get-color",
  "--get-colorbool",
  "--list",
  "-l",
  "get",
  "list",
]);
/** `git config` options that take the next word as their value. */
const CONFIG_VALUED = new Set(["--type", "--default", "--file", "-f", "--blob", "--comment"]);

/**
 * True when `git config <rest>` changes something: a writing option or subcommand, or a name
 * and a value (`git config --global user.name x`). A bare name reads it.
 */
export function writesConfig(rest: string[]): boolean {
  const positional = rest.filter(
    (a, i) => !a.startsWith("-") && !CONFIG_VALUED.has(rest[i - 1] ?? ""),
  );
  // Subcommands (`git config get x`) come first; a later `list` is a value.
  const named = (set: Set<string>) =>
    rest.some((a) => a.startsWith("-") && set.has(a)) || set.has(positional[0] ?? "");
  if (named(CONFIG_WRITES)) return true;
  if (named(CONFIG_READS)) return false;
  return positional.length !== 1;
}
