import { z } from "zod";

/**
 * Game engines CodeDen can recognize a project for (docs/game-toolchain.md). Recognition is by
 * project markers and, for the build, by the editor or build tool already installed on the
 * machine: CodeDen never installs an engine, a DCC tool or a console SDK, and never manages a
 * Unity or Unreal licence.
 */
export const GameEngineId = z.enum([
  "godot",
  "unity",
  "unreal",
  "gamemaker",
  "defold",
  "cocos",
  "roblox",
  "custom",
]);
export type GameEngineId = z.infer<typeof GameEngineId>;

/**
 * What CodeDen can run headless for a project's engine, from what is on this machine:
 * - `godot-headless`: a Godot editor binary was found; `--headless` import, project check,
 *   scripts and exports (with export templates) run.
 * - `unity-batchmode`: a Unity editor was found; batchmode needs an activated licence that
 *   CodeDen cannot check or manage.
 * - `unreal-uat`: the Unreal Automation Tool was found; RunUAT builds and cooks.
 * - `unavailable`: nothing that could build it; `reasons` names the exact blocker.
 */
export const GameBuildCapability = z.enum([
  "godot-headless",
  "unity-batchmode",
  "unreal-uat",
  "unavailable",
]);
export type GameBuildCapability = z.infer<typeof GameBuildCapability>;

/** A tool found on the runner's machine. */
export const GameTool = z.object({
  /** The executable as found: a PATH name, or the absolute path of a documented fallback. */
  path: z.string(),
  /**
   * Its version line from a bounded, read-only `<tool> --version` probe; null when the probe did
   * not answer (tool present but the version unverified, never "absent").
   */
  version: z.string().nullable(),
});
export type GameTool = z.infer<typeof GameTool>;

/** A tool found on the runner's machine, named for a list (shader compilers, profilers). */
export const GameNamedTool = GameTool.extend({
  /** Stable id, e.g. `dxc`, `renderdoc`. */
  id: z.string(),
  /** What it is, for the UI. */
  label: z.string(),
});
export type GameNamedTool = z.infer<typeof GameNamedTool>;

/** What layer of a game a middleware entry belongs to. */
export const GameMiddlewareKind = z.enum([
  "physics",
  "navigation",
  "audio",
  "networking",
  "backend",
  "anti-cheat",
  "ui",
  "modding",
  "live-ops",
  "accessibility",
]);
export type GameMiddlewareKind = z.infer<typeof GameMiddlewareKind>;

/**
 * A middleware, service or SDK setting found in a project's files. Presence only: CodeDen
 * bundles no SDK, calls no service and runs no anti-cheat. `note` says what guidance the docs
 * give for it.
 */
export const GameMiddlewareDetection = z.object({
  /** Stable id, e.g. `wwise`, `steamworks`, `eac`, `unity-ui-toolkit`. */
  id: z.string(),
  label: z.string(),
  kind: GameMiddlewareKind,
  /** Files or folders that show it, relative to the project (bounded). */
  evidence: z.array(z.string()).min(1),
  /** What CodeDen does: guidance only, never an SDK bundled or a service called. */
  note: z.string(),
});
export type GameMiddlewareDetection = z.infer<typeof GameMiddlewareDetection>;

/** A command worth adding to `.codeden/project.json` checks. */
export const GameSuggestedCommand = z.object({
  label: z.string(),
  /** A shell line, ready to paste into `checks`. */
  command: z.string(),
});
export type GameSuggestedCommand = z.infer<typeof GameSuggestedCommand>;

/** A platform toolchain entry: homebrew devkitPro, the Xbox GDK, or PlayStation homebrew. */
export const GamePlatformId = z.enum(["devkitpro", "xbox-gdk", "playstation-homebrew"]);
export type GamePlatformId = z.infer<typeof GamePlatformId>;

/**
 * A platform toolchain found for a project: the tools on the machine, the project files that
 * show it, and what can be built. Official console SDKs (Nintendo, Sony, Xbox GDKX) are NDA
 * material needing devkits: never detected, never provided.
 */
export const GamePlatformDetection = z.object({
  id: GamePlatformId,
  label: z.string(),
  /** Project files that show it, relative to the project (bounded). */
  projectFiles: z.array(z.string()),
  /** Tools found: an install root, compilers, MSBuild, the Windows SDK.
   * Their paths are read-only facts; nothing is run here. */
  tools: z.array(GameNamedTool),
  reasons: z.array(z.string()).min(1),
  commands: z.array(GameSuggestedCommand),
});
export type GamePlatformDetection = z.infer<typeof GamePlatformDetection>;

/** One engine detected in a project folder, and what can be done with it here. */
export const GameEngineDetection = z.object({
  engine: GameEngineId,
  /** Project markers found, relative to the inspected folder (bounded, sorted). */
  projectFiles: z.array(z.string()),
  /** The editor or build tool found on the machine, null when none. */
  tool: GameTool.nullable(),
  build: GameBuildCapability,
  /** Why `build` is what it is; for `unavailable`, the exact blocker and the fix. */
  reasons: z.array(z.string()).min(1),
  /** Commands worth adding to checks; only when the engine can be run headless here. */
  commands: z.array(GameSuggestedCommand),
});
export type GameEngineDetection = z.infer<typeof GameEngineDetection>;

/**
 * What a bounded, read-only probe of the runner's machine and a project folder found
 * (`game.detect`, docs/game-toolchain.md). Nothing is installed, downloaded or licensed by it.
 */
export const GameMachineReport = z.object({
  /** The folder inspected (absolute). */
  cwd: z.string(),
  /** Engines whose project markers or editor were found; empty for a folder without a game. */
  engines: z.array(GameEngineDetection),
  /**
   * The automatable digital-content tools, when they are on PATH: Blender (GPL external tool)
   * and REAPER (commercial DAW). Both are detected only; CodeDen never installs them.
   */
  dcc: z.object({
    blender: GameTool.nullable(),
    reaper: GameTool.nullable(),
  }),
  /** git-lfs on PATH, and whether the project's `.gitattributes` uses LFS filters. */
  gitLfs: z.object({
    found: z.boolean(),
    version: z.string().nullable(),
    attributes: z.boolean(),
  }),
  /** Middleware, services and SDK settings found in the project's files (presence only). */
  middleware: z.array(GameMiddlewareDetection),
  /** Shader compilers on PATH (dxc, glslang, spirv-cross, metal, slang, naga). */
  shaderCompilers: z.array(GameNamedTool),
  /** Profilers and graphics debuggers on PATH (RenderDoc, PIX, Perfetto, Tracy). */
  profilers: z.array(GameNamedTool),
  /** Platform toolchains found (devkitPro homebrew, Xbox GDK); official console SDKs never. */
  platforms: z.array(GamePlatformDetection),
  /** Notes that are not engine-specific: missing DCC tools, LFS advice, no markers at all. */
  notes: z.array(z.string()),
  /** When the probes last ran (epoch ms). */
  checkedAt: z.int(),
  /** Whether this answer came from the runner's cache rather than fresh probes. */
  cached: z.boolean(),
});
export type GameMachineReport = z.infer<typeof GameMachineReport>;

/** The capability of the first engine that can build, or `unavailable`. */
export function gameBuildOf(engines: GameEngineDetection[]): GameBuildCapability {
  return engines.find((e) => e.build !== "unavailable")?.build ?? "unavailable";
}

/**
 * One project's game toolchain report: the brief's structured capability (`gameBuild` +
 * `reasons`, from the first engine that can build or the first detected one) plus everything
 * the machine probe saw. Probes never download, poll or launch anything, and the report is
 * cached per project folder until refreshed.
 */
export const GameToolchainReport = z.object({
  projectId: z.string(),
  projectName: z.string(),
  /** The project folder that was probed. */
  dir: z.string(),
  /** The strongest build capability among the project's engines. */
  gameBuild: GameBuildCapability,
  /** The reasons behind `gameBuild`: the engine's own, or why nothing can build. */
  reasons: z.array(z.string()),
  /** Every engine detected in the folder, with its own capability and reasons. */
  engines: z.array(GameEngineDetection),
  dcc: z.object({
    blender: GameTool.nullable(),
    reaper: GameTool.nullable(),
  }),
  gitLfs: z.object({
    found: z.boolean(),
    version: z.string().nullable(),
    attributes: z.boolean(),
  }),
  middleware: z.array(GameMiddlewareDetection),
  shaderCompilers: z.array(GameNamedTool),
  profilers: z.array(GameNamedTool),
  platforms: z.array(GamePlatformDetection),
  notes: z.array(z.string()),
  /** When the machine probes last ran (epoch ms). */
  checkedAt: z.int(),
  /** Whether the machine answer came from the runner's cache. */
  cached: z.boolean(),
});
export type GameToolchainReport = z.infer<typeof GameToolchainReport>;

/** `GET /api/toolchain/game`: one report per project (or the one asked for). */
export const GameToolchainResponse = z.object({
  reports: z.array(GameToolchainReport),
});
export type GameToolchainResponse = z.infer<typeof GameToolchainResponse>;

// ------------------------------------------------------------------ game checks

/** Engines (and the one automatable DCC tool) a `.codeden/project.json` game check targets. */
export const GameCheckEngine = z.enum(["godot", "unity", "unreal", "blender"]);
export type GameCheckEngine = z.infer<typeof GameCheckEngine>;

const insideRelative = (what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(
      (path) =>
        !path.startsWith("/") &&
        !path.startsWith("\\") &&
        !/^[a-z][a-z0-9+.-]*:/i.test(path) &&
        !path.split(/[\\/]/).includes(".."),
      `${what} must be relative and stay inside the project`,
    );

/**
 * A Godot action (`godot --headless ...`):
 * - `import`: import assets and quit (`--import`; needs an editor build).
 * - `check`: load the project, parse scripts and scenes, quit (`--quit`).
 * - `script`: run a script (`-s`), e.g. a test runner such as GUT.
 * - `export-release` / `export-debug`: export a preset (`--export-release|--export-debug
 *   <preset> <output>`); needs export templates and an existing output directory (made if
 *   inside the project).
 */
export const GodotGameCheck = z
  .object({
    engine: z.literal("godot"),
    action: z.enum(["import", "check", "script", "export-release", "export-debug"]),
    /** `script`: the script to run, relative to the project. */
    script: insideRelative("script").optional(),
    /** Export actions: the preset name from `export_presets.cfg`. */
    preset: z.string().trim().min(1).max(200).optional(),
    /** Export actions: the output file (its folder is created inside the project). */
    output: insideRelative("output").optional(),
  })
  .strict()
  .superRefine((check, ctx) => {
    if (check.action === "script" && !check.script)
      ctx.addIssue({ code: "custom", path: ["script"], message: "script is required" });
    if (check.action.startsWith("export-")) {
      if (!check.preset)
        ctx.addIssue({ code: "custom", path: ["preset"], message: "preset is required" });
      if (!check.output)
        ctx.addIssue({ code: "custom", path: ["output"], message: "output is required" });
    }
  });

/** A Unity batchmode action; needs a licence-activated editor that CodeDen never manages. */
export const UnityGameCheck = z
  .object({
    engine: z.literal("unity"),
    action: z.enum(["build", "test"]),
    /** `build`: the static method Unity runs (`-executeMethod`). */
    method: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^[A-Za-z_][\w.]*$/, "a Unity method name, e.g. Build.Editor.BuildWindows")
      .optional(),
    /** `test`: the test platform. Default `EditMode`. */
    testPlatform: z.enum(["EditMode", "PlayMode"]).optional(),
  })
  .strict()
  .superRefine((check, ctx) => {
    if (check.action === "build" && !check.method)
      ctx.addIssue({ code: "custom", path: ["method"], message: "method is required" });
    if (check.action === "test" && check.method)
      ctx.addIssue({ code: "custom", path: ["method"], message: "method is only for build" });
    if (check.action === "build" && check.testPlatform)
      ctx.addIssue({
        code: "custom",
        path: ["testPlatform"],
        message: "testPlatform is only for test",
      });
  });

/** An Unreal Automation Tool `BuildCookRun` action; needs RunUAT and a licensed engine. */
export const UnrealGameCheck = z
  .object({
    engine: z.literal("unreal"),
    action: z.literal("build"),
    /** Target platform (`-platform`). Default: the host's (Win64, Linux or Mac). */
    platform: z.string().trim().min(1).max(40).optional(),
    /** `-clientconfig`. Default `Development`. */
    configuration: z.enum(["Development", "Shipping"]).optional(),
    /** Archive directory (`-archivedirectory`), relative to the project. */
    output: insideRelative("output"),
  })
  .strict();

/**
 * A Blender headless action: `blender --background --python <script> [-- <args>]`. Blender is
 * detected on PATH; it is a GPL external tool, run as a separate process and never linked in.
 */
export const BlenderGameCheck = z
  .object({
    engine: z.literal("blender"),
    action: z.literal("python"),
    /** The bpy script, relative to the project. */
    script: insideRelative("script"),
    /** Arguments after `--`, which the script reads from `sys.argv`. */
    args: z.array(z.string().trim().min(1).max(500)).max(32).default([]),
  })
  .strict();

/** A game check: one engine (or Blender) action, resolved to an argv by the runner. */
export const GameCheckConfig = z.discriminatedUnion("engine", [
  GodotGameCheck,
  UnityGameCheck,
  UnrealGameCheck,
  BlenderGameCheck,
]);
export type GameCheckConfig = z.infer<typeof GameCheckConfig>;

/** A game check in `.codeden/project.json`: an engine action with its own timeout. */
export const GameCheck = z
  .object({
    game: GameCheckConfig,
    /** Kill the engine after this many seconds. Default `CHECK_DEFAULT_TIMEOUT_SEC`. */
    timeoutSec: z.int().min(1).max(3600).optional(),
  })
  .strict();
export type GameCheck = z.infer<typeof GameCheck>;

/** What a game check is called on its card and in the message to the agent. */
export function gameCheckLabel(game: GameCheckConfig): string {
  switch (game.engine) {
    case "godot":
      if (game.action === "script") return `godot script: ${game.script}`;
      if (game.action === "export-release" || game.action === "export-debug")
        return `godot ${game.action} "${game.preset}" -> ${game.output}`;
      return `godot ${game.action}`;
    case "unity":
      return game.action === "test"
        ? `unity test (${game.testPlatform ?? "EditMode"})`
        : `unity build: ${game.method}`;
    case "unreal":
      return `unreal build: ${game.platform ?? "host"} ${game.configuration ?? "Development"}`;
    case "blender":
      return `blender python: ${game.script}`;
  }
}
