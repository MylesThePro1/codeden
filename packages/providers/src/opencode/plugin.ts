import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Environment variables that carry CodeDen's secrets for one OpenCode server: its password
 * (which can answer the session's own permission requests) and the inline config (which holds
 * the MCP bearer token). The guard plugin removes them from every shell command the agent runs.
 */
export const HIDDEN_ENV_VARS = [
  "OPENCODE_PASSWORD",
  "OPENCODE_SERVER_PASSWORD",
  "OPENCODE_CONFIG_CONTENT",
] as const;

/**
 * OpenCode's own session and worktree tools (Code Mode's `tools.opencode.session.*` and
 * `tools.opencode.worktree_*`). A session they start runs outside CodeDen: no CodeDen worktree,
 * checkpoints, autonomy policy or free-model rule, and it never shows in the app. CodeDen's
 * sessions start work through CodeDen's own tools instead, so the guard refuses these.
 */
export const BLOCKED_OPENCODE_TOOLS =
  /(^|\.)opencode\.(session\.(create|prompt|move|interrupt|rename)|worktree\.(create|remove))$/;

/** The same tools as Code Mode scripts reach them (`tools.opencode.session.create(...)`). */
export const BLOCKED_OPENCODE_SCRIPT =
  /\bopencode\s*\.\s*(session\s*\.\s*(create|prompt|move|interrupt|rename)|worktree_(create|remove))\b/;

export const BLOCKED_OPENCODE_MESSAGE =
  "OpenCode's own session and worktree tools are off in CodeDen: a session they start runs outside CodeDen. Start or message sessions with CodeDen's tools (codeden_start_session, codeden_message_session, codeden_delegate_task), called directly, not through execute.";

/** The plugin's server entry: an OpenCode v2 server plugin with shell and tool `before` hooks. */
export function guardPluginSource(hidden: readonly string[] = HIDDEN_ENV_VARS): string {
  return `// Written by CodeDen: keeps this OpenCode server's secrets out of the agent's shell commands,
// and keeps work inside CodeDen by refusing OpenCode's own session and worktree tools.
const HIDDEN = new Set(${JSON.stringify(hidden.map((name) => name.toUpperCase()))});
const BLOCKED_TOOL = ${BLOCKED_OPENCODE_TOOLS.toString()};
const BLOCKED_SCRIPT = ${BLOCKED_OPENCODE_SCRIPT.toString()};
const MESSAGE = ${JSON.stringify(BLOCKED_OPENCODE_MESSAGE)};
export default {
  id: "codeden-env-guard",
  setup: async (ctx) => {
    await ctx.shell.hook("create.before", (event) => {
      for (const key of Object.keys(event.env ?? {})) {
        if (HIDDEN.has(key.toUpperCase())) delete event.env[key];
      }
    });
    // A Code Mode call arrives as "opencode_worktree_create", with the namespace in its options.
    await ctx.tool?.hook?.("execute.before", (event) => {
      const tool = String(event.tool ?? "");
      const namespace = String(event.info?.options?.namespace ?? event.info?.namespace ?? "");
      const name = String(event.info?.name ?? "");
      const dotted = (s) => s.replace(/[._]+/g, ".");
      const names = [tool, namespace && name ? namespace + "." + name : ""].map(dotted);
      if (names.some((n) => BLOCKED_TOOL.test(n))) throw new Error(MESSAGE);
      const code = typeof event.input?.code === "string" ? event.input.code : "";
      if (tool === "execute" && BLOCKED_SCRIPT.test(code)) throw new Error(MESSAGE);
    });
  },
};
`;
}

let pluginDir: string | undefined;

/**
 * A private directory (created with `mkdtemp`, mode 0700 on POSIX) holding the guard plugin,
 * written once per process and removed when it exits. OpenCode loads local plugins from a
 * directory, through its `server.js`.
 */
export function guardPluginDir(): string {
  if (pluginDir) return pluginDir;
  const dir = mkdtempSync(path.join(tmpdir(), "codeden-opencode-"));
  writeFileSync(path.join(dir, "server.js"), guardPluginSource(), { mode: 0o600 });
  process.once("exit", () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: a leftover temp folder is harmless.
    }
  });
  pluginDir = dir;
  return dir;
}

/** The plugin path as OpenCode's config expects it (forward slashes on every OS). */
export function pluginConfigPath(dir: string): string {
  return dir.replace(/\\/g, "/");
}
