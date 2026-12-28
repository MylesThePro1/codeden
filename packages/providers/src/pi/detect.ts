import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { ProviderIssue, ProviderStatus } from "@codeden/contracts";
import {
  brokenInstallMessage,
  type DetectExeOptions,
  lookupForDetect,
  unverifiedMessage,
} from "../util/detect-exe";
import { type ResolvedCommand, runCommand } from "../util/exec";

export const PI_PROVIDER_ID = "pi";

export const PI_INSTALL_COMMAND = "npm install -g @earendil-works/pi-coding-agent";
export const PI_UPGRADE_COMMAND = "pi update";

/**
 * The oldest Pi CodeDen runs. Pi did not document a stable RPC version number when this adapter
 * was written, so the check is what the installed copy advertises (`--mode rpc` and
 * `--extension` in `--help`), not a guessed version.
 */
export const PI_RPC_MISSING_MESSAGE =
  "This Pi does not support RPC mode with extensions. Update it with `pi update`.";

/** Pi's agent folder: `$PI_CODING_AGENT_DIR`, else `~/.pi/agent` (its settings and logins). */
export function piAgentDir(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_CODING_AGENT_DIR || path.join(home, ".pi", "agent");
}

/**
 * The startup model the user picked in Pi's own settings (`defaultProvider` and `defaultModel`),
 * which is the one whose credentials say whether Pi is ready. Reads settings, never a credential.
 */
export function readPiDefaultModel(
  dir: string = piAgentDir(),
): { provider?: string; model?: string } | undefined {
  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return undefined;
  }
  const provider =
    typeof settings.defaultProvider === "string" ? settings.defaultProvider : undefined;
  const model = typeof settings.defaultModel === "string" ? settings.defaultModel : undefined;
  if (!provider && !model) return undefined;
  return { ...(provider ? { provider } : {}), ...(model ? { model } : {}) };
}

/** What `pi auth check` said about the startup model. */
export interface PiAuth {
  loggedIn: boolean | null;
  authMethod: string | null;
  /** Why it could not be confirmed. */
  note?: string;
}

/**
 * Ask Pi whether its startup model is ready (`pi auth check --provider … --model …`): exit 0
 * `ready`, 1 `not_ready` (no credentials), 2 `invalid` (stored credentials Pi can't use). Pi calls
 * a provider whose key comes from the environment "invalid" even when it works, so 2 is reported
 * as unknown, never as signed out. Credentials are never read.
 */
export async function readPiAuth(
  exe: ResolvedCommand,
  opts: { agentDir?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<PiAuth> {
  const startup = readPiDefaultModel(opts.agentDir);
  if (!startup?.provider && !startup?.model) {
    return {
      loggedIn: null,
      authMethod: null,
      note: "Pi has no startup model in its settings, so there is no login to check",
    };
  }
  const args = ["auth", "check", "--json"];
  if (startup.provider) args.push("--provider", startup.provider);
  if (startup.model) args.push("--model", startup.model);
  const run = await runCommand(exe, args, {
    timeoutMs: opts.timeoutMs ?? 15_000,
    ...(opts.env ? { env: opts.env } : {}),
  });
  const answer = parseAuthCheck(run.stdout);
  const method = startup.provider ?? null;
  if (run.code === 0) return { loggedIn: true, authMethod: method };
  if (run.code === 1) {
    return { loggedIn: false, authMethod: method, ...(answer ? { note: answer } : {}) };
  }
  if (run.code === 2) {
    return {
      loggedIn: null,
      authMethod: method,
      note: answer ? `Pi reports ${answer}` : "Pi reports its credentials as invalid",
    };
  }
  return {
    loggedIn: null,
    authMethod: method,
    note: run.error?.message || "`pi auth check` did not answer",
  };
}

/** The `reason` of `pi auth check --json`, for a note ("credentials_not_configured"). */
function parseAuthCheck(stdout: string): string | undefined {
  try {
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    return typeof parsed.reason === "string" ? parsed.reason : undefined;
  } catch {
    return undefined;
  }
}

export interface PiDetectOptions extends DetectExeOptions {
  /** Reads the login (default `readPiAuth()` against the installed copy). */
  auth?: (exe: ResolvedCommand) => Promise<PiAuth>;
}

/**
 * Find a working `pi` (PATH, then its installer's folders), check that it has the RPC mode and
 * extension support CodeDen drives, and ask Pi about its login (§14). The user's own Pi login,
 * settings and extensions are reused; CodeDen holds no credentials. Never throws.
 */
export async function detectPi(opts: PiDetectOptions = {}): Promise<ProviderStatus> {
  const status: ProviderStatus = {
    providerId: PI_PROVIDER_ID,
    installed: false,
    version: null,
    executablePath: null,
    loggedIn: null,
    authMethod: null,
    account: null,
    loginExpiresAt: null,
    supported: false,
    issues: [],
    checkedAt: new Date().toISOString(),
  };
  const issues: ProviderIssue[] = [];
  const install = { kind: "install" as const, command: PI_INSTALL_COMMAND };
  const upgrade = { kind: "upgrade" as const, command: PI_UPGRADE_COMMAND };
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const lookup = await lookupForDetect("pi", { ...opts, timeoutMs });
  const broken = lookup.broken.length > 0 ? { broken: lookup.broken } : {};
  const exe = lookup.command;
  if (!exe) {
    // Found on disk but its check timed out: present, with the real failure (#123).
    if (lookup.unverified?.length) {
      issues.push({ code: "detect_failed", message: unverifiedMessage("Pi", lookup.unverified) });
      return {
        ...status,
        ...broken,
        installed: true,
        incomplete: true,
        executablePath: lookup.unverified[0]?.path ?? null,
        issues,
      };
    }
    issues.push(
      lookup.broken.length > 0
        ? {
            code: "broken_install",
            message: brokenInstallMessage("Pi", lookup.broken),
            fix: install,
          }
        : {
            code: "not_installed",
            message: "Pi is not installed (no `pi` on PATH or in its install folder).",
            fix: install,
          },
    );
    return { ...status, ...broken, issues };
  }
  const found = {
    ...status,
    ...broken,
    installed: true,
    version: lookup.version,
    executablePath: exe.kind === "node-script" ? exe.script : exe.path,
  };
  const help = await runCommand(exe, ["--help"], { timeoutMs });
  const helpText = `${help.stdout}\n${help.stderr}`;
  // On an overloaded computer it can be cut off before it prints anything.
  const silent = help.code !== 0 && helpText.trim() === "";
  const advertised = /--mode\b/.test(helpText) && /--extension\b/.test(helpText);
  // A failed run whose output lacks the flags was cut off, not an old Pi.
  if (help.timedOut || help.error || silent || (help.code !== 0 && !advertised)) {
    const why =
      silent || help.code !== 0
        ? "it ended without an answer"
        : (help.error?.message ??
          `did not answer \`--help\` within ${Math.round(timeoutMs / 1000)}s`);
    issues.push({
      code: "detect_failed",
      message: `Pi could not be checked (${why}). It may be busy; CodeDen checks again.`,
    });
    return { ...found, incomplete: true, issues };
  }
  if (help.code !== 0 || !advertised) {
    issues.push({
      code: "version_unsupported",
      message: PI_RPC_MISSING_MESSAGE,
      fix: upgrade,
    });
    return { ...found, issues };
  }
  const auth = opts.auth
    ? await opts.auth(exe)
    : await readPiAuth(exe, { timeoutMs: Math.min(timeoutMs, 10_000) });
  // `pi auth login` needs the provider to sign in to, which is the startup model's provider.
  const login = auth.authMethod
    ? { kind: "login" as const, command: `pi auth login ${auth.authMethod}` }
    : undefined;
  if (auth.loggedIn === false) {
    issues.push({
      code: "not_logged_in",
      message: "Pi is not signed in to its startup model.",
      ...(login ? { fix: login } : {}),
    });
  } else if (auth.loggedIn === null) {
    issues.push({
      code: "detect_failed",
      message: `Could not confirm Pi's login${auth.note ? `: ${auth.note}` : ""}.`,
      ...(login ? { fix: login } : {}),
    });
  }
  return {
    ...found,
    supported: true,
    loggedIn: auth.loggedIn,
    authMethod: auth.authMethod,
    issues,
  };
}
