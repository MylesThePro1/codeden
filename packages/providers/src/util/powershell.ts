import { existsSync } from "node:fs";
import path from "node:path";

/** An environment value by name, matched without case (Windows names aren't case-sensitive). */
function value(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/** Windows' System32 folder, where its own tools live. */
export function system32(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const root = value(env, "SystemRoot") ?? value(env, "windir");
  return root ? path.join(root, "System32") : undefined;
}

/** A file under %SystemRoot%\System32 (Windows' own tools), when it exists. */
export function systemTool(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir = system32(env);
  if (!dir) return undefined;
  const file = path.join(dir, name.endsWith(".exe") ? name : `${name}.exe`);
  return existsSync(file) ? file : undefined;
}

/** Windows PowerShell's usual place, under %SystemRoot% (never left to PATH). */
export function systemPowershell(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dir = system32(env);
  if (!dir) return undefined;
  const file = path.join(dir, "WindowsPowerShell", "v1.0", "powershell.exe");
  return existsSync(file) ? file : undefined;
}

/** The first folder on PATH that holds `name`, as a full path; undefined when none does. */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dirs = (value(env, "Path") ?? "")
    .split(";")
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  for (const dir of dirs) {
    const file = path.join(dir, name);
    if (existsSync(file)) return file;
  }
  return undefined;
}

/**
 * The PowerShell to run Windows commands with (#15): the copy Windows ships, from %SystemRoot%
 * (a launcher can pass a PATH without PowerShell's folder), then `powershell.exe` on PATH,
 * then PowerShell 7 (`pwsh.exe`). Throws when there is none.
 */
export function powershell(env: NodeJS.ProcessEnv = process.env): string {
  const system = systemPowershell(env);
  if (system) return system;
  for (const name of ["powershell.exe", "pwsh.exe"]) {
    const found = onPath(name, env);
    if (found) return found;
  }
  throw new Error(
    "PowerShell was not found (looked in %SystemRoot%, then PATH for powershell.exe and pwsh.exe)",
  );
}
