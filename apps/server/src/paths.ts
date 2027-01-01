import { lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  firstLinkedComponent,
  resolveWorktreesDir,
  type WorktreesResolution,
} from "@codeden/contracts";

/**
 * Resolve the data directory (§6): explicit value, then `CODEDEN_HOME`, then `~/.codeden`.
 * Two copies can run side by side with different homes and ports.
 */
export function resolveHome(explicit?: string): string {
  const fromEnv = process.env.CODEDEN_HOME;
  if (explicit) return resolve(explicit);
  if (fromEnv) return resolve(fromEnv);
  return join(homedir(), ".codeden");
}

/**
 * Where new workspaces go (#172): `CODEDEN_WORKTREES` wins over the persisted
 * `Settings.worktrees.directory`, which wins over `<home>/wt`. `roots` always
 * lists the legacy folder first, so older workspaces stay managed.
 */
export function resolveWorktrees(home: string, setting?: string | null): WorktreesResolution {
  return resolveWorktreesDir({ home, setting, env: process.env.CODEDEN_WORKTREES });
}

/**
 * The shallowest existing component of `dir` that is a symlink/junction, if
 * any. Components shared with `boundary` (the home) are skipped — see
 * `firstLinkedComponent` in contracts.
 */
export function linkedComponent(dir: string, boundary?: string): string | null {
  return firstLinkedComponent(
    resolve(dir),
    (prefix) => {
      try {
        return lstatSync(prefix).isSymbolicLink();
      } catch {
        return false;
      }
    },
    process.platform,
    boundary,
  );
}

/**
 * Create `dir` (a workspaces root) unless it is reached through a folder link.
 * Returns the link it refused because of, or null when the folder is ready.
 */
export function ensureWorktreesRoot(dir: string, boundary?: string): string | null {
  const linked = linkedComponent(dir, boundary);
  if (linked) return linked;
  mkdirSync(dir, { recursive: true });
  return linkedComponent(dir, boundary);
}

/** Well-known paths inside the data directory. */
export function homePaths(home: string) {
  return {
    home,
    db: join(home, "codeden.db"),
    settings: join(home, "settings.json"),
    token: join(home, "install-token"),
    /** Network access switch, password hash and remote sessions (§15.1). */
    remoteAccess: join(home, "remote-access.json"),
    /** Remote agent tokens (handed to external agents, #176): their hashes only. */
    remoteAgents: join(home, "remote-agents.json"),
    /** Chat bridge (#272): provider, chat id and what it posted; its secret is in the keychain. */
    chatBridge: join(home, "chat-bridge.json"),
    /** Failed remote sign-ins (address and time, never the password). */
    remoteAccessLog: join(home, "logs", "remote-access.log"),
    serverLock: join(home, "server.json"),
    runnerDir: join(home, "runner"),
    runnerLock: join(home, "runner", "runner.json"),
    /** Legacy workspaces folder; new workspaces may live in the resolved one (#172). */
    worktrees: join(home, "wt"),
    artifacts: join(home, "artifacts"),
    /** Attachments uploaded in the app, waiting for the message that sends them. */
    uploads: join(home, "uploads"),
    /** Cold transcripts of old archived sessions (gzip NDJSON, #640). */
    archives: join(home, "archives"),
    logs: join(home, "logs"),
    /** The orchestrator's working directory (§8.1). */
    orchestrator: join(home, "orchestrator"),
    /** Copies of config files taken before the editors overwrite them (§12.4). */
    backups: join(home, "backups"),
    /** Hooks switched off on the Agents page, until they are enabled again (§12.4). */
    disabledHooks: join(home, "agent-config", "disabled-hooks.json"),
    /** Dependencies installed on demand, e.g. Claude Code support (§14). */
    deps: join(home, "deps"),
    /** Models downloaded on demand, e.g. local Whisper for dictation (§11.3). */
    models: join(home, "models"),
  };
}
export type HomePaths = ReturnType<typeof homePaths>;

/** Create the data directory layout if missing. */
export function ensureHome(home: string): HomePaths {
  const paths = homePaths(home);
  for (const dir of [
    paths.home,
    paths.runnerDir,
    paths.worktrees,
    paths.artifacts,
    paths.archives,
    paths.logs,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  // An env-configured workspaces folder is created here too; a linked one is
  // left alone (allocation and doctor refuse it with the reason).
  const envDir = process.env.CODEDEN_WORKTREES?.trim();
  if (envDir && resolve(envDir) !== resolve(paths.worktrees)) ensureWorktreesRoot(envDir, home);
  return paths;
}
