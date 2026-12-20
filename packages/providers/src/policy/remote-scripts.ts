import { binName, unwrap } from "./command-words";
import type { SimpleCommand } from "./shell";

/**
 * Downloads piped into an interpreter that runs them (§11.2): `curl … | sh`,
 * `wget -qO- … | bash -s --`, `irm … | iex`, `curl … | cmd`, `curl … | python3 -`. An interpreter that gets
 * its program another way (`node -e '…'`, `python -c '…'`, `python -m json.tool`,
 * `node script.mjs`) only reads the download as data, so `curl … | node -e '…'` is not one.
 * Works on parsed commands, so a `|` inside quotes (`sed 's|a|b|'`) is not a pipe.
 */
export function pipesDownloadIntoInterpreter(list: SimpleCommand[]): boolean {
  let downloaded = false;
  for (const cmd of list) {
    if (!cmd.piped) downloaded = false;
    else if (downloaded && runsStdin(cmd)) return true;
    // Filters keep the download flowing: `curl … | tee log | sh` still runs it.
    if (downloads(cmd)) downloaded = true;
  }
  return false;
}

const DOWNLOADERS = new Set([
  "curl",
  "wget",
  "iwr",
  "irm",
  "invoke-webrequest",
  "invoke-restmethod",
]);

/** True when the command, or a substitution inside it, fetches something from the web. */
function downloads(cmd: SimpleCommand): boolean {
  if (DOWNLOADERS.has(binName(unwrap(cmd.words).tokens[0]))) return true;
  if (cmd.words.some((w) => /downloadstring/i.test(w))) return true;
  return cmd.nested.some((list) => list.some(downloads));
}

/** How an interpreter's flags decide where its program comes from. */
interface Interpreter {
  /** The flag's value is the program (`-c`, `-e`, `-m`, `-File`), so stdin is only data. */
  program(flag: string): boolean;
  /** The flag reads the program from stdin (`sh -s`). */
  stdin?(flag: string): boolean;
  /** The flag takes the next word as its value (`bash -o pipefail`, `node -r ./x.js`). */
  valued(flag: string): boolean;
}

const SHELL: Interpreter = {
  program: (f) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(f) || f === "--command",
  stdin: (f) => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(f),
  valued: (f) =>
    /^[-+][a-zA-Z]*[oO]$/.test(f) ||
    ["--rcfile", "--init-file", "-C", "--init-command"].includes(f),
};

const PYTHON: Interpreter = {
  program: (f) => /^-[bBdEiIOqsSuvxRP]*[cm]$/.test(f),
  valued: (f) => f === "-W" || f === "-X" || f === "--check-hash-based-pycs",
};

const NODE: Interpreter = {
  program: (f) => /^-(e|p|pe|ep)$/.test(f) || /^--(eval|print)(=|$)/.test(f),
  valued: (f) =>
    [
      "-r",
      "--require",
      "--import",
      "--loader",
      "--experimental-loader",
      "-C",
      "--conditions",
      "--input-type",
      "--env-file",
      "--title",
    ].includes(f),
};

const PERL: Interpreter = {
  program: (f) => /^-[acnpstuvwlTUW0-9]*[eE]$/.test(f),
  valued: (f) => f === "-I" || f === "-M" || f === "-m",
};

const RUBY: Interpreter = {
  program: (f) => /^-[nplacdvwys]*e$/.test(f),
  valued: (f) => ["-I", "-r", "-C", "-E"].includes(f),
};

const PHP: Interpreter = {
  program: (f) => /^-[rfBRFE]$/.test(f),
  valued: (f) => ["-c", "-d", "-z"].includes(f),
};

const PWSH_SWITCHES = new Set([
  "-noprofile",
  "-nop",
  "-nologo",
  "-nol",
  "-noninteractive",
  "-noni",
  "-noexit",
  "-noe",
  "-mta",
  "-sta",
  "-login",
  "-l",
  "-interactive",
  "-i",
]);

const POWERSHELL: Interpreter = {
  program: (f) => /^-(c|command|e|ec|encodedcommand|f|file)$/i.test(f),
  // Most PowerShell parameters take a value; assume an unknown one does.
  valued: (f) => !PWSH_SWITCHES.has(f.toLowerCase()),
};

/** `source file` and `. file` run the file in the current shell. */
const SOURCE: Interpreter = { program: () => false, valued: () => false };

const LUA: Interpreter = {
  program: (f) => f === "-e" || f === "--eval" || /^--eval=/.test(f),
  valued: (f) =>
    f === "-l" || f === "--library" || /^--library=/.test(f) || f === "-W" || f === "--warn",
};

const RSCRIPT: Interpreter = {
  program: (f) =>
    f === "-e" ||
    f === "--eval" ||
    /^--eval=/.test(f) ||
    f === "-f" ||
    f === "--file" ||
    /^--file=/.test(f),
  valued: (f) =>
    [
      "--default-packages",
      "--max-ppsize",
      "--encoding",
      "--restore",
      "--save",
      "--min-vsize",
      "--min-nsize",
      "--max-mem-size",
    ].some((v) => f === v || f.startsWith(`${v}=`)),
};

const INTERPRETERS = new Map<string, Interpreter>([
  ...["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "fish"].map(
    (b) => [b, SHELL] as [string, Interpreter],
  ),
  ["node", NODE],
  ["nodejs", NODE],
  ["perl", PERL],
  ["ruby", RUBY],
  ["php", PHP],
  ["pwsh", POWERSHELL],
  ["powershell", POWERSHELL],
  ["source", SOURCE],
  [".", SOURCE],
  ["lua", LUA],
  ["luajit", LUA],
  ["rscript", RSCRIPT],
]);

const interpreter = (bin: string): Interpreter | undefined =>
  INTERPRETERS.get(bin) ??
  (/^(python[\d.]*|py|pypy3?)$/.test(bin) ? PYTHON : undefined) ??
  (bin.toLowerCase() === "rscript" ? RSCRIPT : undefined);

/** A program argument that means "read the program from stdin". */
const isStdin = (arg: string | undefined): boolean =>
  arg === undefined || arg === "-" || arg === "/dev/stdin" || arg === "/proc/self/fd/0";

/**
 * True when the command runs what it reads on stdin as code: an interpreter given no program
 * (no `-c`/`-e` code, module or script file), or told to read it from stdin (`-`, `sh -s`).
 */
export function runsStdin(cmd: SimpleCommand): boolean {
  const { tokens } = unwrap(cmd.words);
  return runsStdinTokens(tokens);
}

export function runsStdinTokens(tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const bin = binName(tokens[0]);

  if (bin === "iex" || bin === "invoke-expression") return true;
  // cmd runs the lines it reads unless `/c` gives it a command (#550). `/k` runs its command,
  // if any, and then goes on reading.
  if (bin === "cmd") return !tokens.slice(1).some((a) => /^\/\/?c$/i.test(a));
  // `at now` and `batch` read the commands they schedule on stdin, unless `-f` names a file or
  // they only list, show or remove jobs (`-l`, `-c`, `-r`, `-d`).
  if (bin === "at" || bin === "batch") {
    return !tokens.slice(1).some((a) => /^-[a-zA-Z]*[fclrd]/.test(a));
  }

  // bun: reads stdin for `bun -` or `bun run -`.
  if (bin === "bun") {
    const args = tokens.slice(1);
    if (args.length === 0) return false;
    if ((args[0] as string) === "-") return true;
    if ((args[0] as string) === "run") {
      // skip valued flags after `run`
      let i = 1;
      while (
        i < args.length &&
        (args[i] as string).startsWith("-") &&
        (args[i] as string).length > 1
      ) {
        // valued flags: --preload, -r, --eval (handled below), etc. Treat unknown as switch.
        if (/^--(preload|require|import|conditions|port|filter)=/.test(args[i] as string)) {
          i += 1;
        } else if (
          ["--preload", "--require", "--import", "-r", "--eval", "-e", "--print", "-p"].includes(
            args[i] as string,
          )
        ) {
          i += 2;
        } else {
          i += 1;
        }
      }
      if (i >= args.length) return false;
      return isStdin(args[i] as string);
    }
    // bun -e 'code' reads the code from the arg, not stdin.
    if (args[0] === "-e" || args[0] === "--eval") return false;
    return false;
  }

  // deno: reads stdin for `deno run -`.
  if (bin === "deno") {
    const args = tokens.slice(1);
    if (args.length === 0) return false;
    if (args[0] === "run") {
      let i = 1;
      while (
        i < args.length &&
        (args[i] as string).startsWith("-") &&
        (args[i] as string).length > 1
      ) {
        if (
          /^--(allow-[a-z-]+|unstable|no-check|no-remote|cached-only|reload|lock|lock-write|import-map|config|tsconfig|env-file|node-modules-dir|vendor|no-npm|npm-registry-url|location|seed|v8-flags|inspect|inspect-brk|inspect-wait|prof|prof-flamegraph|coverage|doc|watch|hot|no-check-remote|no-lock|reload-all|reload-mod|reload-js|reload-all-types|lockfile-only)=/.test(
            args[i] as string,
          )
        ) {
          i += 1;
        } else if (
          [
            "--allow-read",
            "--allow-write",
            "--allow-net",
            "--allow-env",
            "--allow-run",
            "--allow-ffi",
            "--allow-sys",
            "--allow-hrtime",
            "--reload",
            "--lock",
            "--import-map",
            "--config",
            "--tsconfig",
            "--env-file",
            "--location",
            "--seed",
            "--v8-flags",
            "--inspect",
            "--inspect-brk",
            "--inspect-wait",
            "--prof",
            "--prof-flamegraph",
            "--coverage",
            "--unstable",
          ].includes(args[i] as string)
        ) {
          // some take values, some are switches; assume unknown single takes value if next not flag
          if (i + 1 < args.length && !(args[i + 1] as string).startsWith("-")) i += 2;
          else i += 1;
        } else {
          i += 1;
        }
      }
      if (i >= args.length) return false;
      return isStdin(args[i] as string);
    }
    return false;
  }

  // ssh: reads stdin when there is no remote command, or the remote command itself reads stdin.
  if (bin === "ssh") {
    const args = tokens.slice(1);
    const SSH_VALUED = new Set([
      "-p",
      "-i",
      "-l",
      "-F",
      "-o",
      "-L",
      "-R",
      "-D",
      "-W",
      "-w",
      "-J",
      "-S",
      "-E",
      "-e",
      "-c",
      "-m",
      "-O",
      "-Q",
      "-I",
      "-B",
      "-b",
      "-P",
    ]);
    const sshValued = (f: string): boolean => {
      const low = f.toLowerCase();
      if (SSH_VALUED.has(low)) return true;
      // attached value, e.g. -p22
      if (f.length > 2 && SSH_VALUED.has(`-${(f[1] as string).toLowerCase()}`)) return true;
      return false;
    };
    let i = 0;
    while (
      i < args.length &&
      (args[i] as string).startsWith("-") &&
      (args[i] as string).length > 1 &&
      (args[i] as string) !== "--"
    ) {
      if (sshValued(args[i] as string)) i += 2;
      else i += 1;
    }
    if (i < args.length && (args[i] as string) === "--") i += 1;
    if (i >= args.length) return false; // no host
    i += 1; // skip host
    const remote = args.slice(i);
    if (remote.length === 0) return true;
    return runsStdinTokens(remote);
  }

  const spec = interpreter(bin);
  if (!spec) return false;
  // interpreter bin case-insensitive for Rscript
  const specResolved = spec ?? (bin.toLowerCase() === "rscript" ? RSCRIPT : undefined);
  if (!specResolved) return false;
  const s = specResolved;

  const args = tokens.slice(1);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string as string;
    if (arg === "--") return isStdin(args[i + 1] as string);
    // The first word that isn't a flag is the script file (or PowerShell's command text).
    if (!/^[-+]./.test(arg)) return isStdin(arg);
    if (s.stdin?.(arg)) return true;
    if (s.program(arg)) return !arg.includes("=") && isStdin(args[i + 1] as string);
    if (s.valued(arg)) i += 1;
  }
  return true;
}
