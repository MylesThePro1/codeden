import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
  GameNamedTool,
  GamePlatformDetection,
  GameSuggestedCommand,
} from "@codeden/contracts";
import { readTextBounded, which } from "./paths";

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function listDirs(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

const tool = (id: string, label: string, path: string): GameNamedTool => ({
  id,
  label,
  path,
  version: null,
});

/** Read a small project file's text, lowercase, for a marker check. */
function text(path: string): string {
  return (readTextBounded(path, 128 * 1024) ?? "").toLowerCase();
}

/** Any relative file whose lowercase name matches. */
function matching(paths: string[], pattern: RegExp): string[] {
  return paths.filter((p) => pattern.test(p.toLowerCase()));
}

/**
 * devkitPro homebrew toolchain detection (docs/game-toolchain.md): where devkitPro is, its
 * package manager and cross compilers, and which project markers (Switch, Wii U, Wii) it can
 * build. Homebrew only: Nintendo's official SDKs are NDA material CodeDen never touches.
 */
function devkitPro(
  projectRoot: string,
  paths: string[],
  env: NodeJS.ProcessEnv,
): GamePlatformDetection {
  const candidates = [
    env.DEVKITPRO,
    process.platform === "win32" ? "C:\\devkitPro" : "/opt/devkitpro",
  ].filter((p): p is string => Boolean(p));
  const root = candidates.find((p) => isDir(p)) ?? null;
  const tools: GameNamedTool[] = [];
  if (root) {
    tools.push(tool("devkitpro-root", "devkitPro", root));
    const pacman =
      which(["dkp-pacman"], env) ??
      [join(root, "tools", "bin", "dkp-pacman.exe"), join(root, "tools", "bin", "dkp-pacman")].find(
        existsSync,
      );
    if (pacman) tools.push(tool("dkp-pacman", "dkp-pacman", pacman));
  }
  const switchGcc =
    which(["aarch64-none-elf-gcc"], env) ??
    (root ? join(root, "devkitA64", "bin", "aarch64-none-elf-gcc") : null);
  if (switchGcc && existsSync(switchGcc))
    tools.push(tool("devkitA64", "devkitA64 (Switch)", switchGcc));
  const wiiGcc =
    which(["powerpc-eabi-gcc"], env) ??
    (root ? join(root, "devkitPPC", "bin", "powerpc-eabi-gcc") : null);
  if (wiiGcc && existsSync(wiiGcc)) tools.push(tool("devkitPPC", "devkitPPC (Wii/Wii U)", wiiGcc));

  const content = (file: string) => text(join(projectRoot, file));
  const makefiles = matching(paths, /(^|\/)makefile$/);
  const switchRules = makefiles.some((f) => content(f).includes("switch_rules"));
  const wiiRules = makefiles.some((f) => content(f).includes("wii_rules"));
  const cmakeFiles = matching(paths, /(^|\/)cmakelists\.txt$/);
  const wut = cmakeFiles.some((f) => content(f).includes("wut.cmake"));
  const switchVars = cmakeFiles.some((f) => content(f).includes("switchvars"));
  const metaXml = matching(paths, /(^|\/)meta\.xml$/);
  const projectFiles = [
    ...makefiles.filter((f) => /switch_rules|wii_rules/i.test(content(f))),
    ...cmakeFiles.filter((f) => /wut\.cmake|switchvars/i.test(content(f))),
    ...metaXml,
  ].slice(0, 8);

  const reasons: string[] = [];
  if (root) reasons.push(`devkitPro found at ${root}.`);
  else
    reasons.push(
      "devkitPro not found (no DEVKITPRO and no default install folder): install it yourself from devkitpro.org. CodeDen never installs toolchains.",
    );
  reasons.push(
    "Nintendo's official SDKs (NVN2 on Switch 2, NVN on Switch 1) are NDA material and need a devkit: CodeDen can never provide them. Only the homebrew toolchain is detected.",
  );
  const commands: GameSuggestedCommand[] = [];
  if (switchRules) {
    reasons.push(
      `Switch homebrew project (switch_rules)${switchGcc ? " with devkitA64: make builds a .nro" : ", but devkitA64 is not installed"}.`,
    );
    if (switchGcc) commands.push({ label: "Build (Switch)", command: "make -j" });
  }
  if (wut) {
    reasons.push(
      "Wii U homebrew project (wut.cmake): configure with powerpc-eabi-cmake, NOT plain cmake (plain cmake does not load wut.cmake).",
    );
    if (wiiGcc) {
      commands.push(
        { label: "Configure (Wii U, wut)", command: "powerpc-eabi-cmake -B build" },
        { label: "Build", command: "cmake --build build" },
      );
    }
  }
  if (switchVars)
    reasons.push("Switch CMake project (switchvars): use aarch64-none-elf-cmake, not plain cmake.");
  if (wiiRules) {
    reasons.push(
      `Wii homebrew project (wii_rules)${wiiGcc ? " with devkitPPC: make builds a .dol" : ", but devkitPPC is not installed"}.`,
    );
    if (wiiGcc) commands.push({ label: "Build (Wii)", command: "make -j" });
  }

  return {
    id: "devkitpro",
    label: "devkitPro homebrew",
    projectFiles,
    tools,
    reasons,
    commands,
  };
}

/**
 * Xbox GDK detection (docs/game-toolchain.md): the free public GDK install, the Windows SDK
 * it needs and the DirectX shader compiler. GDKX (consoles) is never downloaded or automated.
 */
function xboxGdk(paths: string[], env: NodeJS.ProcessEnv): GamePlatformDetection {
  const gdkRoots = [env.GameDK, env.GameDKLatest].filter((p): p is string => Boolean(p));
  for (const programFiles of [
    env.ProgramFiles ?? "C:\\Program Files",
    env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
  ]) {
    for (const dir of listDirs(join(programFiles, "Microsoft GDK"))) {
      gdkRoots.push(join(programFiles, "Microsoft GDK", dir));
    }
  }
  const gdk = gdkRoots.find((p) => isDir(p)) ?? null;
  const tools: GameNamedTool[] = [];
  if (gdk) tools.push(tool("gdk", "Microsoft GDK", gdk));
  const dxc = which(["dxc"], env);
  if (dxc) tools.push(tool("dxc", "DirectX Shader Compiler", dxc));
  const msbuild = which(["msbuild"], env);
  if (msbuild) tools.push(tool("msbuild", "MSBuild", msbuild));

  // The Windows SDK is a folder tree; only its version names are read.
  const sdkRoot = join(
    env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Windows Kits",
    "10",
    "Include",
  );
  const sdkVersions = listDirs(sdkRoot)
    .filter((v) => /^\d+\.\d+/.test(v))
    .sort();
  const sdk = sdkVersions.at(-1) ?? null;
  if (sdk) tools.push({ ...tool("windows-sdk", "Windows SDK", join(sdkRoot, sdk)), version: sdk });

  const projectFiles = matching(paths, /(^|\/)microsoftgame\.config$/).slice(0, 8);
  const reasons: string[] = [];
  if (gdk) reasons.push(`Microsoft GDK found at ${gdk}.`);
  else
    reasons.push(
      "Microsoft GDK not found: the public GDK is free (github.com/microsoft/GDK) but CodeDen never downloads it. Install it yourself for PC/Game Pass targets.",
    );
  if (sdk) {
    const build = Number(sdk.split(".")[2] ?? 0);
    reasons.push(
      build >= 22_000
        ? `Windows SDK ${sdk} found.`
        : `Windows SDK ${sdk} is old: the GDK needs 10.0.22000 or newer.`,
    );
  } else reasons.push("Windows SDK not found (the GDK needs 10.0.22000 or newer).");
  reasons.push(
    "GDKX (Xbox console) is NDA-bound and needs an ID@Xbox account and a devkit: CodeDen never downloads GDKX, orders hardware or automates enrollment.",
  );
  const commands: GameSuggestedCommand[] =
    gdk && msbuild
      ? [
          {
            label: "Build the solution (PC GDK target)",
            command: "msbuild /m /p:Configuration=Development /p:Platform=x64",
          },
        ]
      : [];
  return { id: "xbox-gdk", label: "Xbox GDK", projectFiles, tools, reasons, commands };
}

/**
 * PlayStation homebrew local compilation (docs/game-toolchain.md): the PS4 devkitPro SDK and
 * the PS5 payload SDK. Build only: CodeDen never installs a jailbreak, deploys a payload or
 * touches the official NDA'd Orbis SDK.
 */
function playstationHomebrew(
  projectRoot: string,
  paths: string[],
  env: NodeJS.ProcessEnv,
): GamePlatformDetection {
  const devkit = env.DEVKITPRO;
  const ps4Sdk =
    env.PS4SDK ??
    (devkit
      ? join(devkit, "ps4")
      : process.platform === "win32"
        ? undefined
        : "/opt/devkitpro/ps4");
  const ps4 = ps4Sdk && isDir(ps4Sdk) ? ps4Sdk : null;
  const ps5 = env.PS5_PAYLOAD_SDK && isDir(env.PS5_PAYLOAD_SDK) ? env.PS5_PAYLOAD_SDK : null;
  const clang = which(["clang"], env);
  const tools: GameNamedTool[] = [];
  if (ps4) tools.push(tool("ps4sdk", "PS4SDK (devkitPro)", ps4));
  if (ps5) tools.push(tool("ps5-payload-sdk", "PS5 payload SDK", ps5));
  if (clang && ps5) tools.push(tool("clang", "Clang", clang));

  const content = (file: string) => text(join(projectRoot, file));
  const makefiles = matching(paths, /(^|\/)makefile$/);
  const ps4Marker = [
    ...matching(paths, /(^|\/)ps4vars\.sh$/),
    ...makefiles.filter((f) => /ps4/i.test(content(f))),
  ];
  const ps5Marker = [
    ...matching(paths, /(^|\/)ps5vars\.sh$/),
    ...makefiles.filter((f) => /ps5|payload/i.test(content(f))),
  ];
  const projectFiles = [...ps4Marker, ...ps5Marker].slice(0, 8);

  const reasons: string[] = [];
  reasons.push(
    "PlayStation's official SDKs (Orbis) are NDA material and need a loaner devkit from PlayStation Partners: CodeDen can never provide them.",
  );
  if (ps4) reasons.push(`PS4SDK found at ${ps4}: source ps4vars.sh, then make builds a .elf/.pkg.`);
  else
    reasons.push(
      "PS4SDK not found: it is part of devkitPro (free). CodeDen never installs it; install devkitPro yourself.",
    );
  if (ps5)
    reasons.push(
      `PS5 payload SDK found at ${ps5} (Clang/LLD): versions and firmware limits are unverified here, check the upstream repo.`,
    );
  else
    reasons.push(
      "PS5 payload SDK not found (PS5_PAYLOAD_SDK): install it yourself. Its versions and firmware limits are unverified here.",
    );
  reasons.push(
    "No jailbreak, HEN or payload deployment is run by CodeDen (GoldHEN, Specter and BD-J loaders are user-side console modification). Emulators (RPCS3, ShadPS4) are docs rows only.",
  );
  const commands: GameSuggestedCommand[] = [];
  if (ps4 && ps4Marker.length > 0)
    commands.push({ label: "Build (PS4, source ps4vars.sh first)", command: "make" });
  if (ps5 && ps5Marker.length > 0) commands.push({ label: "Build (PS5 payload)", command: "make" });
  return {
    id: "playstation-homebrew",
    label: "PlayStation homebrew",
    projectFiles,
    tools,
    reasons,
    commands,
  };
}

/** Platforms with a toolchain or project markers, in a stable order. */
export function detectPlatforms(
  projectRoot: string,
  paths: string[],
  env: NodeJS.ProcessEnv,
): GamePlatformDetection[] {
  const out: GamePlatformDetection[] = [];
  const devkit = devkitPro(projectRoot, paths, env);
  if (devkit.tools.length > 0 || devkit.projectFiles.length > 0) out.push(devkit);
  const xbox = xboxGdk(paths, env);
  if (xbox.tools.length > 0 || xbox.projectFiles.length > 0) out.push(xbox);
  const playstation = playstationHomebrew(projectRoot, paths, env);
  if (playstation.tools.length > 0 || playstation.projectFiles.length > 0) out.push(playstation);
  return out;
}
