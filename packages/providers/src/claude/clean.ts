import type { Settings } from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeSdkModule } from "./sdk";

/**
 * Settings that start a session without the hooks in settings files and without plugins
 * (`SessionOptions.cleanSession`). Ported from ta1kun/codeden / upstream #783.
 *
 * A `--settings` override rather than `settingSources`, which would also drop the user's
 * CLAUDE.md and permission rules. `disableAllHooks` leaves in-process SDK hooks running, so
 * CodeDen's PreToolUse gate stays; it can't spare the repository's hooks. Plugins have no single
 * off switch: each one in the settings is turned off by its id, except Claude Code's built-in
 * ones (they load AGENTS.md, for example).
 */
export async function cleanSettings(
  resolveSettings: ClaudeSdkModule["resolveSettings"],
  cwd: string,
): Promise<Settings> {
  const { effective } = await resolveSettings({ cwd });
  const plugins = Object.keys(effective.enabledPlugins ?? {}).filter(
    (id) => !id.endsWith("@builtin"),
  );
  return {
    disableAllHooks: true,
    enabledPlugins: Object.fromEntries(plugins.map((id) => [id, false])),
  };
}
