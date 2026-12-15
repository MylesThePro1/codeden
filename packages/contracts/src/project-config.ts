import { z } from "zod";
import { ProviderId } from "./common";

/** Dev-server definition in `.codeden/project.json`. */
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
 * A shell-command check (§9 Project checks): a command such as `pnpm typecheck` or `pnpm test`
 * that passes when it exits 0. CodeDen runs it in a session's working directory after each
 * turn when the session keeps going until checks pass.
 */
export const CommandCheck = z.object({
  /** Shell command, run in the session's working directory. */
  command: z.string().trim().min(1).max(2000),
  /** Kill the command after this many seconds. Default `CHECK_DEFAULT_TIMEOUT_SEC`. */
  timeoutSec: z.int().min(1).max(CHECK_MAX_TIMEOUT_SEC).optional(),
});
export type CommandCheck = z.infer<typeof CommandCheck>;

/** Seconds a Minecraft server may take to stop after the stop command before it is killed. */
export const MINECRAFT_STOP_TIMEOUT_DEFAULT_SEC = 30;
/** Longest a Minecraft server may take to stop after the stop command. */
export const MINECRAFT_STOP_TIMEOUT_MAX_SEC = 300;
/** Text a Minecraft server prints once it has started (Paper, Fabric and Forge all print it). */
export const MINECRAFT_READY_DEFAULT = "Done (";
/** Where a Minecraft smoke check writes its full log, under the session's folder. */
export const MINECRAFT_SMOKE_LOG_DEFAULT = "logs/codeden-minecraft-smoke.log";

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

/**
 * A Minecraft smoke check (§9 Project checks, #104): boot a Paper or mod server, wait until it
 * reports ready, ask it to stop on its stdin and pass only when it exits cleanly. The runner
 * owns the process: on stop timeout, check timeout or cancellation it kills the whole process
 * tree, so no Java is left running. The server's combined output is written to `logFile` under
 * the session's folder, ready to attach as evidence.
 */
export const MinecraftSmokeConfig = z.object({
  /**
   * The server's argv, run without a shell in `cwd` (or the session's folder): typically
   * `["java", "-Xmx2G", "-jar", "paper.jar", "nogui"]`. Paths in it are relative to `cwd`.
   */
  command: z.array(z.string().trim().min(1).max(1000)).min(1).max(64),
  /** Server folder relative to the session's folder; the argv's paths are relative to it. */
  cwd: insideRelative("cwd").optional(),
  /** Output text that means the server is ready. Default `MINECRAFT_READY_DEFAULT`. */
  readyText: z.string().trim().min(1).max(500).default(MINECRAFT_READY_DEFAULT),
  /** Line sent to the server's stdin once it is ready. Default `"stop"`. */
  stopCommand: z.string().trim().min(1).max(500).default("stop"),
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
   * Log file relative to the session's folder: the server's full combined output, written as it
   * runs, so it can be filed as evidence. Default `MINECRAFT_SMOKE_LOG_DEFAULT`.
   */
  logFile: insideRelative("logFile").default(MINECRAFT_SMOKE_LOG_DEFAULT),
});
export type MinecraftSmokeConfig = z.infer<typeof MinecraftSmokeConfig>;

/** A Minecraft smoke check: boot a server, wait for ready, stop it cleanly (see above). */
export const MinecraftCheck = z.object({
  /** The smoke check's shape: server argv, ready text, stop handling and log file. */
  minecraft: MinecraftSmokeConfig,
  /** Kill the server after this many seconds. Default `CHECK_DEFAULT_TIMEOUT_SEC`. */
  timeoutSec: z.int().min(1).max(CHECK_MAX_TIMEOUT_SEC).optional(),
});
export type MinecraftCheck = z.infer<typeof MinecraftCheck>;

/** One of a project's checks: a shell command, or a Minecraft smoke check. */
export const ProjectCheck = z.union([CommandCheck, MinecraftCheck]);
export type ProjectCheck = z.infer<typeof ProjectCheck>;

/** Whether a check is a Minecraft smoke check rather than a shell command. */
export function isMinecraftCheck(check: ProjectCheck): check is MinecraftCheck {
  return "minecraft" in check;
}

/**
 * What a check is called on its card, in Session details and in the message to the agent: the
 * command itself, or the smoke check's argv under a `minecraft smoke:` prefix.
 */
export function checkLabel(check: ProjectCheck): string {
  return isMinecraftCheck(check)
    ? `minecraft smoke: ${check.minecraft.command.join(" ")}`
    : check.command;
}

/**
 * `.codeden/project.json` at a repository root (§9). Read by the runner after a worktree
 * is created: `setup` commands run in the new worktree (output streamed as
 * `workspace.setup` events), `devServer` feeds dev-server discovery and `defaultProvider`
 * is reported back to the server. `checks` are read by the server from the project's own
 * folder when a session is created, and frozen on it (`Session.checks`). Unknown keys are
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
});
export type ProjectConfigFile = z.infer<typeof ProjectConfigFile>;

/** Normalize `devServer` to its object form. */
export function devServerOf(config: ProjectConfigFile): DevServerConfig | undefined {
  const value = config.devServer;
  if (value === undefined) return undefined;
  return typeof value === "string" ? { command: value } : value;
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
- \`defaultProvider\`: the provider new sessions use unless one is picked: \`"claude"\`, \`"codex"\`, \`"opencode"\`, \`"cursor"\` or \`"antigravity"\`.
- \`checks\`: an array of at most ${MAX_PROJECT_CHECKS} checks that pass when they succeed, such as \`pnpm typecheck\` and \`pnpm test\`, each a string, \`{ "command": "pnpm test", "timeoutSec": 900 }\` (${CHECK_DEFAULT_TIMEOUT_SEC} s by default, at most ${CHECK_MAX_TIMEOUT_SEC}), or a Minecraft smoke check \`{ "minecraft": { "command": ["java", "-jar", "server/paper.jar", "nogui"], "cwd": "server" }, "timeoutSec": 600 }\`: CodeDen boots the server (no shell), waits for its \`readyText\` (default "Done ("), sends \`stopCommand\` (default "stop") to its stdin and passes only when it exits within \`stopTimeoutSec\` (default ${MINECRAFT_STOP_TIMEOUT_DEFAULT_SEC} s); otherwise the server's process tree is killed, never left running. Its full log goes to \`logFile\` (default \`${MINECRAFT_SMOKE_LOG_DEFAULT}\`) under the session folder. Sessions that keep going until checks pass run them after each turn.
- \`maxConcurrentBuilds\`: how many checks run at once across the project's sessions (1 by default, at most 20). The others wait in line.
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
