import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { processTable } from "../src/process/table";
import { listDescendants } from "../src/process/tree";
import { endProcessesInside } from "../src/process/worktree-processes";
import { removeDir, tempDir, waitUntil } from "./helpers";

/**
 * PowerShell is how CodeDen reads the process table on Windows. Its folder is not always on
 * PATH (a launcher can pass its own PATH), so CodeDen must find it from %SystemRoot% first
 * (#15): otherwise a session's leftover processes are never seen.
 */
const windows = process.platform === "win32";

describe.skipIf(!windows)("reading the process table without PowerShell on PATH", () => {
  const originalPath = process.env.PATH;
  const dirs: string[] = [];

  afterEach(() => {
    process.env.PATH = originalPath;
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  /** A PATH with nothing on it, so PowerShell can only be found outside PATH. */
  function withoutPowershell(): void {
    const dir = tempDir("codeden-no-powershell-");
    dirs.push(dir);
    process.env.PATH = dir;
  }

  it("still lists processes, from the full SystemRoot path", async () => {
    withoutPowershell();
    const rows = await processTable();
    expect(rows.some((row) => row.pid === process.pid)).toBe(true);
    await expect(listDescendants(process.pid)).resolves.toBeInstanceOf(Array);
  });

  it("ends a session's leftover processes, and nobody else's", async () => {
    const inside = tempDir("codeden-leftover-");
    const sibling = tempDir("codeden-sibling-");
    const home = tempDir("codeden-home-");
    dirs.push(inside, sibling, home);
    const hold = "setInterval(() => {}, 1000)";
    writeFileSync(join(inside, "server.js"), hold);
    writeFileSync(join(sibling, "server.js"), hold);
    const start = (cwd: string) => {
      const child = spawn(process.execPath, [join(cwd, "server.js")], { cwd, stdio: "ignore" });
      const state = { exited: false };
      child.once("exit", () => {
        state.exited = true;
      });
      return { child, state };
    };
    const leftover = start(inside);
    const other = start(sibling);
    try {
      withoutPowershell();
      const ended = await endProcessesInside(inside, { home });
      expect(ended).toContain(leftover.child.pid);
      expect(ended).not.toContain(other.child.pid);
      await waitUntil(() => leftover.state.exited, 15_000);
      expect(other.state.exited).toBe(false);
    } finally {
      for (const p of [leftover, other]) p.child.kill();
      await waitUntil(() => [leftover, other].every((p) => p.state.exited), 15_000);
    }
  });
});
