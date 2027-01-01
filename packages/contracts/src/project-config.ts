import { z } from "zod";
import { AppTestDefinition } from "./app-test";
import { Id, ProviderId } from "./common";
import { GameCheck, gameCheckLabel } from "./game-toolchain";

/** Dev-server definition in `.codeden/project.json` (also frozen on a session for app tests). */
export const DevServerConfig = z.object({
  /** Shell command that starts the dev server, e.g. `pnpm dev`. */
  command: z.string().min(1),
  /** Port the dev server listens on, when known (used for discovery). */
  port: z.int().min(1).max(65535).optional(),
  /** Working directory relative to the repo root. */
  cwd: z.string().optional(),
});
export type DevServerConfig = z.infer<typeof DevServerConfig>;

/** How long a check may run when it sets no `timeoutSec` (10 minutes). */
export const CHECK_DEFAULT_TIMEOUT_SEC = 600;
/** Longest timeout a check may set (1 hour). */
export const CHECK_MAX_TIMEOUT_SEC = 3600;
/** Most checks a project may define. */
export const MAX_PROJECT_CHECKS = 20;

/**
 * Shared build caches a check or setup run may use (§9 Build caches), resolved from the
 * project's `.codeden/project.json`. Empty unless the project opted into one.
 */
export const BuildCacheEnv = z.object({
  /** The project whose cache folder is shared, under the runner's home. */
  projectId: Id,
  /** Share one Cargo target directory across the project's worktrees, never across projects. */
  cargo: z.boolean().optional(),
  /** Share Go's build and module caches across the project's worktrees, never across projects. */
  go: z.boolean().optional(),
  /** Enable Gradle's build cache, added to the user's own Gradle options. */
  gradle: z.boolean().optional(),
  /** Use `sccache` as `RUSTC_WRAPPER` when it is installed. */
  sccache: z.boolean().optional(),
  /** Share one uv cache directory across the project's worktrees, so Python packages aren't downloaded again in each. */
  uv: z.boolean().optional(),
  /** Set `TURBO_CACHE_DIR` to the project's shared Turbo cache folder for check and setup runs. */
  turbo: z.boolean().optional(),
});
export type BuildCacheEnv = z.infer<typeof BuildCacheEnv>;

/**
 * A shell-command check (§9 Project checks): a command such as `pnpm typecheck` or `pnpm test`
 * that passes when it exits 0. CodeDen runs it in a session's working directory after each
 * turn when the session keeps going until checks pass. Strict: a check carrying both shapes
 * (or unknown keys) is rejected, never silently reinterpreted.
 */
export const CommandCheck = z
  .object({
    /** Shell command, run in the session's working directory. */
    command: z.string().trim().min(1).max(2000),
    /** Kill the command after this many seconds. Default `CHECK_DEFAULT_TIMEOUT_SEC`. */
    timeoutSec: z.int().min(1).max(CHECK_MAX_TIMEOUT_SEC).optional(),
  })
  .strict();
export type CommandCheck = z.infer<typeof CommandCheck>;

/** Events a project hook may run on (`.codeden/project.json` `hooks`). */
export const HOOK_EVENTS = ["pre_tool", "post_tool", "turn_start", "turn_end"] as const;
export const HookEvent = z.enum(HOOK_EVENTS);
export type HookEvent = z.infer<typeof HookEvent>;

/** How long a hook may run when it sets no `timeoutSec` (60 s). */
export const HOOK_DEFAULT_TIMEOUT_SEC = 60;
/** Longest timeout a hook may set (10 minutes). */
export const HOOK_MAX_TIMEOUT_SEC = 600;
/** Most hooks a project may define. */
export const MAX_PROJECT_HOOKS = 20;

/**
 * One event-driven project hook (§9.1): a command CodeDen runs in the session's folder when
 * the event happens. `post_tool` and `turn_end` run on every provider; `pre_tool` can block a
 * call only where the provider has `capabilities.preToolHooks`. `turn_start` is accepted so a
 * config that names it stays valid, but it does not run yet.
 */
export const ProjectHook = z
  .object({
    event: HookEvent,
    /** Shell command, run in the session's working directory. */
    command: z.string().trim().min(1).max(2000),
    /**
     * `pre_tool` and `post_tool`: run for tool calls whose `toolName` matches exactly
     * (case-insensitive), e.g. `Edit` or `mcp__codeden__finish`. Absent: every tool call.
     */
    matcher: z.string().trim().min(1).max(100).optional(),
    /** Kill the command after this many seconds. Default `HOOK_DEFAULT_TIMEOUT_SEC`. */
    timeoutSec: z.int().min(1).max(HOOK_MAX_TIMEOUT_SEC).optional(),
    /**
     * `pre_tool` only: also block the call when the hook can't answer (it times out, fails to
     * start or exits with anything but 0 or 2). Otherwise that is only a warning.
     */
    required: z.boolean().optional(),
  })
  .strict();
export type ProjectHook = z.infer<typeof ProjectHook>;

/** A hook's timeout in milliseconds. */
export function hookTimeoutMs(hook: ProjectHook): number {
  return (hook.timeoutSec ?? HOOK_DEFAULT_TIMEOUT_SEC) * 1000;
}

/** Whether a `pre_tool` or `post_tool` hook runs for a tool call named `toolName`. */
export function hookMatches(hook: ProjectHook, toolName: string): boolean {
  return !hook.matcher || hook.matcher.toLowerCase() === toolName.toLowerCase();
}

/** Seconds a Minecraft server may take to stop after the stop command before it is killed. */
export const MINECRAFT_STOP_TIMEOUT_DEFAULT_SEC = 30;
/** Longest a Minecraft server may take to stop after the stop command. */
export const MINECRAFT_STOP_TIMEOUT_MAX_SEC = 300;
/** Heap cap a Minecraft smoke check sets by default (`-Xmx`), in megabytes. */
export const MINECRAFT_HEAP_DEFAULT_MB = 2048;
/** Smallest heap cap a Minecraft smoke check may set, in megabytes. */
export const MINECRAFT_HEAP_MIN_MB = 256;
/** Largest heap cap a Minecraft smoke check may set, in megabytes. */
export const MINECRAFT_HEAP_MAX_MB = 16_384;
/** Text a Minecraft server prints once it has started (Paper, Fabric and Forge all print it). */
export const MINECRAFT_READY_DEFAULT = "Done (";
/** Text a Minecraft server prints while stopping; a clean exit without it does not pass. */
export const MINECRAFT_STOP_TEXT_DEFAULT = "Stopping";
/** Log file a Minecraft smoke check writes into its run dir by default. */
export const MINECRAFT_SMOKE_LOG_DEFAULT = "codeden-minecraft-smoke.log";
/** Most bytes of server output written to a Minecraft smoke check's log file. */
export const MINECRAFT_LOG_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Which kind of Minecraft server a smoke check boots (#104 review): a Paper/Purpur jar
 * (`paper`), a modded dedicated server launched from its jar (`mod-server`), or — refused by
 * the runner before anything launches — a client (`client`/`runClient`): a smoke check boots
 * dedicated servers only, since a client has no console stdin to stop it through.
 */
export const MinecraftPreset = z.enum(["paper", "mod-server", "client"]);
export type MinecraftPreset = z.infer<typeof MinecraftPreset>;

/** A relative path that stays inside the folder it is resolved against (no `..`, no root). */
function isInsideRelative(path: string): boolean {
  if (path.startsWith("/") || path.startsWith("\\") || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    return false;
  }
  return !path.split(/[\\/]/).includes("..");
}

const insideRelative = (what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(isInsideRelative, `${what} must be relative and stay inside the project`);

const insideRelativeList = (what: string) => z.array(insideRelative(what)).max(32).default([]);

const logLines = () => z.array(z.string().trim().min(1).max(500)).max(32).default([]);

/** How long one teardown command may run before it is killed (2 minutes). */
export const CLEANUP_TEARDOWN_TIMEOUT_SEC = 120;
/** Most commands `cleanup.teardown` may list. */
export const MAX_PROJECT_TEARDOWN = 10;
/** Most globs `cleanup.disposable` may list. */
export const MAX_PROJECT_DISPOSABLE = 32;

/**
 * Project-declared worktree cleanup (`.codeden/project.json` `cleanup`). `teardown` commands run
 * in a worktree just before CodeDen removes it (stopping a dev server or Compose project, say);
 * each is bounded and its output is audited. `disposable` globs name ignored files that are safe
 * to delete with the worktree, for what the known build/cache names don't cover: each is
 * relative to the worktree root, can never match a tracked file, and is only ever matched
 * inside the worktree. A worktree with ignored files that are neither known build output nor
 * disposable is kept, naming them, unless the project declares teardown commands.
 */
export const ProjectCleanup = z
  .object({
    /** Commands run in order in the worktree before it is removed. */
    teardown: z.array(z.string().trim().min(1).max(2000)).max(MAX_PROJECT_TEARDOWN).default([]),
    /** Globs (relative, inside the worktree) of ignored files that may be deleted with it. */
    disposable: z
      .array(insideRelative("cleanup.disposable[]"))
      .max(MAX_PROJECT_DISPOSABLE)
      .default([]),
  })
  .strict();
export type ProjectCleanup = z.infer<typeof ProjectCleanup>;

/**
 * A Minecraft smoke check (§9 Project checks, #104): boot a dedicated Paper or mod server in an
 * isolated run dir, wait until it reports ready, run any console commands, ask it to stop on
 * its stdin and pass only when it prints its stop line and exits 0, every `expectLog` text was
 * seen and no `forbidLog` text was. The runner owns the process: on stop timeout, check
 * timeout or cancellation it kills the whole process tree, so no Java is left running. The
 * server's redacted combined output is written (bounded) to `logFile` inside the run dir,
 * ready to attach as evidence. Strict: an unknown key is a config error, never ignored.
 */
export const MinecraftSmokeConfig = z
  .object({
    /**
     * Which server to boot: `paper` (Paper/Purpur jar, `plugins` copied in), `mod-server` (a
     * modded dedicated server launched from its jar, `mods` copied in) or `client` (parsed so
     * the runner can refuse it with its reason; a smoke check never launches a client).
     * Default `paper`.
     */
    preset: MinecraftPreset.default("paper"),
    /**
     * The server jar relative to the session folder (e.g. `server/paper.jar`). It is copied
     * into the isolated run dir; the session tree's own copy is never run in place.
     */
    jar: insideRelative("jar"),
    /**
     * Java executable, or an argv prefix for it (e.g. `["java", "--enable-preview"]`, or a
     * wrapper launcher). Default `"java"`.
     */
    java: z
      .union([
        z.string().trim().min(1).max(500),
        z.array(z.string().trim().min(1).max(500)).min(1).max(8),
      ])
      .default("java"),
    /** Heap cap (`-Xmx`), in megabytes. Default `MINECRAFT_HEAP_DEFAULT_MB`. */
    heapMb: z
      .int()
      .min(MINECRAFT_HEAP_MIN_MB)
      .max(MINECRAFT_HEAP_MAX_MB)
      .default(MINECRAFT_HEAP_DEFAULT_MB),
    /**
     * Server port to bind on 127.0.0.1. Absent or 0: a free port is allocated for the run.
     * The server always runs offline-mode on loopback in its run dir.
     */
    port: z.int().min(0).max(65_535).optional(),
    /** Extra server arguments, passed after the jar and before `nogui`. Default none. */
    args: z.array(z.string().trim().min(1).max(500)).max(64).default([]),
    /** Plugin jars relative to the session folder, copied into the run dir's `plugins/`. */
    plugins: insideRelativeList("plugins[]"),
    /** Mod jars relative to the session folder, copied into the run dir's `mods/`. */
    mods: insideRelativeList("mods[]"),
    /**
     * The project owner accepts the Minecraft EULA, recorded in version control. Required and
     * literally `true`: without it the check refuses before launching anything, and the EULA
     * is only ever written into the isolated run dir, never into the session tree.
     */
    eula: z.literal(true),
    /** A client run (`true`) is refused before launch: dedicated servers only. */
    runClient: z.boolean().optional(),
    /** Output text that means the server is ready. Default `MINECRAFT_READY_DEFAULT`. */
    readyText: z.string().trim().min(1).max(500).default(MINECRAFT_READY_DEFAULT),
    /**
     * Output text that means the server is stopping cleanly; required before its exit counts
     * as a pass. Default `MINECRAFT_STOP_TEXT_DEFAULT`.
     */
    stopText: z.string().trim().min(1).max(500).default(MINECRAFT_STOP_TEXT_DEFAULT),
    /** Console lines sent to the server's stdin after ready, before the stop command. */
    commands: logLines(),
    /** The line sent to the server's stdin once it (and any `commands`) are done. Default `"stop"`. */
    stopCommand: z.string().trim().min(1).max(500).default("stop"),
    /** Output texts that must all appear in the (redacted) log for the check to pass. */
    expectLog: logLines(),
    /** Output texts that must not appear in the (redacted) log; a match fails the check. */
    forbidLog: logLines(),
    /**
     * Seconds to wait for the server to exit after the stop command before killing its process
     * tree (and failing the check). Default `MINECRAFT_STOP_TIMEOUT_DEFAULT_SEC`.
     */
    stopTimeoutSec: z
      .int()
      .min(1)
      .max(MINECRAFT_STOP_TIMEOUT_MAX_SEC)
      .default(MINECRAFT_STOP_TIMEOUT_DEFAULT_SEC),
    /**
     * Log file inside the run dir: the server's full redacted combined output, written as it
     * runs (bounded to `MINECRAFT_LOG_MAX_BYTES`), so it can be filed as evidence. It is
     * confined to the run dir — never a path in the session tree. Default
     * `MINECRAFT_SMOKE_LOG_DEFAULT`.
     */
    logFile: insideRelative("logFile").default(MINECRAFT_SMOKE_LOG_DEFAULT),
  })
  .strict();
export type MinecraftSmokeConfig = z.infer<typeof MinecraftSmokeConfig>;

/** A Minecraft smoke check: boot a dedicated server in isolation and stop it cleanly (above). */
export const MinecraftCheck = z
  .object({
    /** The smoke check's shape: preset, jar, EULA acceptance, log expectations and bounds. */
    minecraft: MinecraftSmokeConfig,
    /** Kill the server after this many seconds. Default `CHECK_DEFAULT_TIMEOUT_SEC`. */
    timeoutSec: z.int().min(1).max(CHECK_MAX_TIMEOUT_SEC).optional(),
  })
  .strict();
export type MinecraftCheck = z.infer<typeof MinecraftCheck>;

/** One of a project's checks: a shell command, a Minecraft smoke check, or a game check. */
export const ProjectCheck = z.union([CommandCheck, MinecraftCheck, GameCheck]);
export type ProjectCheck = z.infer<typeof ProjectCheck>;

/** Whether a check is a Minecraft smoke check rather than a shell command. */
export function isMinecraftCheck(check: ProjectCheck): check is MinecraftCheck {
  return "minecraft" in check;
}

/**
 * Whether a check is a game check (an engine action run as an argv, no shell): the runner
 * refuses it, naming the reason, when the engine or build tool is not on this machine.
 */
export function isGameCheck(check: ProjectCheck): check is GameCheck {
  return "game" in check;
}

/**
 * What a check is called on its card, in Session details and in the message to the agent: the
 * command itself, the smoke check's launch line under a `minecraft smoke (<preset>):` prefix, or
 * a game check's engine action.
 */
export function checkLabel(check: ProjectCheck): string {
  if (isGameCheck(check)) return gameCheckLabel(check.game);
  if (!isMinecraftCheck(check)) return check.command;
  const m = check.minecraft;
  const extra = m.args.length > 0 ? ` ${m.args.join(" ")}` : "";
  return `minecraft smoke (${m.preset}): ${minecraftJavaArgv(m).join(" ")} -Xmx${m.heapMb}M -jar ${m.jar}${extra} nogui`;
}

/** A Minecraft smoke config's java as an argv prefix (a bare executable becomes one item). */
export function minecraftJavaArgv(config: MinecraftSmokeConfig): string[] {
  return Array.isArray(config.java) ? config.java : [config.java];
}

/** Default thresholds for the circles guard when a project sets none (#569). */
export const CIRCLES_DEFAULTS = { failures: 3, churnEdits: 6 } as const;

/**
 * `.codeden/project.json` at a repository root (§9). Read by the runner after a worktree
 * is created: `setup` commands run in the new worktree (output streamed as
 * `workspace.setup` events), `devServer` feeds dev-server discovery and `defaultProvider`
 * is reported back to the server. `checks` are read by the server from the project's own
 * folder when a session is created, and frozen on it (`Session.checks`); so are `appTest` and
 * `devServer` (`Session.appTest`, #96). `doneGate` is read by the server from the project's own
 * folder when an agent session's done-claim is gated. Unknown keys are
 * ignored (`parseProjectConfig` reports them).
 */
export const ProjectConfigFile = z.object({
  /** Commands run in order in every new worktree, e.g. `pnpm install`. */
  setup: z.array(z.string().min(1)).default([]),
  /** A bare command string or a full definition. */
  devServer: z.union([z.string().min(1), DevServerConfig]).optional(),
  defaultProvider: ProviderId.optional(),
  /**
   * The project's checks, e.g. `pnpm typecheck` and `pnpm test`: a bare command string or a
   * definition with its own timeout. Sessions that keep going until checks pass run them after
   * each turn.
   */
  checks: z
    .array(z.union([z.string().trim().min(1).max(2000), ProjectCheck]))
    .max(MAX_PROJECT_CHECKS)
    .default([]),
  /**
   * How many of the project's checks may run at once, across all its sessions (default 1).
   * Heavy builds (Gradle, Kotlin, a whole test suite) hold gigabytes each, so the rest wait
   * in line, oldest first, and say where they are in it.
   */
  maxConcurrentBuilds: z.int().min(1).max(20).default(1),
  /**
   * Share one Cargo target directory across the project's worktrees (under the runner's home),
   * so the same dependency graph isn't rebuilt in each. Cargo's own locking serialises the
   * builds, and it is never shared across projects.
   */
  sharedCargoTarget: z.boolean().default(false),
  /**
   * Turn on Gradle's build cache (content-addressed, under the user's Gradle home) for the
   * project's checks and setup. Opt-in; a project that turns caching off itself wins.
   */
  gradleBuildCache: z.boolean().default(false),
  /** Use `sccache` as the Rust compiler wrapper when it is installed. */
  sccache: z.boolean().default(false),
  /**
   * Share one Turbo cache directory across the project's worktrees, so Turborepo task
   * outputs are reused instead of rebuilt in each.
   */
  sharedTurbo: z.boolean().default(false),
  /** Share one uv cache directory across the project's worktrees, so Python packages aren't downloaded again in each. */
  sharedUvCache: z.boolean().default(false),
  /** Share Go build and module caches across the project's worktrees, so Go packages aren't rebuilt or downloaded again in each. */
  sharedGoCache: z.boolean().default(false),
  /**
   * Event-driven hooks (§9.1): commands run when a session's agent loop reaches an event.
   * Read by the server from the project's own folder (never a session's worktree), so an agent
   * can't add a hook to the session it runs in; hooks never run for read-only sessions.
   */
  hooks: z.array(ProjectHook).max(MAX_PROJECT_HOOKS).default([]),
  /**
   * What may be cleaned up in a worktree before CodeDen removes it (see `ProjectCleanup`):
   * teardown commands and disposable ignored-file globs. Read by the runner from the
   * project's own folder, never a worktree's copy.
   */
  cleanup: ProjectCleanup.default({ teardown: [], disposable: [] }),
  /**
   * Opt-in repository map in an agent session's prompt: a bounded outline of the checkout's
   * source files and their top-level symbols. Off by default: building one costs hundreds of
   * milliseconds to seconds on a loaded machine (measured; `docs/competitive-gaps.md` §13), so
   * it is a project's choice, not every session's cost.
   */
  repoMap: z.boolean().default(false),
  /**
   * Repository map mode when `repoMap` is enabled: `"outline"` (default, deterministic sorted
   * listing) or `"ranked"` (opt-in centrality + recency ranking before truncation).
   */
  repoMapMode: z.enum(["outline", "ranked"]).default("outline"),
  /**
   * The server's done gate for agent sessions with a linked issue: when one claims done,
   * CodeDen verifies the claim and sends missing work back (#576). On by default; `false`
   * never gates in this project. Read live from the project's own folder (never a session's
   * worktree), so an agent can't turn it off in its branch; a missing or invalid file keeps
   * the default on.
   */
  doneGate: z.boolean().default(true),
  /**
   * A saved app test (a named step list with an optional starting URL) the browser panel and
   * `browser_run_app_test` run. Read from the project's own folder, never a worktree.
   */
  appTest: AppTestDefinition.optional(),
  /**
   * Opt-in batched merge-queue re-tests (#595/#598/#599, docs/DESIGN.md §10.1), off by default.
   * When `true`, the factory's merge queue stacks ready pull requests with the same re-test
   * reason and runs one CI run on the stack head, merging the stack in order when green; a red
   * stack falls back to per-PR re-tests, and revert pull requests are never batched. Read from
   * the project's own folder, never a session's worktree. Off (the default) keeps the current
   * per-PR re-test behavior.
   */
  batchedRetests: z.boolean().default(false),
  /**
   * The circles guard's thresholds for this project's sessions (#569): a command failing
   * `failures` times in a row, or one file edited `churnEdits` times in a turn, fires its
   * verdict. Read live from the project's own folder, never a session's worktree.
   */
  circles: z
    .object({
      failures: z.int().min(1).default(CIRCLES_DEFAULTS.failures),
      churnEdits: z.int().min(1).default(CIRCLES_DEFAULTS.churnEdits),
    })
    .default({ ...CIRCLES_DEFAULTS }),
});
export type ProjectConfigFile = z.infer<typeof ProjectConfigFile>;

/** Normalize `devServer` to its object form. */
export function devServerOf(config: ProjectConfigFile): DevServerConfig | undefined {
  const value = config.devServer;
  if (value === undefined) return undefined;
  return typeof value === "string" ? { command: value } : value;
}

/**
 * A session's app-test settings (#96): the project's saved `appTest` and its `devServer`,
 * frozen from the project's own folder when the session was created, like `checks`. An agent
 * that edits `.codeden/project.json` in its worktree, or an edit to the project folder
 * mid-session, can't change what a running session runs.
 */
export const SessionAppTest = z.object({
  definition: AppTestDefinition.optional(),
  devServer: DevServerConfig.optional(),
});
export type SessionAppTest = z.infer<typeof SessionAppTest>;

/** What a session freezes for app tests: null when the project has neither. */
export function sessionAppTestOf(config: ProjectConfigFile | null): SessionAppTest | null {
  const definition = config?.appTest;
  const devServer = config ? devServerOf(config) : undefined;
  if (!definition && !devServer) return null;
  return { ...(definition ? { definition } : {}), ...(devServer ? { devServer } : {}) };
}

/** Normalize `checks` to their object form, in order. */
export function checksOf(config: Pick<ProjectConfigFile, "checks"> | null): ProjectCheck[] {
  return (config?.checks ?? []).map((c) => (typeof c === "string" ? { command: c } : c));
}

/** A check's timeout in milliseconds. */
export function checkTimeoutMs(check: ProjectCheck): number {
  return (check.timeoutSec ?? CHECK_DEFAULT_TIMEOUT_SEC) * 1000;
}

/**
 * `.codeden/project.json`'s format in a few lines, for the PM's prompt, so whoever writes the
 * file gets its keys and types right.
 */
export const PROJECT_CONFIG_FORMAT = `\`.codeden/project.json\` at the repository root is a JSON object; every key is optional:
- \`setup\`: an array of shell commands run in order in every new worktree, e.g. \`["pnpm install"]\`.
- \`devServer\`: how to start the app, a command string or \`{ "command": "pnpm dev", "port": 5173, "cwd": "web" }\`.
- \`defaultProvider\`: the provider new sessions use unless one is picked: \`"claude"\`, \`"codex"\`, \`"opencode"\`, \`"cursor"\`, \`"antigravity"\`, \`"fx"\`, \`"kiro"\` or \`"pi"\`.
- \`checks\`: an array of at most ${MAX_PROJECT_CHECKS} checks that pass when they succeed, such as \`pnpm typecheck\` and \`pnpm test\`, each a string, \`{ "command": "pnpm test", "timeoutSec": 900 }\` (${CHECK_DEFAULT_TIMEOUT_SEC} s by default, at most ${CHECK_MAX_TIMEOUT_SEC}), or a Minecraft smoke check \`{ "minecraft": { "preset": "paper", "jar": "server/paper.jar", "eula": true, "plugins": ["build/libs/MyPlugin.jar"], "expectLog": ["MyPlugin enabled"], "forbidLog": ["failed to enable"] }, "timeoutSec": 600 }\`: CodeDen copies the jar (and plugins/mods) into an isolated run dir under the session folder's \`run/\`, writes offline loopback properties on a free port (or \`port\`) with a heap cap (\`heapMb\`, default ${MINECRAFT_HEAP_DEFAULT_MB}), boots it with no shell, waits for \`readyText\` (default "Done ("), sends any \`commands\` then \`stopCommand\` (default "stop") to its stdin and passes only when its stop line (\`stopText\`, default "Stopping") appears, it exits within \`stopTimeoutSec\` (default ${MINECRAFT_STOP_TIMEOUT_DEFAULT_SEC} s), every \`expectLog\` text appeared and no \`forbidLog\` text did; otherwise the server's process tree is killed, never left running. \`eula: true\` is required — the owner's acceptance recorded in version control; without it nothing launches. Its redacted log (bounded) goes to \`logFile\` inside the run dir (default \`${MINECRAFT_SMOKE_LOG_DEFAULT}\`). A game check \`{ "game": { "engine": "godot", "action": "export-release", "preset": "Windows Desktop", "output": "build/game.exe" }, "timeoutSec": 900 }\` runs the engine headless as an argv, never a shell (Godot import/check/script/export, Unity batchmode build/test, Unreal BuildCookRun, Blender --background --python), and is refused with a named reason when the engine or tool is not on the machine: CodeDen never installs engines or manages their licences (docs/game-toolchain.md). Sessions that keep going until checks pass run them after each turn.
- \`maxConcurrentBuilds\`: how many checks run at once across the project's sessions (1 by default, at most 20). The others wait in line, and a machine-wide build-lane limit applies on top.
- \`sharedCargoTarget\`: \`true\` shares one Cargo target directory across the project's worktrees, so dependencies aren't rebuilt in each (false by default).
- \`gradleBuildCache\`: \`true\` turns on Gradle's build cache for the project's checks and setup (false by default).
- \`sccache\`: \`true\` uses \`sccache\` as the Rust compiler wrapper when it is installed (false by default).
- \`sharedTurbo\`: \`true\` shares one Turbo cache directory across the project's worktrees, so Turborepo task outputs are reused (false by default).
- \`sharedUvCache\`: \`true\` shares one uv cache directory across the project's worktrees, so Python packages aren't downloaded again in each (false by default).
- \`sharedGoCache\`: \`true\` shares Go build and module caches across the project's worktrees, so Go packages aren't rebuilt or downloaded again in each (false by default).
- \`repoMap\`: \`true\` adds a bounded outline of the checkout's source files and top-level symbols to an agent session's prompt (off by default: it costs time at session start).
- \`repoMapMode\`: \`"outline"\` (default, deterministic sorted order) or \`"ranked"\` (opt-in centrality + recency ranking before truncation).
- \`doneGate\`: \`false\` turns off the server's done gate for agent sessions with a linked issue (on by default). PM, orchestrator, read-only and factory sessions are never gated; read from the project's own folder, never a session's worktree.
- \`hooks\`: commands run on agent-loop events: \`[{ "event": "post_tool", "command": "pnpm lint", "matcher": "Edit", "timeoutSec": 60 }]\`. Events: \`pre_tool\` (before a tool call: the command gets \`{ event, toolName, input, cwd, sessionId }\` as JSON on stdin; exit 0 lets the call go on to the usual permission checks, exit 2 blocks it and gives its stderr to the agent; a timeout, start failure or other exit code only warns unless the hook sets \`"required": true\`; enforced on Claude Code and Pi only, and other providers say so in the session; read when the agent starts; the command runs in the session's folder, so call its script through the \`CODEDEN_PROJECT_DIR\` environment variable, the project's own folder, where the agent's worktree edits can't change it), \`post_tool\` (after a tool call), \`turn_end\` (after a root turn) and \`turn_start\` (accepted, not run yet). \`matcher\` filters \`pre_tool\` and \`post_tool\` by tool name. At most ${MAX_PROJECT_HOOKS}, ${HOOK_DEFAULT_TIMEOUT_SEC} s each by default (at most ${HOOK_MAX_TIMEOUT_SEC}). Hooks never run for read-only sessions or in plan mode, and a running session's worktree copy of this file never changes them: CodeDen reads hooks from the project's own folder.
- \`cleanup\`: what CodeDen may clean up in a worktree before removing it: \`{ "teardown": ["docker compose down"], "disposable": [".venv/**", "**/__pycache__/**"] }\`. \`teardown\` commands run in the worktree (each bounded to ${CLEANUP_TEARDOWN_TIMEOUT_SEC} s, at most ${MAX_PROJECT_TEARDOWN}) and their output is recorded; \`disposable\` globs (at most ${MAX_PROJECT_DISPOSABLE}, relative to the worktree root) mark ignored files that are safe to delete with it. They never match tracked files and never reach outside the worktree. Known build and cache folders (\`node_modules\`, \`dist\`, \`.venv\`, \`__pycache__\`, \`.pytest_cache\`, \`target\`, \`.gradle\` and the like) need no glob.
- \`appTest\`: a saved browser smoke test the panel and the agent run: \`{ "name": "home", "url": "http://localhost:5173", "steps": [{ "kind": "goto", "url": "http://localhost:5173" }, { "kind": "assertText", "text": "Welcome" }, { "kind": "screenshot", "name": "home" }] }\`. Step kinds: \`goto\`, \`click\` (ref or text), \`fill\` (ref or label, text), \`assertText\`, \`assertSelector\`, \`assertStatusBelow\`, \`assertNoConsoleErrors\`, \`screenshot\`.
- \`batchedRetests\`: \`true\` turns on batched merge-queue re-tests for the project's factory: ready pull requests with the same re-test reason are stacked and re-tested in one CI run on the stack head, then merged in stack order when green; a red stack falls back to per-PR re-tests from the first red one, and revert pull requests are never batched (off by default). Read from the project's own folder, never a session's worktree. Off keeps the current per-PR re-test behavior.
- \`circles\`: the circles guard's thresholds: \`{ "failures": 3, "churnEdits": 6 }\` by default — the same command failing \`failures\` times in a row stops the turn, and one file edited \`churnEdits\` times in a turn cards it as churn. Read live from the project's own folder, never a session's worktree.
Example: \`{ "setup": ["pnpm install"], "checks": ["pnpm typecheck", "pnpm test"] }\`
Other keys are ignored. A value of the wrong type (\`checks\` as a string, say) makes CodeDen ignore the whole file, so none of its setup commands or checks run.`;

/** What is wrong with a `.codeden/project.json`, as `parseProjectConfig` reports it. */
export interface ProjectConfigParse {
  /** The config CodeDen uses: null when the file isn't valid JSON or fails the schema. */
  config: ProjectConfigFile | null;
  /**
   * Each problem in a line, `path: message`: schema errors, and keys CodeDen doesn't know (which
   * are ignored, so the file still applies), with the known key a typo most likely meant.
   */
  problems: string[];
}

const KNOWN_KEYS = Object.keys(ProjectConfigFile.shape);
const IGNORED_FILE =
  "the whole file is ignored until this is fixed: no setup commands or checks run";

/** Edit distance between two short strings. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next[j] = Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + cost);
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** The known key an unknown one most likely meant (`check` → `checks`), if any is close. */
function nearestKey(key: string): string | undefined {
  const k = key.toLowerCase();
  let best: { key: string; d: number } | undefined;
  for (const known of KNOWN_KEYS) {
    const n = known.toLowerCase();
    const contains = Math.min(k.length, n.length) >= 4 && (k.includes(n) || n.includes(k));
    const d = distance(k, n);
    if ((d <= 2 || contains) && (!best || d < best.d)) best = { key: known, d };
  }
  return best?.key;
}

function issueText(issue: { path: PropertyKey[]; message: string }): string {
  const path = issue.path
    .map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`))
    .join("");
  return path ? `${path}: ${issue.message}` : issue.message;
}

function unknownKeys(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  return Object.keys(value)
    .filter((key) => !KNOWN_KEYS.includes(key))
    .map((key) => {
      const near = nearestKey(key);
      return `${key}: unknown key, ignored${near ? `; did you mean \`${near}\`?` : ""}`;
    });
}

/**
 * Parse the text of a `.codeden/project.json` and say what is wrong with it, so a mistake doesn't
 * quietly switch the project's setup or checks off. Unknown keys are only reported: the rest of
 * the file still applies. Invalid JSON or a schema error gives a null config.
 */
export function parseProjectConfig(raw: string): ProjectConfigParse {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { config: null, problems: [`not valid JSON: ${reason}`, IGNORED_FILE] };
  }
  const unknown = unknownKeys(value);
  const parsed = ProjectConfigFile.safeParse(value);
  if (parsed.success) return { config: parsed.data, problems: unknown };
  return {
    config: null,
    problems: [...parsed.error.issues.map(issueText), ...unknown, IGNORED_FILE],
  };
}
