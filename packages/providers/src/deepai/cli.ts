import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentEnv } from "../util/agent-env";
import type { ResolvedCommand } from "../util/exec";

/** The CLI inside DeepAI Code's desktop app, run by the app's own Electron as Node.js. */
export interface DeepaiCli {
  command: ResolvedCommand;
  /** Arguments before the CLI's own: its script inside the app. */
  prefix: string[];
}

/**
 * The installed app's CLI. The app also writes a `deepai.cmd` that does the same, but a batch
 * file would put the user's text through cmd.exe's quoting.
 */
export function findDeepaiCli(): DeepaiCli | null {
  const app = appPaths();
  return app && existsSync(app.exe)
    ? { command: { kind: "native", path: app.exe }, prefix: [app.script] }
    : null;
}

function appPaths(): { exe: string; script: string } | null {
  const script = ["server.asar", "apps", "server", "dist", "bin.mjs"];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (!local) return null;
    const dir = join(local, "Programs", "deepai-code-desktop");
    return { exe: join(dir, "DeepAI Code.exe"), script: join(dir, "resources", ...script) };
  }
  if (process.platform !== "darwin") return null;
  const contents = "/Applications/DeepAI Code.app/Contents";
  return {
    exe: join(contents, "MacOS", "DeepAI Code"),
    script: join(contents, "Resources", ...script),
  };
}

export function defaultDeepaiHome(): string {
  return join(homedir(), ".deepai-code");
}

/** The agent environment, plus the switch that makes the app's binary act as its CLI. */
export function deepaiEnv(home: string, extra?: Record<string, string>): Record<string, string> {
  return { ...agentEnv(extra), T3CODE_HOME: home, ELECTRON_RUN_AS_NODE: "1" };
}
