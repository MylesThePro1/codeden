import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { CHECK_RULES, listRules, readSmallFile, UNREADABLE } from "../acp/allow-lists";

/**
 * Kiro's own permission rules let it run tools without asking, so CodeDen never sees those
 * calls. Rules come from `~/.kiro/settings/permissions.yaml` (user scope; workspace rules live
 * under `~/.kiro/workspace-roots/<hash>/`, outside the repository) and from agent profiles,
 * whose `allowedTools` pre-approve tools. The session warns on its first turn, like Cursor's
 * worktree allow-list; Kiro's own files are protected from writes by the risk classifier.
 */
const AUTO_ALLOW = /effect\s*:\s*["']?(allow|evaluate)\b|policies\s*:\s*\[?[^\s\]]/i;
const AGENT_ALLOW =
  /["']?allowedTools["']?\s*:\s*(\[\s*[^\s\]]|\n\s*-|-[ \t])|"effect"\s*:\s*"(allow|evaluate)"/i;

/** At most this many agent profiles are read per folder. */
const MAX_AGENTS = 50;

function agentFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => /\.(json|ya?ml)$/i.test(name))
      .sort()
      .slice(0, MAX_AGENTS)
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

/** `~/…` for a file under the home, the worktree-relative path for one in it, else the path. */
function shown(file: string, home: string, cwd: string): string {
  const near = path.relative(home, file);
  if (!near.startsWith("..") && !path.isAbsolute(near)) {
    return path.join("~", near).replace(/\\/g, "/");
  }
  const inside = path.relative(cwd, file);
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) return inside.replace(/\\/g, "/");
  return file;
}

/**
 * The first-turn warning for Kiro's own permission rules, or undefined when there are none.
 * A file that can't be read safely is reported too: it may hide rules. Never throws.
 */
export function kiroAllowListNotice(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const home = (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
  const found: string[] = [];
  let unreadable = false;
  const read = (file: string, pattern: RegExp) => {
    const text = readSmallFile(file);
    if (text === null) unreadable = true;
    else if (text !== undefined && pattern.test(text)) found.push(shown(file, home, cwd));
  };
  for (const file of [
    path.join(home, ".kiro", "settings", "permissions.yaml"),
    path.join(cwd, ".kiro", "settings", "permissions.yaml"),
  ]) {
    read(file, AUTO_ALLOW);
  }
  for (const dir of [path.join(home, ".kiro", "agents"), path.join(cwd, ".kiro", "agents")]) {
    for (const file of agentFiles(dir)) read(file, AGENT_ALLOW);
  }
  if (!found.length && !unreadable) return undefined;
  const rules = found.length ? listRules(found) : UNREADABLE;
  return `Kiro has its own permission rules (${rules}), so it runs what they allow without asking and CodeDen's approvals never see those calls. ${CHECK_RULES}`;
}
