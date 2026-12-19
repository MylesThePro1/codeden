import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GameEngineDetection, GameMachineReport, GameTool } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveGameCheck, runGameCheck } from "../src/game/check";
import { clearGameToolchainCache } from "../src/game/detect";
import { ProcessSupervisor } from "../src/process/supervisor";

const isWindows = process.platform === "win32";

const engine = (
  id: GameEngineDetection["engine"],
  overrides: Partial<GameEngineDetection> = {},
): GameEngineDetection => ({
  engine: id,
  projectFiles: [],
  tool: { path: `/bin/${id}`, version: null },
  build: id === "godot" ? "godot-headless" : id === "unity" ? "unity-batchmode" : "unreal-uat",
  reasons: [`${id} found.`],
  commands: [],
  ...overrides,
});

/** What resolution reads of the machine report. */
const machine = (
  engines: GameEngineDetection[],
  blender: GameTool | null = null,
): Pick<GameMachineReport, "engines" | "dcc"> => ({
  engines,
  dcc: { blender, reaper: null },
});

describe("game check command resolution", () => {
  const cwd = "/work/game";

  it("runs Godot headless with the preset and path as single arguments", () => {
    const resolved = resolveGameCheck(
      {
        engine: "godot",
        action: "export-release",
        preset: "Windows Desktop",
        output: "build/my game.exe",
      },
      cwd,
      machine([engine("godot")]),
    );
    expect(resolved).toEqual({
      run: {
        file: "/bin/godot",
        args: [
          "--headless",
          "--path",
          cwd,
          "--export-release",
          "Windows Desktop",
          "build/my game.exe",
        ],
      },
    });
  });

  it("resolves Godot import, project check and script actions", () => {
    const resolve = (config: Parameters<typeof resolveGameCheck>[0]) =>
      resolveGameCheck(config, cwd, machine([engine("godot")]));
    expect(resolve({ engine: "godot", action: "import" })).toMatchObject({
      run: { args: ["--headless", "--path", cwd, "--import"] },
    });
    expect(resolve({ engine: "godot", action: "check" })).toMatchObject({
      run: { args: ["--headless", "--path", cwd, "--quit"] },
    });
    expect(
      resolve({ engine: "godot", action: "script", script: "addons/gut/gut_cmdln.gd" }),
    ).toMatchObject({
      run: { args: ["--headless", "--path", cwd, "-s", "addons/gut/gut_cmdln.gd"] },
    });
  });

  it("resolves Blender headless scripts with their arguments", () => {
    const blender = { path: "/bin/blender", version: "Blender 5.3.0" };
    expect(
      resolveGameCheck(
        { engine: "blender", action: "python", script: "tools/lod.py", args: ["--ratio", "0.5"] },
        cwd,
        machine([], blender),
      ),
    ).toEqual({
      run: {
        file: "/bin/blender",
        args: ["--background", "--python", "tools/lod.py", "--", "--ratio", "0.5"],
      },
    });
    expect(
      resolveGameCheck(
        { engine: "blender", action: "python", script: "tools/lod.py", args: [] },
        cwd,
        machine([]),
      ),
    ).toMatchObject({
      unavailable: expect.arrayContaining([expect.stringMatching(/never installs DCC/)]),
    });
  });

  it("refuses with the detection reasons when the engine is unavailable", () => {
    const unity = engine("unity", {
      tool: null,
      build: "unavailable",
      reasons: ["Unity editor not found.", "CodeDen never installs Unity."],
    });
    const resolved = resolveGameCheck(
      { engine: "unity", action: "build", method: "Build.It" },
      cwd,
      machine([unity]),
    );
    expect(resolved).toMatchObject({
      unavailable: ["Unity editor not found.", "CodeDen never installs Unity."],
    });
  });

  it("resolves Unity batchmode and Unreal BuildCookRun argv", () => {
    const unity = resolveGameCheck(
      { engine: "unity", action: "build", method: "Build.Windows" },
      cwd,
      machine([engine("unity")]),
    );
    expect(unity).toMatchObject({
      run: {
        file: "/bin/unity",
        args: [
          "-batchmode",
          "-quit",
          "-nographics",
          "-projectPath",
          cwd,
          "-executeMethod",
          "Build.Windows",
          "-logFile",
          "-",
        ],
      },
    });
    const unreal = resolveGameCheck(
      {
        engine: "unreal",
        action: "build",
        platform: "Win64",
        configuration: "Shipping",
        output: "Build",
      },
      cwd,
      machine([engine("unreal", { projectFiles: ["MyGame.uproject"] })]),
    );
    expect(unreal).toMatchObject({
      run: {
        args: expect.arrayContaining([
          "BuildCookRun",
          `-project=${resolve(cwd, "MyGame.uproject")}`,
          "-platform=Win64",
          "-clientconfig=Shipping",
          `-archivedirectory=${resolve(cwd, "Build")}`,
        ]),
      },
    });
    expect(
      resolveGameCheck(
        { engine: "unreal", action: "build", output: "Build" },
        cwd,
        machine([engine("unreal")]),
      ),
    ).toMatchObject({ unavailable: expect.any(Array) });
  });
});

describe("game check execution", () => {
  let root: string;
  let project: string;
  let supervisor: ProcessSupervisor;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "codeden-game-check-"));
    project = join(root, "project");
    mkdirSync(project);
    writeFileSync(join(project, "project.godot"), "");
    if (isWindows) {
      writeFileSync(join(root, "godot.cmd"), "@echo off\r\necho fake godot %*\r\nexit /b 0\r\n");
    } else {
      const file = join(root, "godot");
      writeFileSync(file, '#!/bin/sh\necho "fake godot $@"\nexit 0\n');
      chmodSync(file, 0o755);
    }
    vi.stubEnv("PATH", root);
    clearGameToolchainCache();
    supervisor = new ProcessSupervisor();
  });

  afterEach(async () => {
    await supervisor.killAll();
    vi.unstubAllEnvs();
    clearGameToolchainCache();
    rmSync(root, { recursive: true, force: true });
  });

  it("streams a Godot check's output and reports its exit", async () => {
    const result = await runGameCheck({
      supervisor,
      cwd: project,
      config: { engine: "godot", action: "check" },
      timeoutMs: 30_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.output).toContain("fake godot");
    expect(result.output).toContain("--headless");
    expect(result.output).toContain("--quit");
  });

  it("streams a Blender headless script's output", async () => {
    if (isWindows) {
      writeFileSync(
        join(root, "blender.cmd"),
        "@echo off\r\necho fake blender %*\r\nexit /b 0\r\n",
      );
    } else {
      const file = join(root, "blender");
      writeFileSync(file, '#!/bin/sh\necho "fake blender $@"\nexit 0\n');
      chmodSync(file, 0o755);
    }
    clearGameToolchainCache();
    const result = await runGameCheck({
      supervisor,
      cwd: project,
      config: { engine: "blender", action: "python", script: "tools/lod.py", args: [] },
      timeoutMs: 30_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("fake blender");
    expect(result.output).toContain("--background");
    expect(result.output).toContain("tools/lod.py");
  });

  it("starts nothing when the engine is missing, and says why", async () => {
    rmSync(join(root, isWindows ? "godot.cmd" : "godot"), { force: true });
    clearGameToolchainCache();
    const result = await runGameCheck({
      supervisor,
      cwd: project,
      config: { engine: "godot", action: "check" },
      timeoutMs: 30_000,
    });
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/Nothing was started/);
    expect(result.output).toMatch(/never installs engines/);
  });
});
