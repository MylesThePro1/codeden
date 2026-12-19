import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ProviderIssue, ProviderStatus } from "@codeden/contracts";
import {
  brokenInstallMessage,
  type DetectExeOptions,
  lookupForDetect,
  unverifiedMessage,
} from "../util/detect-exe";
import type { ResolvedCommand } from "../util/exec";
import { runCommand } from "../util/exec";
import type { Validation } from "../util/locate";
import { parseVersion } from "../util/version";
import type { GrokProbe } from "./probe";

export const GROK_LOGIN_COMMAND = "grok login";
export const GROK_UPDATE_COMMAND = "grok update";

/** Grok Build's installer, per platform (docs.x.ai/build/overview). */
export function grokInstallCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32"
    ? "irm https://x.ai/cli/unified/install.ps1 | iex"
    : "curl -fsSL https://x.ai/cli/unified/install.sh | bash";
}

/**
 * `<grok> version` (the subcommand the CLI reference documents) must exit 0 and print a
 * version. Used instead of the default `--version` check.
 */
export async function grokVersion(
  command: ResolvedCommand,
  timeoutMs = 8_000,
): Promise<Validation> {
  const run = await runCommand(command, ["version"], { timeoutMs });
  if (run.error) return { ok: false, reason: `could not be started (${run.error.message})` };
  if (run.timedOut) {
    return {
      ok: false,
      reason: `did not answer \`version\` within ${Math.round(timeoutMs / 1000)}s`,
      retry: true,
    };
  }
  if (run.code !== 0) return { ok: false, reason: `exited with code ${run.code} on \`version\`` };
  const version = parseVersion(run.stdout) ?? parseVersion(run.stderr);
  return version
    ? { ok: true, version }
    : { ok: false, reason: "printed no version for `version`" };
}

/**
 * What the environment and Grok's own folder say about the login. `XAI_API_KEY` is a
 * documented sign-in; otherwise a cached sign-in is only inferred from the `auth.json` the
 * authentication docs say a sign-in writes under `~/.grok` (it is never read). Without
 * either, the state is unknown (`null`), not signed out: `grok login` may still hold a login
 * elsewhere.
 */
export function grokLogin(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): { loggedIn: boolean | null; authMethod: string | null } {
  if (env.XAI_API_KEY) return { loggedIn: true, authMethod: "xai_api_key" };
  if (existsSync(join(home, ".grok", "auth.json"))) {
    return { loggedIn: true, authMethod: "cached_token" };
  }
  return { loggedIn: null, authMethod: null };
}

export interface GrokDetectOptions extends DetectExeOptions {
  /** Probe ACP without opening an account session. */
  probe?: (exe: ResolvedCommand) => Promise<GrokProbe>;
  /** Read for `XAI_API_KEY` only (default `process.env`); its value is never kept. */
  env?: NodeJS.ProcessEnv;
  /** Where `~/.grok` is expected (tests). */
  home?: string;
}

/**
 * Find `grok`, verify it starts its ACP server, and see what is known about its login. No
 * version gate: the ACP docs pin no minimum. Never throws.
 */
export async function detectGrok(opts: GrokDetectOptions = {}): Promise<ProviderStatus> {
  const status: ProviderStatus = {
    providerId: "grok",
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
  const install = { kind: "install" as const, command: grokInstallCommand() };
  const upgrade = { kind: "upgrade" as const, command: GROK_UPDATE_COMMAND };
  const login = { kind: "login" as const, command: GROK_LOGIN_COMMAND };
  const lookup = await lookupForDetect("grok", {
    ...opts,
    timeoutMs: opts.timeoutMs ?? 15_000,
    locate: { validate: (command) => grokVersion(command), ...opts.locate },
  });
  const broken = lookup.broken.length > 0 ? { broken: lookup.broken } : {};
  const exe = lookup.command;
  if (!exe) {
    // Found on disk but its check timed out: present, with the real failure (#123).
    if (lookup.unverified?.length) {
      issues.push({
        code: "detect_failed",
        message: unverifiedMessage("Grok Build", lookup.unverified),
      });
      return {
        ...status,
        ...broken,
        installed: true,
        executablePath: lookup.unverified[0]?.path ?? null,
        issues,
      };
    }
    issues.push(
      lookup.broken.length > 0
        ? {
            code: "broken_install",
            message: brokenInstallMessage("Grok Build", lookup.broken),
            fix: install,
          }
        : {
            code: "not_installed",
            message: "Grok Build is not installed (no `grok` on PATH).",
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
  const auth = grokLogin(opts.env ?? process.env, opts.home);
  let supported = true;
  const probe = await opts.probe?.(exe);
  if (probe && !probe.acp) {
    supported = false;
    issues.push({
      code: "version_unsupported",
      message: "This Grok Build did not start its ACP server (`grok agent stdio`). Update it.",
      fix: upgrade,
    });
  }
  if (auth.loggedIn === null) {
    issues.push({
      code: "detect_failed",
      message: "Could not confirm the Grok Build login; run `grok login` if a session asks.",
      fix: login,
    });
  }
  return {
    ...found,
    supported,
    loggedIn: auth.loggedIn,
    authMethod: auth.authMethod,
    issues,
  };
}
