import type { RiskAssessment } from "./assessment";

/**
 * Actions that reach other people or machines, or destroy stored data (#50): publishing a
 * package, deploying to a live system, posting a message, and database commands that drop or
 * rewrite data. None of them is ordinary workspace work, so Full asks for them too, like
 * secrets and force pushes. Each rule errs on the side of asking: a subcommand that only reads
 * (`gh release view`, `kubectl get`, `terraform plan`) is not listed.
 */

const gated = (reason: string): RiskAssessment => ({
  risky: true,
  action: "other",
  reason,
  always: true,
});

/** Package managers with a subcommand that uploads a package: `npm publish`, `gem push`. */
const PUBLISHES: Record<string, readonly string[]> = {
  npm: ["publish"],
  pnpm: ["publish"],
  yarn: ["publish"],
  bun: ["publish"],
  cargo: ["publish"],
  gem: ["push"],
  poetry: ["publish"],
  twine: ["upload"],
};

/** Deploy and cluster tools with subcommands that change a live system. */
const DEPLOYS: Record<string, readonly string[]> = {
  vercel: ["deploy", "alias", "promote", "rollback", "remove", "rm"],
  netlify: ["deploy", "rm", "remove"],
  firebase: ["deploy"],
  fly: ["deploy", "destroy", "scale"],
  flyctl: ["deploy", "destroy", "scale"],
  heroku: ["deploy", "destroy"],
  wrangler: ["deploy", "publish", "delete", "rollback"],
  serverless: ["deploy", "remove"],
  sls: ["deploy", "remove"],
  kubectl: [
    "apply",
    "create",
    "delete",
    "replace",
    "patch",
    "rollout",
    "scale",
    "set",
    "annotate",
    "label",
    "drain",
    "cordon",
    "exec",
    "cp",
  ],
  helm: ["install", "upgrade", "uninstall", "rollback", "delete"],
  terraform: ["apply", "destroy", "import", "taint", "untaint"],
  pulumi: ["up", "destroy", "cancel", "refresh"],
  docker: ["push"],
  "docker-compose": ["push"],
};

/** `gh <group> <verb>` pairs that act on GitHub, not read it. */
const GH_WRITES: Record<string, readonly string[]> = {
  release: ["create", "upload", "delete", "edit"],
  workflow: ["run", "disable", "enable"],
  repo: ["create", "delete", "archive", "rename", "fork"],
  gist: ["create", "delete", "edit"],
  secret: ["set", "delete"],
  variable: ["set", "delete"],
  issue: ["create", "comment", "close", "reopen", "edit", "delete", "transfer", "lock", "unlock"],
  pr: ["create", "merge", "close", "reopen", "edit", "comment", "review", "ready"],
};

/**
 * The `gh` writes that only change the project's own issue and pull request pages, so Full
 * runs them there without asking (`fullApproves`). Everything else stays gated, merging into
 * the default branch, releases, workflow runs, secrets, repository changes and sign-ins
 * included, and so does every write that names another repository.
 */
const GH_OWN_REPO_WRITES: Record<string, readonly string[]> = {
  issue: ["create", "comment", "edit"],
  pr: ["create", "comment", "edit", "review", "ready"],
};

/** Sign-ins: starting a login flow hands a CLI the user's credentials (#50). */
const SIGN_INS: Record<string, readonly string[]> = {
  docker: ["login"],
  podman: ["login"],
  npm: ["login", "adduser"],
  pnpm: ["login"],
  cargo: ["login"],
  az: ["login"],
};

/** Two-word sign-ins (`gh auth login`, `gcloud auth login`): the words after the group. */
const SIGN_IN_GROUPS: Record<string, readonly string[]> = {
  gh: ["login", "refresh", "switch"],
  gcloud: ["login"],
};

/** Programs that run a database command, and the statements that destroy data. */
const DATABASES = new Set([
  "psql",
  "mysql",
  "mariadb",
  "sqlite3",
  "sqlite",
  "sqlcmd",
  "mongosh",
  "mongo",
  "redis-cli",
  "clickhouse-client",
  "duckdb",
]);

/** Statements that drop, truncate or rewrite stored data. */
const DESTRUCTIVE_SQL =
  /(?:^|["';\s(])(?:drop\s+(?:table|database|schema|index|user|view)|truncate\s|delete\s+from|alter\s+table|update\s+\w+\s+set|insert\s+into|create\s+(?:table|database|user)|grant\s|revoke\s|flushall|flushdb|shutdown|dropdatabase|drop\s*\(|deletemany|removeman)/i;

/** Database admin programs that drop something. */
const DB_ADMINS = new Set(["dropdb", "mysqladmin", "pg_dropcluster"]);

/** `redis-cli` commands that destroy data. */
const REDIS_WRITES = new Set(["del", "flushall", "flushdb", "shutdown", "config"]);

/** HTTP methods that change something on the other end. */
const WRITING_METHOD = /^(post|put|patch|delete)$/i;

/** Options that take the next word, so it is a value and not the subcommand. */
const VALUED = new Set([
  "-n",
  "--namespace",
  "-c",
  "--context",
  "-f",
  "--file",
  "-o",
  "--output",
  "-l",
  "--selector",
  "--kubeconfig",
  "--profile",
  "--region",
  "-C",
  "--prefix",
  "--dir",
  "--cwd",
  "-p",
  "--project",
  "--workspace",
  "-r",
  "--repo",
  "--hostname",
  "-chdir",
]);

/** The first word that isn't an option or an option's value: the subcommand. */
function subcommand(lower: string[]): string {
  for (let i = 0; i < lower.length; i += 1) {
    const word = lower[i] as string;
    if (word.startsWith("-")) {
      if (VALUED.has(word)) i += 1;
      continue;
    }
    return word;
  }
  return "";
}

/** Every word that isn't an option or an option's value, in order (`gh pr -R o/r merge`). */
function positionals(lower: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lower.length; i += 1) {
    const word = lower[i] as string;
    if (word.startsWith("-")) {
      if (VALUED.has(word)) i += 1;
      continue;
    }
    out.push(word);
  }
  return out;
}

/** An HTTP method given as `-X POST`, `-XPOST`, `--method POST` or `--method=POST`. */
function methodOf(lower: string[]): string {
  for (let i = 0; i < lower.length; i += 1) {
    const word = lower[i] as string;
    if (word === "-x" || word === "--method" || word === "--request") {
      return lower[i + 1] ?? "";
    }
    if (word.startsWith("--method=")) return word.slice("--method=".length);
    if (word.startsWith("--request=")) return word.slice("--request=".length);
    if (word.startsWith("-x") && !word.startsWith("--") && word.length > 2) return word.slice(2);
  }
  return "";
}

/** The repository a `gh` command names with `-R`/`--repo`, or undefined for the current one. */
function ghRepoOf(lower: readonly string[]): string | undefined {
  let repo: string | undefined;
  for (let i = 0; i < lower.length; i += 1) {
    const word = lower[i] as string;
    if (word === "-r" || word === "--repo") {
      if (lower[i + 1] !== undefined) repo = lower[i + 1];
      i += 1;
    } else if (word.startsWith("--repo=")) {
      repo = word.slice("--repo=".length);
    } else if (word.startsWith("-r") && !word.startsWith("--") && word.length > 2) {
      repo = word.slice(2);
    }
  }
  return repo;
}

/** `owner/repo` from a gh repository argument (a host may lead it), lower-cased. */
function repoSlug(repo: string): string {
  return repo.split("/").filter(Boolean).slice(-2).join("/").toLowerCase();
}

/** The host a gh repository argument names, if it leads with one (`github.com/o/r`). */
function repoHost(repo: string): string | undefined {
  const parts = repo.split("/").filter(Boolean);
  return parts.length > 2 ? parts[0]?.toLowerCase() : undefined;
}

/** `GH_REPO`/`GH_HOST` from the session's environment, or an assignment in the command. */
export interface GhEnv {
  repo?: string;
  host?: string;
}

/** `GH_REPO` and `GH_HOST` as the command would see them: its own assignments win. */
export function ghEnvOf(
  assigns: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): GhEnv {
  let repo = env?.GH_REPO;
  let host = env?.GH_HOST;
  for (const assign of assigns) {
    const repoMatch = /^GH_REPO=(.*)$/s.exec(assign);
    if (repoMatch) repo = repoMatch[1];
    const hostMatch = /^GH_HOST=(.*)$/s.exec(assign);
    if (hostMatch) host = hostMatch[1];
  }
  return { ...(repo !== undefined ? { repo } : {}), ...(host !== undefined ? { host } : {}) };
}

/**
 * True when the gh command acts on the project's own repository: no repository named (the
 * worktree's own), or the one named is `ownRepo`; on github.com (a `GH_HOST` or host in the
 * argument elsewhere is not the project's own).
 */
function ownGhRepo(named: string | undefined, ownRepo: string, env: GhEnv): boolean {
  if (env.host !== undefined && env.host.toLowerCase() !== "github.com") return false;
  if (named === undefined) return true;
  const host = repoHost(named);
  if (host !== undefined && host !== "github.com") return false;
  return repoSlug(named) === repoSlug(ownRepo);
}

/**
 * The risk of an action that leaves the machine or destroys data, or undefined. `bin` is the
 * command's program and `args` its words after it, with their case. `ownRepo` (`owner/repo`,
 * `RiskContext.ownRepo`) is the project's repository: `gh` writes to it that only touch its
 * issue and pull request pages are approved by Full's allow rule.
 */
export function externalAction(
  bin: string,
  args: string[],
  ownRepo?: string,
  ghEnv: GhEnv = {},
): RiskAssessment | undefined {
  const lower = args.map((a) => a.toLowerCase());
  const sub = subcommand(lower);
  const publishes = PUBLISHES[bin];
  // A dry run publishes nothing (`npm publish --dry-run`).
  if (publishes?.includes(sub) && !lower.includes("--dry-run")) {
    return gated(`${bin} ${sub} publishes, which can't be undone`);
  }
  if (bin === "dotnet" && lower[0] === "nuget" && lower[1] === "push") {
    return gated("Publishes a NuGet package, which can't be undone");
  }
  if (bin === "yarn" && lower[0] === "npm" && lower.includes("publish")) {
    return gated("Publishes a package, which can't be undone");
  }
  if (bin === "docker" && lower[0] === "compose" && lower.includes("push")) {
    return gated("Pushes images, which can't be undone");
  }
  const deploys = DEPLOYS[bin];
  if (deploys?.includes(sub)) {
    return gated(`${bin} ${sub} changes a live system`);
  }
  const signIns = SIGN_INS[bin];
  if (signIns?.includes(sub)) {
    return gated(`${bin} ${sub} signs in, which hands over the user's credentials`);
  }
  const authAt = lower.indexOf("auth");
  if (authAt >= 0 && SIGN_IN_GROUPS[bin]?.includes(lower[authAt + 1] ?? "")) {
    return gated(
      `${bin} auth ${lower[authAt + 1]} signs in, which hands over the user's credentials`,
    );
  }
  if (bin === "docker" && lower[0] === "image" && lower[1] === "push") {
    return gated("Pushes images, which can't be undone");
  }
  if (bin === "gh") {
    // Positionals, so a valued global flag (`gh pr -R o/r merge 1`) can't hide the verb.
    const words = positionals(lower);
    const group = words[0] ?? "";
    const verb = words[1] ?? "";
    if (GH_WRITES[group]?.includes(verb)) {
      const named = ghRepoOf(lower) ?? ghEnv.repo;
      const own = ownRepo !== undefined && ownGhRepo(named, ownRepo, ghEnv);
      if (own && GH_OWN_REPO_WRITES[group]?.includes(verb)) {
        return {
          risky: true,
          action: "other",
          reason: `Runs gh ${group} ${verb} in the project's own repository`,
          fullApproves: true,
        };
      }
      return gated(`Runs gh ${group} ${verb}, which acts outside this machine`);
    }
    // `gh api` with fields or a non-GET method sends a change, however it is spelled.
    if (words.includes("api")) {
      const method = methodOf(lower);
      const writes = lower.some((a) => /^(-f|--field|--raw-field|--input)(=|$)/.test(a));
      if (writes || (method && method !== "get")) return gated("Sends a change to GitHub's API");
    }
  }
  // `curl -d`, `wget --post-data`, PowerShell's `-Method Post`: data sent elsewhere.
  // Short options are case-sensitive: -d is data, -F a form, -T an upload, -f just "fail".
  if (bin === "curl") {
    const method = methodOf(lower);
    const writes =
      args.some((a) => /^(-d|-F|-T)/.test(a) || /^--(data|form|upload-file|json)/i.test(a)) ||
      WRITING_METHOD.test(method);
    if (writes) return gated("Sends data to another machine with curl");
  }
  if (bin === "wget" && lower.some((a) => a.startsWith("--post"))) {
    return gated("Sends data to another machine with wget");
  }
  if (
    bin === "invoke-restmethod" ||
    bin === "irm" ||
    bin === "invoke-webrequest" ||
    bin === "iwr"
  ) {
    const at = lower.indexOf("-method");
    const colon = lower.find((a) => a.startsWith("-method:"));
    const method = at >= 0 ? (lower[at + 1] ?? "") : colon ? colon.slice("-method:".length) : "";
    const body = lower.some((a) => a === "-body" || a.startsWith("-body:"));
    if (body || WRITING_METHOD.test(method)) return gated("Sends a change to another machine");
  }
  if (DB_ADMINS.has(bin) && (bin !== "mysqladmin" || lower.includes("drop"))) {
    return gated(`${bin} can destroy a database`);
  }
  if (DATABASES.has(bin)) {
    // `-readonly` opens SQLite without the ability to change anything.
    const readonly = bin.startsWith("sqlite") && lower.some((a) => /^--?readonly$/.test(a));
    // The verb after its flags (`redis-cli --raw del x`): positionals, not the first word.
    const redisWords = bin === "redis-cli" ? positionals(lower) : [];
    const redis =
      REDIS_WRITES.has(redisWords[0] ?? "") &&
      (redisWords[0] !== "config" || redisWords[1] === "set");
    if (!readonly && (redis || DESTRUCTIVE_SQL.test(args.join(" ")))) {
      return gated(`Runs a database command that can destroy data (${bin})`);
    }
  }
  return undefined;
}
