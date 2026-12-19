import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearRobloxToolchainCache, detectRobloxToolchain } from "../src/roblox/detect";

const isWindows = process.platform === "win32";
let root: string;
let bin: string;

/** A fake tool: a .cmd on Windows, a shell script elsewhere. */
function fakeTool(name: string, output: string): void {
  if (isWindows) {
    writeFileSync(join(bin, `${name}.cmd`), `@echo off\r\necho ${output}\r\nexit /b 0\r\n`);
  } else {
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\necho "${output}"\nexit 0\n`);
    chmodSync(file, 0o755);
  }
}

function project(files: Record<string, string>): string {
  const dir = join(root, "project");
  mkdirSync(dir, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

/** Detection with only this test's fake bin on PATH. */
const detect = (cwd: string, refresh = false) => detectRobloxToolchain(cwd, { refresh });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codeden-roblox-"));
  bin = join(root, "bin");
  mkdirSync(bin);
  clearRobloxToolchainCache();
  // Only the fake bin: no real tool leaks into the report.
  vi.stubEnv("PATH", bin);
  // No Studio install leaks in from the real machine on Windows.
  vi.stubEnv("LOCALAPPDATA", join(root, "appdata"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearRobloxToolchainCache();
  rmSync(root, { recursive: true, force: true });
});

describe("Roblox toolchain detection", () => {
  it("names rojo-luau-ready when Rojo and a Luau CLI are on PATH", async () => {
    fakeTool("rojo", "Rojo 7.5.1");
    fakeTool("luau", "Luau 0.700");
    const cwd = project({ "default.project.json": "{}", "src/shared/main.luau": "return 1" });
    const report = await detect(cwd);
    expect(report.state).toBe("rojo-luau-ready");
    expect(report.projectFiles).toContain("default.project.json");
    expect(report.tools.map((t) => t.id)).toEqual(["rojo", "luau"]);
    // A Windows .cmd fake is found but its version stays unverified (execFile refuses it).
    if (!isWindows) expect(report.tools.find((t) => t.id === "rojo")?.version).toBe("Rojo 7.5.1");
  });

  it("names the one tool it has and not the other", async () => {
    fakeTool("rojo", "Rojo 7.5.1");
    const cwd = project({});
    expect((await detect(cwd)).state).toBe("rojo-only");
    rmSync(join(bin, isWindows ? "rojo.cmd" : "rojo"));
    fakeTool("luau-analyze", "Luau analyze");
    expect((await detect(cwd, true)).state).toBe("luau-only");
  });

  it("reports project-only when Roblox files are there but no tool is", async () => {
    const cwd = project({ "default.project.json": "{}", "game.rbxlx": "<roblox/>" });
    const report = await detect(cwd);
    expect(report.state).toBe("project-only");
    expect(report.projectFiles).toEqual(["default.project.json", "game.rbxlx"]);
    expect(report.notes.join(" ")).toMatch(/nothing can build or check/);
  });

  it("reports editor tooling without changing the state", async () => {
    fakeTool("stylua", "stylua 2.1.0");
    const cwd = project({ "stylua.toml": "column_width = 100" });
    const report = await detect(cwd);
    expect(report.state).toBe("project-only");
    expect(report.tools.map((t) => t.id)).toEqual(["stylua"]);
    expect(report.notes.join(" ")).toMatch(/does not change the state/);
  });

  it("reports nothing-detected in an empty folder and never installs", async () => {
    const report = await detect(project({}));
    expect(report.state).toBe("nothing-detected");
    expect(report.tools).toEqual([]);
    expect(report.notes.join(" ")).toMatch(/never installs/);
  });

  it("caches a report for a minute and probes again on refresh", async () => {
    const cwd = project({});
    expect((await detect(cwd)).state).toBe("nothing-detected");
    fakeTool("rojo", "Rojo 7.5.1");
    const cached = await detect(cwd);
    expect(cached.cached).toBe(true);
    expect(cached.state).toBe("nothing-detected");
    const fresh = await detect(cwd, true);
    expect(fresh.cached).toBe(false);
    expect(fresh.state).toBe("rojo-only");
  });
});
