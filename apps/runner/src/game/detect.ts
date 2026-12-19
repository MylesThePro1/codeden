import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type {
  GameEngineDetection,
  GameEngineId,
  GameMachineReport,
  GameNamedTool,
  GameSuggestedCommand,
} from "@codeden/contracts";
import { detectMiddleware } from "./middleware";
import { readTextBounded, runBounded, scanProject, which } from "./paths";
import { detectPlatforms } from "./platforms";

/** How long a report is reused before the machine is probed again (no polling in between). */
export const GAME_CACHE_TTL_MS = 60_000;
const CACHE_MAX = 32;
const cache = new Map<string, { at: number; report: GameMachineReport }>();

/** Forget cached reports (tests, and the runner's own shutdown). */
export function clearGameToolchainCache(): void {
  cache.clear();
}

interface DetectOptions {
  /** Probe again instead of answering from the cache. */
  refresh?: boolean;
  /** Environment the tool lookup reads (tests put fake engines on PATH). */
  env?: NodeJS.ProcessEnv;
  /**
   * Also probe the platforms' default install folders (Unity Hub, Epic Games) when PATH has
   * nothing. Default true; off keeps a report to PATH only (tests, and a machine whose
   * unrelated engine installs should not decide another project's capability).
   */
  installDirs?: boolean;
}

/**
 * Bounded, read-only detection of game tooling for a project folder (docs/game-toolchain.md):
 * engine project markers, editor/build tools on PATH (plus documented fallbacks), Blender,
 * REAPER, git-lfs, middleware config presence and shader/profiler tools. It never installs,
 * downloads, licenses or polls anything; the report is cached for a minute.
 */
export async function detectGameToolchain(
  cwd: string,
  opts: DetectOptions = {},
): Promise<GameMachineReport> {
  const root = resolve(cwd);
  const cached = cache.get(root);
  if (!opts.refresh && cached && Date.now() - cached.at < GAME_CACHE_TTL_MS)
    return { ...cached.report, cached: true };
  const report = await detect(root, opts.env ?? process.env, opts.installDirs !== false);
  cache.delete(root);
  cache.set(root, { at: Date.now(), report });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  return report;
}

const ENGINES: GameEngineId[] = [
  "godot",
  "unity",
  "unreal",
  "gamemaker",
  "defold",
  "cocos",
  "roblox",
  "custom",
];

const byRegex = (paths: string[], pattern: RegExp) =>
  paths.filter((p) => pattern.test(p.toLowerCase()));

/** Project markers per engine, from the bounded scan's relative paths. */
const MARKERS: Record<GameEngineId, (paths: string[]) => string[]> = {
  godot: (p) => byRegex(p, /(^|\/)project\.godot$/),
  unity: (p) => byRegex(p, /(^|\/)projectsettings\/(projectversion\.txt|projectsettings\.asset)$/),
  unreal: (p) => byRegex(p, /\.uproject$/),
  gamemaker: (p) => byRegex(p, /\.yyp$/),
  defold: (p) => byRegex(p, /(^|\/)game\.project$/),
  // Cocos Creator has no single marker: its folder layout is the tell.
  cocos: (p) => {
    const settings = byRegex(p, /^settings\//);
    const assets = byRegex(p, /^assets\//);
    return settings.length > 0 && assets.length > 0
      ? [...settings.slice(0, 2), ...assets.slice(0, 2)]
      : [];
  },
  roblox: (p) => byRegex(p, /(^|\/)(default\.project\.json|.*\.rbxlx?|.*\.project\.json)$/),
  custom: () => [],
};

const MARKER_LIMIT = 8;

function versionedName(path: string): string {
  return basename(path).replace(/\.(exe|bat|cmd|sh)$/i, "");
}

/** Quote a display command only when the name has spaces (a fallback install path). */
function display(name: string): string {
  return /\s/.test(name) ? `"${name}"` : name;
}

/** Sorted, newest-first version folders of a bounded root (Unity Hub, Epic Games). */
function versionDirs(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .slice(0, 20);
  } catch {
    return [];
  }
}

/** Unity Hub's default editor, newest version first (a bounded, read-only fallback to PATH). */
function unityHubEditor(): string | null {
  const roots =
    process.platform === "win32"
      ? [join(process.env.ProgramFiles ?? "C:\\Program Files", "Unity", "Hub", "Editor")]
      : process.platform === "darwin"
        ? ["/Applications/Unity/Hub/Editor"]
        : [join(homedir(), "Unity", "Hub", "Editor")];
  for (const root of roots) {
    for (const version of versionDirs(root)) {
      const editor =
        process.platform === "win32"
          ? join(root, version, "Editor", "Unity.exe")
          : join(root, version, "Unity.app", "Contents", "MacOS", "Unity");
      if (existsSync(editor)) return editor;
    }
  }
  return null;
}

/** Epic Games Launcher's default engine installs, newest first (bounded fallback to PATH). */
function unrealEngineTool(): string | null {
  const roots =
    process.platform === "win32"
      ? [join(process.env.ProgramFiles ?? "C:\\Program Files", "Epic Games")]
      : process.platform === "darwin"
        ? ["/Users/Shared/Epic Games"]
        : [join(homedir(), "UnrealEngine")];
  const uatName = process.platform === "win32" ? "RunUAT.bat" : "RunUAT.sh";
  for (const root of roots) {
    // A source build on Linux is the engine root itself, not a UE_* folder under one.
    if (process.platform === "linux") {
      const uat = join(root, "Engine", "Build", "BatchFiles", uatName);
      if (existsSync(uat)) return uat;
      continue;
    }
    for (const dir of versionDirs(root)) {
      if (!/^UE_/i.test(dir)) continue;
      const uat = join(root, dir, "Engine", "Build", "BatchFiles", uatName);
      if (existsSync(uat)) return uat;
    }
  }
  return null;
}

interface EngineTool {
  path: string;
  version: string | null;
}

async function findEngineTool(
  engine: "godot" | "unity" | "unreal",
  env: NodeJS.ProcessEnv,
  installDirs: boolean,
): Promise<EngineTool | null> {
  if (engine === "godot") {
    const found = which(["godot", "godot4", "Godot"], env);
    if (found) return { path: found, version: await runBounded(found, ["--version"]) };
    return null;
  }
  if (engine === "unity") {
    const found = which(["Unity", "unity"], env) ?? (installDirs ? unityHubEditor() : null);
    // No version probe: Unity has no safely headless way to ask, and launching it is not one.
    return found ? { path: found, version: null } : null;
  }
  const found =
    which(["RunUAT", "runuat", "UnrealBuildTool", "UnrealEditor-Cmd"], env) ??
    (installDirs ? unrealEngineTool() : null);
  return found ? { path: found, version: null } : null;
}

function godotTemplateRoots(): string[] {
  if (process.platform === "win32")
    return [join(process.env.APPDATA ?? "", "Godot", "export_templates")];
  if (process.platform === "darwin")
    return [join(homedir(), "Library", "Application Support", "Godot", "export_templates")];
  const data = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return [join(data, "godot", "export_templates")];
}

/** Whether the standard template folder has templates for the editor's major.minor. */
function godotTemplates(version: string | null): boolean | null {
  const mm = version ? /^(\d+)\.(\d+)/.exec(version) : null;
  if (!mm) return null;
  for (const root of godotTemplateRoots()) {
    try {
      if (readdirSync(root).some((name) => name.startsWith(`${mm[1]}.${mm[2]}`))) return true;
    } catch {
      // No template folder for this platform: no templates.
    }
  }
  return false;
}

const godotName = (tool: EngineTool) => display(versionedName(tool.path));

function godotCommands(tool: EngineTool): GameSuggestedCommand[] {
  const godot = godotName(tool);
  return [
    { label: "Import assets", command: `${godot} --headless --path . --import` },
    {
      label: "Load the project and parse scripts and scenes",
      command: `${godot} --headless --path . --quit`,
    },
  ];
}

async function godotDetection(
  markers: string[],
  tool: EngineTool | null,
): Promise<GameEngineDetection> {
  if (!tool) {
    return {
      engine: "godot",
      projectFiles: markers,
      tool: null,
      build: "unavailable",
      reasons: [
        "Project markers found, but no Godot editor on PATH.",
        "CodeDen never installs engines: download Godot yourself (MIT, free) and put it on PATH as godot.",
      ],
      commands: [],
    };
  }
  const templates = godotTemplates(tool.version);
  const reasons = [
    `Godot editor found${tool.version ? ` (${tool.version})` : ""}: headless import, project check, scripts and exports run.`,
  ];
  if (templates === false)
    reasons.push(
      "No export templates for the editor's version in the standard folder: import/check/script still run, but --export-release fails until they are installed (Editor > Manage Export Templates).",
    );
  else if (templates === true) reasons.push("Export templates for the editor's version found.");
  return {
    engine: "godot",
    projectFiles: markers,
    tool: { path: tool.path, version: tool.version },
    build: "godot-headless",
    reasons,
    commands: godotCommands(tool),
  };
}

function unityDetection(markers: string[], tool: EngineTool | null): GameEngineDetection {
  if (!tool) {
    return {
      engine: "unity",
      projectFiles: markers,
      tool: null,
      build: "unavailable",
      reasons: [
        "Unity editor not found on PATH or in Unity Hub's default editor folder.",
        "CodeDen never installs Unity or manages its licence: Unity is commercial (Personal is free under $200K revenue and funding; Pro $2,310/seat/year as published in 2026 - unity.com/pricing). Install Unity Hub and an editor yourself, then put Unity on PATH.",
      ],
      commands: [],
    };
  }
  const unity = display(versionedName(tool.path));
  return {
    engine: "unity",
    projectFiles: markers,
    tool: { path: tool.path, version: tool.version },
    build: "unity-batchmode",
    reasons: [
      `Unity editor found at ${tool.path} (version unverified: CodeDen does not launch it to ask).`,
      "Batchmode needs an activated licence from a signed-in Unity Hub. CodeDen cannot check, activate or manage it; a Personal licence is free for teams under $200K revenue and funding, Pro otherwise.",
    ],
    commands: [
      {
        label: "Run EditMode tests (needs an activated licence)",
        command: `${unity} -batchmode -quit -nographics -projectPath . -runTests -testPlatform EditMode -logFile -`,
      },
    ],
  };
}

function unrealDetection(markers: string[], tool: EngineTool | null): GameEngineDetection {
  const uproject = markers.find((m) => m.toLowerCase().endsWith(".uproject"));
  if (!tool) {
    return {
      engine: "unreal",
      projectFiles: markers,
      tool: null,
      build: "unavailable",
      reasons: [
        "RunUAT/UnrealBuildTool not found on PATH or in the Epic Games Launcher's default install folder.",
        "CodeDen never installs Unreal Engine (tens of GB) or manages its licence or Epic account. Install it with the Epic Games Launcher and run from Engine/Build/BatchFiles, or put RunUAT on PATH.",
      ],
      commands: [],
    };
  }
  const platform =
    process.platform === "win32" ? "Win64" : process.platform === "darwin" ? "Mac" : "Linux";
  const uat = display(versionedName(tool.path));
  return {
    engine: "unreal",
    projectFiles: markers,
    tool: { path: tool.path, version: tool.version },
    build: "unreal-uat",
    reasons: [
      `Unreal Automation Tool found at ${tool.path} (version from the engine install, not probed).`,
      uproject
        ? "Building needs a licensed engine install and the account that owns it; CodeDen never manages either."
        : "No .uproject in this folder: point the build at a project that has one.",
    ],
    commands: uproject
      ? [
          {
            label: "Build and cook the project",
            command: `${uat} BuildCookRun -project="${uproject}" -noP4 -platform=${platform} -clientconfig=Development -build -cook`,
          },
        ]
      : [],
  };
}

/** Engines that build in their own IDE or service: reasons only, always unavailable. */
function externalDetection(engine: GameEngineId, markers: string[]): GameEngineDetection {
  const reasons: string[] = [];
  switch (engine) {
    case "gamemaker":
      reasons.push(
        "GameMaker projects build in the GameMaker IDE (its Igor CLI ships with it), and no GameMaker was found on PATH.",
        "CodeDen never installs or licenses GameMaker: it is free for non-commercial use, with a one-off commercial licence and console exports on a subscription (gamemaker.io/get).",
      );
      break;
    case "defold":
      reasons.push(
        "Defold project found, but neither the Defold editor nor Bob.jar is on PATH.",
        "Defold is free to use; build with its editor or Bob.jar (Java) yourself - CodeDen does not download either.",
      );
      break;
    case "cocos":
      reasons.push(
        "Cocos Creator project files found, but no Cocos Creator CLI is on PATH.",
        "Cocos Creator builds through its editor: install and run it yourself; CodeDen never does.",
      );
      break;
    case "roblox":
      reasons.push(
        "Roblox project files found (Rojo or a place file), but Roblox Studio or Open Cloud tooling is not on PATH.",
        "Building and publishing a place needs a Roblox account and Studio or an Open Cloud API key: CodeDen never manages accounts, keys or uploads. Rojo only syncs files.",
      );
      break;
    default:
      reasons.push("No headless build tool is known for this engine: use a plain command check.");
  }
  return { engine, projectFiles: markers, tool: null, build: "unavailable", reasons, commands: [] };
}

const SHADER_TOOLS: { id: string; label: string; names: string[]; versionArgs?: string[] }[] = [
  { id: "dxc", label: "DirectX Shader Compiler", names: ["dxc"] },
  { id: "glslang", label: "glslang", names: ["glslangValidator"], versionArgs: ["--version"] },
  { id: "spirv-cross", label: "SPIRV-Cross", names: ["spirv-cross"], versionArgs: ["--version"] },
  { id: "metal", label: "Metal compiler", names: ["metal"], versionArgs: ["--version"] },
  { id: "slang", label: "Slang", names: ["slangc"], versionArgs: ["-v"] },
  { id: "naga", label: "Naga (wgpu)", names: ["naga"], versionArgs: ["--version"] },
];

// GUI tools get no version probe: a wrong flag would open a window on a headless machine.
const PROFILER_TOOLS: { id: string; label: string; names: string[] }[] = [
  { id: "renderdoc", label: "RenderDoc", names: ["renderdoccmd", "qrenderdoc"] },
  { id: "pix", label: "PIX", names: ["PIXWin", "pix"] },
  { id: "perfetto", label: "Perfetto", names: ["perfetto", "trace_processor_shell"] },
  { id: "tracy", label: "Tracy", names: ["tracy-profiler", "tracy-capture"] },
];

async function findNamedTools(
  specs: { id: string; label: string; names: string[]; versionArgs?: string[] }[],
  env: NodeJS.ProcessEnv,
): Promise<GameNamedTool[]> {
  const found: GameNamedTool[] = [];
  for (const spec of specs) {
    const path = which(spec.names, env);
    if (!path) continue;
    const version = spec.versionArgs ? await runBounded(path, spec.versionArgs) : null;
    found.push({ id: spec.id, label: spec.label, path, version });
  }
  return found;
}

async function detect(
  root: string,
  env: NodeJS.ProcessEnv,
  installDirs: boolean,
): Promise<GameMachineReport> {
  const scan = scanProject(root);
  const paths = scan.files;

  const [
    godotTool,
    unityTool,
    unrealTool,
    blender,
    reaper,
    gitLfsVersion,
    shaderCompilers,
    profilers,
  ] = await Promise.all([
    findEngineTool("godot", env, installDirs),
    findEngineTool("unity", env, installDirs),
    findEngineTool("unreal", env, installDirs),
    (async () => {
      const path = which(["blender", "Blender"], env);
      return path ? { path, version: await runBounded(path, ["--version"]) } : null;
    })(),
    (async () => {
      const path = which(["reaper", "REAPER"], env);
      return path ? { path, version: null } : null;
    })(),
    (async () => {
      const git = which(["git"], env);
      return git ? await runBounded(git, ["lfs", "version"]) : null;
    })(),
    findNamedTools(SHADER_TOOLS, env),
    findNamedTools(PROFILER_TOOLS, env),
  ]);

  const engines: GameEngineDetection[] = [];
  for (const engine of ENGINES) {
    const markers = MARKERS[engine](paths).slice(0, MARKER_LIMIT);
    if (engine === "godot" && (markers.length > 0 || godotTool))
      engines.push(await godotDetection(markers, godotTool));
    else if (engine === "unity" && (markers.length > 0 || unityTool))
      engines.push(unityDetection(markers, unityTool));
    else if (engine === "unreal" && (markers.length > 0 || unrealTool))
      engines.push(unrealDetection(markers, unrealTool));
    else if (engine !== "godot" && engine !== "unity" && engine !== "unreal" && markers.length > 0)
      engines.push(externalDetection(engine, markers));
  }

  const attributes = readTextBounded(join(root, ".gitattributes"), 64 * 1024) ?? "";
  const lfsAttributes = /filter=lfs/.test(attributes);
  const middleware = detectMiddleware(paths);
  const godotText = readTextBounded(join(root, "project.godot"), 256 * 1024) ?? "";
  if (/accessibility/i.test(godotText) || paths.some((p) => /accessib/i.test(p))) {
    const evidence = paths.filter((p) => /accessib/i.test(p)).slice(0, 5);
    middleware.push({
      id: "accessibility-settings",
      label: "Accessibility settings",
      kind: "accessibility",
      evidence: evidence.length > 0 ? evidence : ["project.godot (accessibility settings)"],
      note: "Detected only. The accessibility checklist in docs/game-toolchain.md says which options to generate and how to present them.",
    });
  }

  const notes: string[] = [];
  if (engines.length === 0)
    notes.push(
      "No game engine project markers found here (project.godot, ProjectSettings/, .uproject, .yyp, game.project, Cocos layout, Roblox/Rojo files).",
    );
  if (scan.truncated)
    notes.push(
      "Project scan hit its depth or file bound: a marker deeper in the tree may be missed.",
    );
  notes.push(
    blender
      ? `Blender found${blender.version ? ` (${blender.version})` : ""}: blender --background --python <script> can run as a session command (it is a GPL external tool, run as a separate process).`
      : "Blender not found: 3D asset work stays manual. CodeDen never installs DCC tools.",
  );
  notes.push(
    reaper
      ? "REAPER found: render a saved project with reaper -renderproject <file.rpp> (community-verified, not an official CLI reference; it is a GUI app, so use a timeout and on Linux an X display)."
      : "REAPER not found: DAW work stays manual (REAPER, Pro Tools, Logic and Nuendo are external commercial tools).",
  );
  if (shaderCompilers.length > 0)
    notes.push(
      `Shader validation available: ${shaderCompilers.map((t) => t.label).join(", ")}. Validate a shader before claiming it compiles; docs/game-toolchain.md lists the per-API commands.`,
    );
  if (!gitLfsVersion)
    notes.push(
      "git-lfs not found: large binary assets will bloat the repository (Git LFS is a separate install).",
    );
  else if (!lfsAttributes)
    notes.push(
      'Git LFS is installed but .gitattributes has no filter=lfs entries: track binary assets before committing them (git lfs track "*.fbx").',
    );

  return {
    cwd: root,
    engines,
    dcc: {
      blender: blender ? { path: blender.path, version: blender.version } : null,
      reaper: reaper ? { path: reaper.path, version: reaper.version } : null,
    },
    gitLfs: {
      found: gitLfsVersion !== null,
      version: gitLfsVersion,
      attributes: lfsAttributes,
    },
    middleware,
    shaderCompilers,
    profilers,
    platforms: detectPlatforms(root, paths, env),
    notes,
    checkedAt: Date.now(),
    cached: false,
  };
}
