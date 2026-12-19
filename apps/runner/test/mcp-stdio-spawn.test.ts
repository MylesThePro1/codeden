import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { testMcpServer } from "../src/mcp/server-test";
import { McpStdioTransport } from "../src/mcp/stdio-transport";
import { isAlive } from "../src/process/tree";
import { removeDir, tempDir, waitUntil, write } from "./helpers";

const windows = process.platform === "win32";

function fullEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    ...extra,
  };
}

/**
 * A fake global-install shim: a `.cmd` batch file in a folder with a space, handing its
 * arguments to a Node script the way npm/pnpm shims do (`%*` re-parses them in cmd.exe).
 */
function fakeShim(name: string): { dir: string; shim: string; argsFile: string } {
  const dir = tempDir("codeden-shim-");
  const shimDir = join(dir, "shim dir");
  const argsFile = join(dir, "args.json");
  write(shimDir, `${name}.cmd`, `@echo off\r\nnode "%~dp0record.mjs" %*\r\n`);
  write(
    shimDir,
    "record.mjs",
    'import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.ARGS_FILE, JSON.stringify(process.argv.slice(2)));\n',
  );
  return { dir, shim: join(shimDir, `${name}.cmd`), argsFile };
}

describe("MCP stdio spawn", () => {
  it.skipIf(!windows)(
    "runs a .cmd shim with spaces and quotes in its path and arguments",
    async () => {
      const { dir, shim, argsFile } = fakeShim("fake-server");
      onTestFinished(() => removeDir(dir));
      const args = ["plain", "two words", 'say "hi"', "100%", "a&b"];
      const transport = new McpStdioTransport({
        command: shim,
        args,
        env: fullEnv({ ARGS_FILE: argsFile }),
        cwd: dir,
        onStderr: () => undefined,
      });
      await transport.start();
      await waitUntil(() => existsSync(argsFile));
      expect(JSON.parse(readFileSync(argsFile, "utf8"))).toEqual(args);
      const pid = transport.pid;
      await waitUntil(() => pid === null || !isAlive(pid));
      await transport.close();
    },
  );

  it.skipIf(!windows)("reports a command cmd.exe cannot run safely", async () => {
    const dir = tempDir("codeden-mcp-");
    onTestFinished(() => removeDir(dir));
    const result = await testMcpServer({
      spec: { type: "stdio", command: `"${process.execPath}"`, args: [] },
      cwd: dir,
      expandEnv: false,
      clientVersion: "test",
    });
    if (result.ok) throw new Error("expected the command to be rejected");
    expect(result.error).toContain("can't be run safely on Windows");
  });

  it("rejects a command that does not exist with ENOENT", async () => {
    const dir = tempDir("codeden-mcp-");
    onTestFinished(() => removeDir(dir));
    const transport = new McpStdioTransport({
      command: "codeden-no-such-tool-xyz",
      args: [],
      env: fullEnv(),
      cwd: dir,
      onStderr: () => undefined,
    });
    await expect(transport.start()).rejects.toMatchObject({ code: "ENOENT" });
  });
});
