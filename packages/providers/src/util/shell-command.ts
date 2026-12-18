import { existsSync } from "node:fs";
import path from "node:path";
import { onPath, systemPowershell } from "./powershell";

/**
 * The interactive shell CodeDen's terminals run (§12.1): `CODEDEN_SHELL`, else PowerShell on
 * Windows and the user's `$SHELL` elsewhere. Shared by the runner, which starts terminals,
 * and the server, which writes commands to type into them.
 */
export function defaultShell(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (env.CODEDEN_SHELL) return env.CODEDEN_SHELL;
  if (platform === "win32") return windowsShell(env);
  return env.SHELL || "/bin/bash";
}

/**
 * Windows' shell: PowerShell 7 (`pwsh.exe`) when it is installed, on PATH or in its default
 * `%ProgramFiles%\PowerShell\7`, else the Windows PowerShell that ships with Windows. A full
 * path is preferred, because node-pty resolves a bare name on PATH only, and a launcher's PATH
 * may lack either folder.
 */
export function windowsShell(env: NodeJS.ProcessEnv = process.env): string {
  const installed = path.win32.join(
    env.ProgramFiles || "C:\\Program Files",
    "PowerShell",
    "7",
    "pwsh.exe",
  );
  const pwsh = onPath("pwsh.exe", env) ?? (existsSync(installed) ? installed : undefined);
  if (pwsh) return pwsh;
  return systemPowershell(env) ?? onPath("powershell.exe", env) ?? "powershell.exe";
}

export interface ShellArgsOptions {
  /**
   * An interactive terminal (the default): the user's profile loads, as in a real terminal,
   * so aliases, the prompt and the PATH it sets are there. `false` for a command run: no
   * profile, no prompt, so it can't change the command's behavior or output.
   */
  interactive?: boolean;
}

/**
 * Arguments to start `shell` with. PowerShell gets `-NoLogo` (no banner), and a
 * non-interactive run `-NoProfile -NonInteractive` as well. Other shells take none.
 */
export function shellArgs(shell: string, opts: ShellArgsOptions = {}): string[] {
  if (shellSyntax(shell) !== "powershell") return [];
  return opts.interactive === false ? ["-NoProfile", "-NonInteractive", "-NoLogo"] : ["-NoLogo"];
}

/** How a shell parses a command line. */
export type ShellSyntax = "powershell" | "cmd" | "posix";

/** The syntax family of a shell, by its file name. */
export function shellSyntax(shell: string): ShellSyntax {
  const base = path.win32
    .basename(shell)
    .toLowerCase()
    .replace(/\.exe$/, "");
  if (base === "powershell" || base === "pwsh") return "powershell";
  if (base === "cmd") return "cmd";
  return "posix";
}

/** Words each shell takes literally without quotes. */
const PLAIN: Record<ShellSyntax, RegExp> = {
  powershell: /^[\w@%+=:,./\\-]+$/,
  cmd: /^[\w@+=:,./\\-]+$/,
  posix: /^[\w@%+=:,./-]+$/,
};

/** Quote one word so `shell` passes it through unchanged. */
export function quoteForShell(word: string, syntax: ShellSyntax): string {
  if (word !== "" && PLAIN[syntax].test(word)) return word;
  switch (syntax) {
    case "powershell":
      return `'${word.replace(/'/g, "''")}'`;
    case "cmd":
      // Quotes are not allowed inside a Windows file name or these arguments.
      return `"${word.replace(/"/g, "")}"`;
    case "posix":
      return `'${word.replace(/'/g, `'\\''`)}'`;
  }
}

/**
 * A command line that runs `program` (a full path) with `args` when typed into `shell`, e.g.
 * `& 'C:\Users\x\.local\bin\claude.exe' auth login` in PowerShell, `"C:\...\claude.exe" auth
 * login` in cmd and `'/home/x/.local/bin/claude' auth login` in POSIX shells. A bare command
 * name is left as it is.
 */
export function shellCommandLine(shell: string, program: string, args: readonly string[]): string {
  const syntax = shellSyntax(shell);
  const isPath = program.includes("/") || program.includes("\\");
  const head = isPath
    ? syntax === "powershell"
      ? `& '${program.replace(/'/g, "''")}'`
      : syntax === "cmd"
        ? `"${program}"`
        : quoteForShell(program, "posix")
    : program;
  return [head, ...args.map((a) => quoteForShell(a, syntax))].join(" ");
}
