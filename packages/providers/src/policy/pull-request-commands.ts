import { binName, CD, unwrap } from "./command-words";
import { asGhArgs, GITEA_ELSEWHERE, GITEA_VALUED } from "./gitea-pr-commands";
import { inlineScripts } from "./inline-scripts";
import { MAX_DEPTH } from "./ran-scripts";
import { parseShell, type ShellDialect, type SimpleCommand } from "./shell";

/** A command that opens a pull request, as far as its words say. */
export interface PullRequestCommand {
  /** The head branch it names (without the `owner:`); null when it names none or a variable. */
  head: string | null;
  /** The repository it names (`owner/repo`, or an address); null when it names none. */
  repo: string | null;
  /**
   * What may make it another repository's than the one of the folder it started in, when it names
   * none: the folders the line moves into first, and a host or repository it doesn't spell out.
   */
  moves: string[];
}

/** CLIs whose `pr create` opens a pull request. */
const PR_CLIS: ReadonlySet<string> = new Set(["gh", "gt", "tea"]);

/** Options of `pr create` (and those before it) that take a value. */
const PR_VALUED: ReadonlySet<string> = new Set(
  (
    "-a --assignee -B --base -b --body -F --body-file -H --head -l --label -m --milestone " +
    "-p --project --recover -r --reviewer -R --repo -T --template -t --title"
  )
    .split(" ")
    .concat(GITEA_VALUED),
);
/** Options of `api` that take a value. */
const API_VALUED: ReadonlySet<string> = new Set(
  (
    "--cache -F --field -H --header --hostname --input -q --jq -X --method -p --preview " +
    "-f --raw-field -R --repo -t --template"
  )
    .split(" ")
    .concat(GITEA_VALUED),
);
/** Options that choose the host or the folder. */
const ELSEWHERE = ["--hostname", ...GITEA_ELSEWHERE];
/** Variables that choose the repository or the host. */
const VARIABLE = /(?:^|:)(?:GH|GITEA_CLI|GITEA_INSTANCE)_(REPO|HOST|URL)=(.*)$/;

/** `gh api`'s endpoint for a repository's pull requests; one with a number after it is a read. */
const PULLS_ENDPOINT = /^(https?:\/\/.+?)?\/?repos\/([^/]+\/[^/]+)\/pulls$/;

/**
 * The pull requests a command line opens (`gh pr create`, `gh api` posting to a repository's
 * `pulls`), also through a shell (`bash -lc "…"`). The line is read the way a shell splits it, so
 * the same words in a quoted string, a heredoc or a file name don't count, and neither does
 * looking at a pull request (`gh pr view`, `gh pr list`), asking for help or `--web`, which only
 * opens the browser.
 */
export function pullRequestCommands(
  command: string,
  dialect: ShellDialect = "auto",
): PullRequestCommand[] {
  return read(command, dialect, 0, { repo: null, host: false, moves: [] });
}

/** What the commands before one set for it: the repository or a host in a variable, and `moves`. */
interface Before {
  repo: string | null;
  host: boolean;
  moves: string[];
}

function read(
  command: string,
  dialect: ShellDialect,
  depth: number,
  before: Before,
): PullRequestCommand[] {
  return flatten(parseShell(command, dialect)).flatMap((cmd) => {
    for (const word of cmd.words) {
      const [, name, value] = VARIABLE.exec(word) ?? [];
      if (name === "REPO") before.repo = value ?? null;
      else if (name) {
        before.host = true;
        before.moves.push(word);
      }
    }
    const { tokens, chdir } = unwrap(cmd.words);
    before.moves.push(...chdir);
    const [first, ...words] = tokens;
    if (!first) return [];
    const bin = binName(first);
    const args = asGhArgs(bin, words);
    if (CD.has(bin)) before.moves.push(args.at(-1) ?? "~");
    if (!PR_CLIS.has(bin)) {
      if (depth >= MAX_DEPTH) return [];
      return inlineScripts(bin, args, cmd).flatMap((s) =>
        read(s.text, s.dialect, depth + 1, before),
      );
    }
    const options = readArgs(args, PR_VALUED);
    const found =
      options.words[0] === "api" ? apiCall(readArgs(args, API_VALUED)) : prCreate(options);
    if (!found) return [];
    const repo = found.repo ?? before.repo;
    // On a host it doesn't spell out, `owner/repo` may be another repository.
    const sure = !before.host && found.moves.length === 0 ? known(repo) : null;
    return [
      {
        head: known(found.head)?.replace(/^[^:]*:/, "") ?? null,
        repo: sure,
        moves: [...before.moves, ...found.moves, ...(repo && !sure ? [repo] : [])],
      },
    ];
  });
}

/** A variable's, a file's or a placeholder's value isn't known, so such a word says nothing. */
const known = (word: string | null) => (word && !/^@|[$`{}]/.test(word) ? word : null);

/** Every simple command, those in substitutions, subshells and blocks included. */
function flatten(commands: SimpleCommand[]): SimpleCommand[] {
  return commands.flatMap((c) => [
    c,
    ...[...c.nested, ...(c.blocks ?? [])].flatMap((list) => flatten(list)),
  ]);
}

interface Args {
  /** The arguments that are neither options nor their values. */
  words: string[];
  has: (...names: string[]) => boolean;
  /** The values given for an option, under any of its names, in order. */
  values: (...names: string[]) => string[];
}

/** Split arguments as `gh` does: `-H x`, `-Hx`, `-dH x`, `--head x`, `--head=x`. */
function readArgs(args: string[], valued: ReadonlySet<string>): Args {
  const words: string[] = [];
  const options: Array<{ name: string; value: string }> = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg.startsWith("--")) {
      const [name = "", ...value] = arg.split("=");
      const next = value.length === 0 && valued.has(name);
      options.push({ name, value: next ? (args[++i] ?? "") : value.join("=") });
    } else if (arg.startsWith("-")) {
      for (let at = 1; at < arg.length; at += 1) {
        const name = `-${arg[at]}`;
        if (valued.has(name)) {
          options.push({ name, value: arg.slice(at + 1).replace(/^=/, "") || (args[++i] ?? "") });
          break;
        }
        options.push({ name, value: "" });
      }
    } else words.push(arg);
  }
  const given = (names: string[]) => options.filter((o) => names.includes(o.name));
  return {
    words,
    has: (...names) => given(names).length > 0,
    values: (...names) => given(names).map((o) => o.value),
  };
}

function prCreate({ words, has, values }: Args): PullRequestCommand | null {
  if (words[0] !== "pr" || (words[1] !== "create" && words[1] !== "new")) return null;
  if (has("--help", "-h", "--dry-run", "--web", "-w")) return null;
  return {
    head: values("--head", "-H").at(-1) ?? null,
    repo: values("--repo", "-R").at(-1) ?? null,
    moves: values(...ELSEWHERE),
  };
}

function apiCall({ words, has, values }: Args): PullRequestCommand | null {
  const [, host, repo] = PULLS_ENDPOINT.exec(words[1] ?? "") ?? [];
  if (!repo) return null;
  const method = values("--method", "-X").at(-1);
  const fields = ["-f", "-F", "--field", "--raw-field"];
  // Without a method, `gh api` posts as soon as it is given a field or a body.
  if (method ? method.toUpperCase() !== "POST" : !has(...fields, "--input")) return null;
  const head = values(...fields).findLast((f) => f.startsWith("head="));
  return {
    head: head?.slice("head=".length) ?? null,
    // `{owner}/{repo}` is the current folder's repository.
    repo: host || /[{:]/.test(repo) ? null : repo,
    moves: [...(host ? [host] : []), ...values(...ELSEWHERE)],
  };
}
