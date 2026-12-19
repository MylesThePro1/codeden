import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearGameToolchainCache, detectGameToolchain } from "../src/game/detect";
import { detectMiddleware } from "../src/game/middleware";

const isWindows = process.platform === "win32";
let root: string;
let bin: string;

/** A fake tool: a .cmd on Windows (cross-spawn can run it), a shell script elsewhere. */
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

/** Detection with only this test's fake bin on PATH and no install-folder fallbacks. */
const detect = (cwd: string, refresh = false) =>
  detectGameToolchain(cwd, { refresh, installDirs: false });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codeden-game-"));
  bin = join(root, "bin");
  mkdirSync(bin);
  clearGameToolchainCache();
  // Only the fake bin: no real engine, DCC or template folders leak into the report.
  vi.stubEnv("PATH", bin);
  if (isWindows) vi.stubEnv("APPDATA", join(root, "appdata"));
  else vi.stubEnv("XDG_DATA_HOME", join(root, "data"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearGameToolchainCache();
  rmSync(root, { recursive: true, force: true });
});

describe("game toolchain detection", () => {
  it("detects a Godot project and its editor, with honest export-template reasons", async () => {
    fakeTool("godot", "4.8.stable.test");
    const cwd = project({ "project.godot": "config_version=5\n" });
    const report = await detect(cwd);
    const godot = report.engines.find((e) => e.engine === "godot");
    expect(godot?.projectFiles).toEqual(["project.godot"]);
    expect(godot?.build).toBe("godot-headless");
    expect(godot?.commands.map((c) => c.command)).toContain("godot --headless --path . --quit");
    expect(godot?.reasons.join(" ")).toMatch(/Godot editor found/);
    // A version probe (and so the export-template reason) only answers for a real executable;
    // a Windows .cmd fake is present but unverified, which is the honest state too.
    if (!isWindows) expect(godot?.reasons.join(" ")).toMatch(/export templates/);
  });

  it("names the Unity licence blocker when the editor is absent", async () => {
    const cwd = project({ "ProjectSettings/ProjectVersion.txt": "m_EditorVersion: 6000.5.0f1\n" });
    const report = await detect(cwd);
    const unity = report.engines.find((e) => e.engine === "unity");
    expect(unity?.build).toBe("unavailable");
    expect(unity?.reasons.join(" ")).toMatch(/never installs Unity/);
    expect(unity?.reasons.join(" ")).toMatch(/licence/);
  });

  it("detects Unreal from a .uproject and RunUAT on PATH", async () => {
    fakeTool("RunUAT", "unreal automation tool");
    const cwd = project({ "MyGame.uproject": "{}" });
    const report = await detect(cwd);
    const unreal = report.engines.find((e) => e.engine === "unreal");
    expect(unreal?.build).toBe("unreal-uat");
    expect(unreal?.commands[0]?.command).toContain("BuildCookRun");
    expect(unreal?.commands[0]?.command).toContain("MyGame.uproject");
  });

  it("recognizes other engines but refuses to pretend they build", async () => {
    const cwd = project({ "MyGame.yyp": "{}", "game.project": "[display]\nwidth = 960\n" });
    const report = await detect(cwd);
    expect(report.engines.find((e) => e.engine === "gamemaker")?.build).toBe("unavailable");
    expect(report.engines.find((e) => e.engine === "defold")?.build).toBe("unavailable");
    expect(report.engines.find((e) => e.engine === "gamemaker")?.reasons.join(" ")).toMatch(
      /never installs or licenses GameMaker/,
    );
  });

  it("detects Blender and git-lfs attributes without installing anything", async () => {
    fakeTool("blender", "Blender 5.3.0");
    const cwd = project({ ".gitattributes": "*.fbx filter=lfs diff=lfs merge=lfs -text\n" });
    const report = await detect(cwd);
    expect(report.dcc.blender).not.toBeNull();
    if (!isWindows) expect(report.dcc.blender?.version).toBe("Blender 5.3.0");
    expect(report.gitLfs.attributes).toBe(true);
    expect(report.notes.join(" ")).toMatch(/REAPER not found/);
  });

  it("caches a report for a minute and probes again on refresh", async () => {
    const cwd = project({ "project.godot": "" });
    const first = await detect(cwd);
    expect(first.engines.find((e) => e.engine === "godot")?.build).toBe("unavailable");
    fakeTool("godot", "4.8.stable.test");
    const cached = await detect(cwd);
    expect(cached.engines.find((e) => e.engine === "godot")?.build).toBe("unavailable");
    const fresh = await detect(cwd, true);
    expect(fresh.engines.find((e) => e.engine === "godot")?.build).toBe("godot-headless");
  });
});

describe("middleware presence", () => {
  it("recognizes SDK and service config by file presence only", () => {
    const found = detectMiddleware([
      "steam_appid.txt",
      "Wwise/Project.wproj",
      "Assets/UI/Hud.uxml",
      "EasyAntiCheat/eac.xml",
      "JoltPhysics/Jolt.h",
      "content/fmod/Desktop/Master.bank",
      "firebase.json",
      "workshop/upload.vdf",
    ]);
    expect(found.map((f) => f.id)).toEqual(
      expect.arrayContaining([
        "steamworks",
        "wwise",
        "unity-ui-toolkit",
        "eac",
        "jolt",
        "fmod",
        "firebase",
        "steam-workshop",
      ]),
    );
    for (const entry of found) {
      expect(entry.evidence.length).toBeGreaterThan(0);
      expect(entry.note).not.toBe("");
    }
  });
});
