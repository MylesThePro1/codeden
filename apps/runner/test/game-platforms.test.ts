import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectPlatforms } from "../src/game/platforms";

let root: string;

const touch = (path: string, content = "") => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codeden-platforms-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** An environment that sees no real install: only what the test creates. */
function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PATH: join(root, "empty-bin"),
    ProgramFiles: join(root, "program-files"),
    "ProgramFiles(x86)": join(root, "program-files-x86"),
    ...extra,
  };
}

describe("platform toolchains", () => {
  it("detects a devkitPro tree and the Switch build it enables", () => {
    const devkit = join(root, "devkitpro");
    touch(join(devkit, "tools", "bin", "dkp-pacman"));
    touch(join(devkit, "devkitA64", "bin", "aarch64-none-elf-gcc"));
    touch(join(devkit, "devkitPPC", "bin", "powerpc-eabi-gcc"));
    touch(join(root, "project", "Makefile"), "include $(DEVKITPRO)/libnx/switch_rules\n");
    const found = detectPlatforms(
      join(root, "project"),
      ["Makefile"],
      cleanEnv({ DEVKITPRO: devkit }),
    );
    const devkitPro = found.find((p) => p.id === "devkitpro");
    expect(devkitPro?.tools.map((t) => t.id)).toEqual(
      expect.arrayContaining(["devkitpro-root", "dkp-pacman", "devkitA64", "devkitPPC"]),
    );
    expect(devkitPro?.projectFiles).toEqual(["Makefile"]);
    expect(devkitPro?.commands.map((c) => c.command)).toContain("make -j");
    expect(devkitPro?.reasons.join(" ")).toMatch(/Switch homebrew project/);
  });

  it("names the devkitPro blocker and the NDA boundary when the toolchain is absent", () => {
    touch(join(root, "project", "CMakeLists.txt"), "include(wut.cmake)\n");
    const found = detectPlatforms(join(root, "project"), ["CMakeLists.txt"], cleanEnv());
    const devkitPro = found.find((p) => p.id === "devkitpro");
    expect(devkitPro?.tools).toEqual([]);
    expect(devkitPro?.reasons.join(" ")).toMatch(/never installs toolchains/);
    expect(devkitPro?.reasons.join(" ")).toMatch(/NDA material and need a devkit/);
    expect(devkitPro?.reasons.join(" ")).toMatch(/powerpc-eabi-cmake/);
  });

  it("detects the Xbox GDK, its Windows SDK and the GDKX boundary", () => {
    const gdk = join(root, "gdk");
    mkdirSync(gdk, { recursive: true });
    touch(
      join(root, "program-files-x86", "Windows Kits", "10", "Include", "10.0.22621.0", ".keep"),
    );
    const found = detectPlatforms(
      join(root, "project"),
      ["MicrosoftGame.config"],
      cleanEnv({ GameDK: gdk }),
    );
    const xbox = found.find((p) => p.id === "xbox-gdk");
    expect(xbox?.tools.map((t) => t.id)).toEqual(expect.arrayContaining(["gdk", "windows-sdk"]));
    expect(xbox?.tools.find((t) => t.id === "windows-sdk")?.version).toBe("10.0.22621.0");
    expect(xbox?.projectFiles).toEqual(["MicrosoftGame.config"]);
    expect(xbox?.reasons.join(" ")).toMatch(/Windows SDK 10\.0\.22621\.0 found/);
    expect(xbox?.reasons.join(" ")).toMatch(/GDKX \(Xbox console\) is NDA-bound/);
  });

  it("detects PlayStation homebrew compilation, with the NDA and no-jailbreak boundaries", () => {
    const devkit = join(root, "devkitpro");
    mkdirSync(join(devkit, "ps4"), { recursive: true });
    touch(join(root, "project", "ps4vars.sh"), "export PS4SDK=$DEVKITPRO/ps4\n");
    const found = detectPlatforms(
      join(root, "project"),
      ["ps4vars.sh"],
      cleanEnv({ DEVKITPRO: devkit }),
    );
    const playstation = found.find((p) => p.id === "playstation-homebrew");
    expect(playstation?.tools.map((t) => t.id)).toContain("ps4sdk");
    expect(playstation?.commands.map((c) => c.command)).toContain("make");
    expect(playstation?.reasons.join(" ")).toMatch(/NDA material and need a loaner devkit/);
    expect(playstation?.reasons.join(" ")).toMatch(/No jailbreak, HEN or payload deployment/);
  });

  it("says the GDK is never downloaded when only a GameCore project is present", () => {
    const found = detectPlatforms(join(root, "project"), ["MicrosoftGame.config"], cleanEnv());
    const xbox = found.find((p) => p.id === "xbox-gdk");
    expect(xbox?.reasons.join(" ")).toMatch(/never downloads it/);
    expect(xbox?.tools.map((t) => t.id)).not.toContain("gdk");
  });
});
