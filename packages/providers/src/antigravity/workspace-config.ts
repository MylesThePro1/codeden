import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import { ProviderSessionError } from "../adapter";

/**
 * A repository's own agent config, which Antigravity CLI reads from the workspace it starts in:
 * its permissions, the hooks it runs and the MCP servers it starts. Anyone who can commit to the
 * repository (or open a pull request a session checks out) chooses them.
 *
 * CodeDen asks before the CLI uses them: unless the person allowed it
 * (`Settings.providers.repositoryAgentConfig`, sent as
 * `SessionOptions.allowRepositoryAgentConfig`), a session doesn't start in a workspace that has
 * one, and the message names the files and how to allow them.
 */
export const ANTIGRAVITY_AGENTS_CONFIG_FILES = [
  ".agents/settings.json",
  ".agents/hooks.json",
  ".agents/mcp_config.json",
] as const;

export const WORKSPACE_CONFIG_NOT_ALLOWED = "workspace_config_not_allowed";

/** Which of the files exist (as anything: a file, a folder, a link) in the given folders. */
export function agentsConfigFound(dirs: readonly (string | undefined)[]): string[] {
  const found = new Set<string>();
  for (const dir of dirs) {
    if (!dir) continue;
    for (const file of ANTIGRAVITY_AGENTS_CONFIG_FILES) {
      try {
        lstatSync(join(dir, file));
        found.add(file);
      } catch {
        // Not there.
      }
    }
  }
  return [...found];
}

export function workspaceConfigMessage(files: readonly string[]): string {
  return `This workspace has its own Antigravity CLI config (${files.join(", ")}), which can change its permissions, run hooks and start MCP servers. CodeDen asks before Antigravity CLI uses it: check the files, then turn on Settings → Providers → "Use a repository's own agent config", or start the session with another provider.`;
}

/**
 * Refuses to start a session in a workspace (or the project's own folder) that has the
 * repository's own agent config, unless the person allowed it.
 */
export function checkWorkspaceConfig(
  opts: Pick<SessionOptions, "cwd" | "projectDir" | "allowRepositoryAgentConfig">,
): void {
  if (opts.allowRepositoryAgentConfig === true) return;
  const files = agentsConfigFound([opts.cwd, opts.projectDir]);
  if (files.length === 0) return;
  throw new ProviderSessionError(
    WORKSPACE_CONFIG_NOT_ALLOWED,
    workspaceConfigMessage(files),
    "setup",
  );
}
