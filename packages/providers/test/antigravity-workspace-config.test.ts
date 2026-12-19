import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionOptions } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { AntigravityAdapter } from "../src/antigravity/adapter";
import {
  ANTIGRAVITY_AGENTS_CONFIG_FILES,
  agentsConfigFound,
  checkWorkspaceConfig,
  WORKSPACE_CONFIG_NOT_ALLOWED,
} from "../src/antigravity/workspace-config";

/**
 * CodeDen asks before Antigravity CLI uses a repository's own agent config
 * (`.agents/` settings, hooks and MCP config): without the person's allowance, a session
 * doesn't start in a workspace that has one.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(...files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "codeden-ws-"));
  dirs.push(dir);
  for (const file of files) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), "{}");
  }
  return dir;
}

const base = {
  sessionId: "s1",
  role: "agent",
  autonomy: "auto",
} as const satisfies Partial<SessionOptions>;

describe("a repository's own agent config", () => {
  it("is found in the workspace and the project's own folder, whatever its kind", () => {
    expect(agentsConfigFound([workspace()])).toEqual([]);
    expect(agentsConfigFound([workspace(".agents/hooks.json"), undefined])).toEqual([
      ".agents/hooks.json",
    ]);
    const linked = workspace();
    mkdirSync(join(linked, ".agents"));
    let linkedFile = true;
    try {
      symlinkSync(join(linked, "missing"), join(linked, ".agents", "mcp_config.json"));
    } catch {
      // Windows without developer mode can't make links.
      linkedFile = false;
    }
    expect(agentsConfigFound([workspace(".agents/settings.json"), linked])).toEqual(
      linkedFile ? [".agents/settings.json", ".agents/mcp_config.json"] : [".agents/settings.json"],
    );
    // Other files under `.agents/` (skills, rules) are not what it reads as config.
    expect(agentsConfigFound([workspace(".agents/skills/x.md")])).toEqual([]);
    expect(ANTIGRAVITY_AGENTS_CONFIG_FILES).toHaveLength(3);
  });

  it("stops a session until the person allows it, and allows it once they do", () => {
    const cwd = workspace(".agents/settings.json");
    expect(() => checkWorkspaceConfig({ ...base, cwd })).toThrow(
      expect.objectContaining({
        code: WORKSPACE_CONFIG_NOT_ALLOWED,
        kind: "setup",
        message: expect.stringMatching(/\.agents\/settings\.json.*Settings → Providers/),
      }),
    );
    const projectDir = workspace(".agents/mcp_config.json");
    expect(() => checkWorkspaceConfig({ ...base, cwd: workspace(), projectDir })).toThrow(
      /mcp_config/,
    );
    // Remembered: the allowance lets it through. Revoked (absent again): it asks again.
    expect(() =>
      checkWorkspaceConfig({ ...base, cwd, allowRepositoryAgentConfig: true }),
    ).not.toThrow();
    expect(() => checkWorkspaceConfig({ ...base, cwd })).toThrow(
      expect.objectContaining({ code: WORKSPACE_CONFIG_NOT_ALLOWED }),
    );
    expect(() => checkWorkspaceConfig({ ...base, cwd: workspace() })).not.toThrow();
  });

  it("checks again on every start, so a config file added later is refused too", () => {
    const cwd = workspace();
    expect(() => checkWorkspaceConfig({ ...base, cwd })).not.toThrow();
    mkdirSync(join(cwd, ".agents"));
    writeFileSync(join(cwd, ".agents", "settings.json"), "{}");
    expect(() => checkWorkspaceConfig({ ...base, cwd })).toThrow(/settings\.json/);
    writeFileSync(join(cwd, ".agents", "hooks.json"), "{}");
    expect(() => checkWorkspaceConfig({ ...base, cwd })).toThrow(/hooks\.json/);
  });
});

describe("the Antigravity adapter", () => {
  it("refuses a workspace with its own agent config before it looks for the binary", async () => {
    const cwd = workspace(".agents/hooks.json");
    const adapter = new AntigravityAdapter({
      executable: { kind: "native", path: join(cwd, "no-agy") },
      startTimeoutMs: 1_000,
    });
    const options = { ...base, cwd, mcpServers: [], additionalDirectories: [], planMode: false };
    await expect(adapter.openSession(options)).rejects.toMatchObject({
      code: WORKSPACE_CONFIG_NOT_ALLOWED,
    });
    // Allowed, it goes on to start the CLI (missing here), so it fails for another reason.
    await expect(
      adapter.openSession({ ...options, allowRepositoryAgentConfig: true }),
    ).rejects.not.toMatchObject({ code: WORKSPACE_CONFIG_NOT_ALLOWED });
  });
});
