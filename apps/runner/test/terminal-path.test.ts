import { defaultShell, refreshProcessPath, shellArgs, shellSyntax } from "@codeden/providers";
import { afterEach, describe, expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";
import { loadPty, TerminalHost } from "../src/pty/terminal-host";
import { removeDir, tempDir, waitUntil } from "./helpers";

/**
 * The embedded terminal's environment (owner directive 2026-12-14): the shell CodeDen starts
 * must see the user's real PATH, so `where node`, `node --version` and the pnpm scripts that
 * call node, vite or tsdown work. Before the fix the default Windows shell could not even be
 * resolved from a launcher's PATH, and a minimal PATH was never completed from the registry.
 *
 * The probe runs non-interactively in the pty and prints short values only: an interactive
 * PowerShell redraws its input line, and a long line wraps in the console buffer, so both
 * would make the test read fragments.
 */

const ptyAvailable = loadPty() !== null;

/** The probe as one command line for `shell`: PATH's length, the node found and its version. */
function probeLine(shell: string): string {
  switch (shellSyntax(shell)) {
    case "powershell":
      return [
        `Write-Output "CD_PATH_LEN=$($env:PATH.Length)"`,
        `Write-Output "CD_NODE=$((Get-Command node -ErrorAction SilentlyContinue).Source)"`,
        `Write-Output "CD_VER=$(node --version 2>&1)"`,
        `Write-Output "CD_END"`,
      ].join("; ");
    case "cmd":
      return `echo CD_PATH_LEN=%PATH% & node --version & echo CD_END`;
    case "posix":
      return `echo "CD_PATH_LEN=\${#PATH}"; echo "CD_NODE=$(command -v node)"; echo "CD_VER=$(node --version 2>&1)"; echo CD_END`;
  }
}

/** Arguments that run the probe in `shell` and exit. */
function probeArgs(shell: string, line: string): string[] {
  switch (shellSyntax(shell)) {
    case "powershell":
      return [...shellArgs(shell, { interactive: false }), "-Command", line];
    case "cmd":
      return ["/d", "/s", "/c", line];
    case "posix":
      return ["-c", line];
  }
}

/** The last match of `pattern` in `output`, ignoring what the shell echoed as it was typed. */
function last(output: string, pattern: RegExp): string | null {
  let found: string | null = null;
  for (const match of output.matchAll(pattern)) found = match[1] ?? null;
  return found;
}

/** Open a terminal, run the probe in it, and return what the child shell saw. */
async function probe(): Promise<{
  syntax: string;
  path: string;
  node: string | null;
  version: string | null;
}> {
  const shell = defaultShell();
  const syntax = shellSyntax(shell);
  const cwd = tempDir("codeden-terminal-");
  let output = "";
  const host = new TerminalHost({
    supervisor: new ProcessSupervisor(),
    emit: () => {},
    stream: (stream) => {
      if (stream.kind === "pty.output") output += stream.data;
    },
  });
  try {
    host.open({
      name: "pty.open",
      ptyId: "pty-test",
      cwd,
      cols: 200,
      rows: 30,
      args: probeArgs(shell, probeLine(shell)),
    });
    // The end marker, not the exit: ConPTY can report the exit before its last output.
    await waitUntil(() => output.includes("CD_END"), 30_000);
    return {
      syntax,
      // PowerShell and POSIX shells print PATH's length; cmd has no cheap length, so its PATH.
      path: last(output, /CD_PATH_LEN=([^\r\n]+)/g) ?? "",
      node: last(output, /CD_NODE=([^\r\n]+)/g),
      version: last(output, /CD_VER=(v\d+\.\d+\.\d+)/g) ?? last(output, /(v\d+\.\d+\.\d+)/g),
    };
  } finally {
    await host.closeAll();
    removeDir(cwd);
  }
}

describe.skipIf(!ptyAvailable)("embedded terminal environment", () => {
  const saved = new Map<string, string | undefined>();
  const setEnv = (name: string, value: string) => {
    if (!saved.has(name)) saved.set(name, process.env[name]);
    process.env[name] = value;
  };
  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    saved.clear();
  });

  it("gives the shell a non-empty PATH where node resolves and runs", async () => {
    const seen = await probe();
    expect(seen.path.length).toBeGreaterThan(0);
    if (seen.syntax !== "cmd") expect(seen.node).toBeTruthy();
    expect(seen.version).toMatch(/v\d+\./);
  }, 60_000);

  it.skipIf(process.platform !== "win32")(
    "completes a launcher's minimal PATH from the registry, the way a terminal starts",
    async () => {
      const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
      setEnv("Path", `${systemRoot}\\System32`);
      await refreshProcessPath();
      const seen = await probe();
      expect(seen.path.length).toBeGreaterThan(0);
      if (seen.syntax !== "cmd") expect(seen.node).toBeTruthy();
      expect(seen.version).toMatch(/v\d+\./);
    },
    60_000,
  );
});

/** The same environment in the runner's own shells (setup, checks, background commands). */
describe("runner shell environment", () => {
  it("finds and runs node", async () => {
    const supervisor = new ProcessSupervisor();
    let output = "";
    const result = await supervisor.runShell("node --version", {
      cwd: tempDir("codeden-shell-"),
      timeoutMs: 30_000,
      onOutput: (chunk) => {
        output += chunk;
      },
    });
    expect(result.exitCode).toBe(0);
    expect(output).toMatch(/v\d+\./);
  }, 60_000);
});
