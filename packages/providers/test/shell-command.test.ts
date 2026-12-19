import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultShell, shellArgs, windowsShell } from "../src/util/shell-command";

/** Choosing the terminal's shell (§12.1): pwsh first, then the PowerShell Windows ships. */
describe("windowsShell", () => {
  const dirs: string[] = [];
  const dir = (): string => {
    const made = mkdtempSync(join(tmpdir(), "codeden-shell-"));
    dirs.push(made);
    return made;
  };
  afterEach(() => {
    for (const made of dirs.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  it("prefers pwsh on PATH, then the Windows PowerShell Windows ships", () => {
    const bin = dir();
    writeFileSync(join(bin, "pwsh.exe"), "");
    expect(windowsShell({ PATH: bin, ProgramFiles: dir() })).toBe(join(bin, "pwsh.exe"));

    const system = dir();
    const bundled = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    mkdirSync(dirname(bundled), { recursive: true });
    writeFileSync(bundled, "");
    expect(windowsShell({ PATH: dir(), ProgramFiles: dir(), SystemRoot: system })).toBe(bundled);
  });

  it("falls back to the name when nothing is found", () => {
    expect(windowsShell({ PATH: dir(), ProgramFiles: dir(), SystemRoot: dir() })).toBe(
      "powershell.exe",
    );
  });
});

describe("defaultShell", () => {
  it("honours CODEDEN_SHELL and $SHELL", () => {
    expect(defaultShell({ CODEDEN_SHELL: "cmd.exe" }, "win32")).toBe("cmd.exe");
    expect(defaultShell({ SHELL: "/bin/zsh" }, "linux")).toBe("/bin/zsh");
    expect(defaultShell({}, "linux")).toBe("/bin/bash");
  });
});

describe("shellArgs", () => {
  it("keeps the profile in a terminal, and drops it for a command run", () => {
    expect(shellArgs("C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toEqual(["-NoLogo"]);
    expect(shellArgs("powershell.exe", { interactive: false })).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-NoLogo",
    ]);
    expect(shellArgs("cmd.exe")).toEqual([]);
    expect(shellArgs("/bin/bash")).toEqual([]);
  });
});
