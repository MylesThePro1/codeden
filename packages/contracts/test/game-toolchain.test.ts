import { describe, expect, it } from "vitest";
import {
  checkLabel,
  checksOf,
  GameCheckConfig,
  GameMachineReport,
  GameToolchainReport,
  GameToolchainResponse,
  gameBuildOf,
  gameCheckLabel,
  isGameCheck,
  isMinecraftCheck,
  ProjectConfigFile,
  RunnerCommand,
  RunnerCommandResults,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const machine = {
  cwd: "/work/game",
  engines: [
    {
      engine: "godot",
      projectFiles: ["project.godot"],
      tool: { path: "/usr/local/bin/godot", version: "4.8.stable.official" },
      build: "godot-headless",
      reasons: ["Godot editor found (4.8.stable.official): headless import runs."],
      commands: [{ label: "Import assets", command: "godot --headless --path . --import" }],
    },
    {
      engine: "unity",
      projectFiles: ["ProjectSettings/ProjectVersion.txt"],
      tool: null,
      build: "unavailable",
      reasons: ["Unity editor not found.", "CodeDen never installs Unity or manages its licence."],
      commands: [],
    },
  ],
  dcc: {
    blender: { path: "/usr/bin/blender", version: "Blender 5.3.0" },
    reaper: null,
  },
  gitLfs: { found: true, version: "git-lfs/3.7.1", attributes: false },
  middleware: [
    {
      id: "steamworks",
      label: "Steamworks",
      kind: "networking" as const,
      evidence: ["steam_appid.txt"],
      note: "Free SDK from Valve. The project owns its credentials.",
    },
  ],
  shaderCompilers: [
    { id: "glslang", label: "glslang", path: "/usr/bin/glslangValidator", version: null },
  ],
  profilers: [
    { id: "renderdoc", label: "RenderDoc", path: "/usr/bin/renderdoccmd", version: null },
  ],
  platforms: [
    {
      id: "devkitpro" as const,
      label: "devkitPro homebrew",
      projectFiles: ["Makefile"],
      tools: [{ id: "devkitpro-root", label: "devkitPro", path: "/opt/devkitpro", version: null }],
      reasons: ["devkitPro found at /opt/devkitpro."],
      commands: [{ label: "Build (Switch)", command: "make -j" }],
    },
  ],
  notes: ["Blender found: blender --background --python runs as a session command."],
  checkedAt: 1_734_280_000_000,
  cached: false,
};

const report = GameToolchainReport.parse({
  projectId: "p1",
  projectName: "Storefront game",
  dir: machine.cwd,
  gameBuild: gameBuildOf(GameMachineReport.parse(machine).engines),
  reasons: machine.engines[0]?.reasons ?? [],
  ...machine,
});

describe("game toolchain contracts", () => {
  it("round-trips a machine report, a project report and the game.detect runner command", () => {
    expect(roundTrip(GameMachineReport, machine)).toEqual(machine);
    expect(roundTrip(GameToolchainReport, report)).toEqual(report);
    expect(roundTrip(GameToolchainResponse, { reports: [report] }).reports).toHaveLength(1);
    expect(report.gameBuild).toBe("godot-headless");
    expect(roundTrip(RunnerCommand, { name: "game.detect", cwd: "/work/game" })).toEqual({
      name: "game.detect",
      cwd: "/work/game",
    });
    expect(
      roundTrip(RunnerCommand, { name: "game.detect", cwd: "/work/game", refresh: true }),
    ).toMatchObject({ refresh: true });
    expect(roundTrip(RunnerCommandResults["game.detect"], machine)).toEqual(machine);
    expect(GameMachineReport.safeParse({ ...machine, engines: "godot" }).success).toBe(false);
    expect(GameToolchainReport.safeParse({ ...report, gameBuild: "android-cli" }).success).toBe(
      false,
    );
  });

  it("reads a Godot export check from .codeden/project.json, and labels it", () => {
    const config = roundTrip(ProjectConfigFile, {
      checks: [
        {
          game: {
            engine: "godot",
            action: "export-release",
            preset: "Windows Desktop",
            output: "build/game.exe",
          },
          timeoutSec: 900,
        },
      ],
    });
    const [check] = checksOf(config);
    expect(check && isGameCheck(check)).toBe(true);
    expect(check && isMinecraftCheck(check)).toBe(false);
    expect(check && checkLabel(check)).toBe(
      'godot export-release "Windows Desktop" -> build/game.exe',
    );
    expect(gameCheckLabel({ engine: "godot", action: "check" })).toBe("godot check");
  });

  it("reads a Blender headless script check", () => {
    const config = roundTrip(ProjectConfigFile, {
      checks: [
        {
          game: {
            engine: "blender",
            action: "python",
            script: "tools/lod.py",
            args: ["--ratio", "0.5"],
          },
        },
      ],
    });
    const [check] = checksOf(config);
    expect(check && isGameCheck(check) && checkLabel(check)).toBe("blender python: tools/lod.py");
    expect(
      check && isGameCheck(check) && check.game.engine === "blender" && check.game.args,
    ).toEqual(["--ratio", "0.5"]);
  });

  it("rejects malformed game checks instead of guessing", () => {
    const bad = (game: unknown) => ProjectConfigFile.safeParse({ checks: [{ game }] }).success;
    expect(bad({ engine: "godot", action: "import" })).toBe(true);
    expect(bad({ engine: "godot", action: "script" })).toBe(false); // no script
    expect(bad({ engine: "godot", action: "script", script: "../evil.gd" })).toBe(false);
    expect(bad({ engine: "godot", action: "export-release", preset: "Windows" })).toBe(false);
    expect(bad({ engine: "godot", action: "export-release", output: "build/a.exe" })).toBe(false);
    expect(
      bad({ engine: "godot", action: "export-release", preset: "Windows", output: "C:\\a.exe" }),
    ).toBe(false);
    expect(bad({ engine: "godot", action: "build" })).toBe(false); // not a Godot action
    expect(bad({ engine: "blender", action: "python" })).toBe(false); // no script
    expect(bad({ engine: "unity", action: "build" })).toBe(false); // no method
    expect(
      bad({ engine: "unity", action: "build", method: "Build.It", testPlatform: "EditMode" }),
    ).toBe(false);
    expect(bad({ engine: "unity", action: "test", testPlatform: "EditMode" })).toBe(true);
    expect(bad({ engine: "unreal", action: "build", output: "Build" })).toBe(true);
    expect(bad({ engine: "unreal", action: "build" })).toBe(false); // no output
    expect(bad({ engine: "godot", action: "import", extra: 1 })).toBe(false); // strict
    expect(
      ProjectConfigFile.safeParse({
        checks: [
          { game: { engine: "godot", action: "import" }, minecraft: { jar: "a.jar", eula: true } },
        ],
      }).success,
    ).toBe(false);
    expect(
      GameCheckConfig.safeParse({ engine: "unreal", action: "cook", output: "Build" }).success,
    ).toBe(false);
  });
});
