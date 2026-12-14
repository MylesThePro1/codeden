import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { powershell, systemPowershell } from "../src/util/powershell";

/** Finding PowerShell (#15): %SystemRoot% first, then PATH, then PowerShell 7. */
describe("powershell", () => {
  const dirs: string[] = [];
  const dir = (): string => {
    const made = mkdtempSync(join(tmpdir(), "codeden-powershell-"));
    dirs.push(made);
    return made;
  };
  const file = (dir: string, name: string): string => {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    return path;
  };
  afterEach(() => {
    for (const made of dirs.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  it("prefers the copy Windows ships, then PATH, then pwsh", () => {
    const root = dir();
    const bundled = file(root, join("System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
    const path = dir();
    const onPath = file(path, "powershell.exe");
    expect(systemPowershell({ SystemRoot: root })).toBe(bundled);
    expect(powershell({ SystemRoot: root, PATH: path })).toBe(bundled);

    const noBundled = dir();
    expect(powershell({ SystemRoot: noBundled, PATH: path })).toBe(onPath);

    const pwsh = dir();
    const pwshExe = file(pwsh, "pwsh.exe");
    expect(powershell({ SystemRoot: noBundled, PATH: pwsh })).toBe(pwshExe);
  });

  it("throws, naming what it looked for, when there is no PowerShell", () => {
    expect(() => powershell({ SystemRoot: dir(), PATH: "" })).toThrow(
      /powershell\.exe and pwsh\.exe/,
    );
  });
});
