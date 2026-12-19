import type { ProviderIssue, ProviderStatus } from "@codeden/contracts";
import { agentEnv } from "../util/agent-env";
import {
  brokenInstallMessage,
  type DetectExeOptions,
  lookupForDetect,
  unverifiedMessage,
} from "../util/detect-exe";
import { type ResolvedCommand, type RunResult, runCommand } from "../util/exec";
import { compareVersions } from "../util/version";
import type { KiroProbe } from "./probe";

/**
 * Kiro CLI 3.0.0 is the V3 harness: standard ACP permission options and `model`/`effortLevel`
 * config options, which CodeDen's ACP client speaks. Older CLIs use the V2 ACP server with its
 * own trust metadata, which CodeDen does not drive.
 */
export const KIRO_MIN_VERSION = "3.0.0";
export const KIRO_UPGRADE_COMMAND = "kiro-cli update";
export const KIRO_LOGIN_COMMAND = "kiro-cli login";

/** Kiro CLI's installer, per platform (kiro.dev/docs/getting-started/installation). */
export function kiroInstallCommand(platform: NodeJS.Platform): string {
  return platform === "win32"
    ? "irm 'https://cli.kiro.dev/install.ps1' | iex"
    : "curl -fsSL https://cli.kiro.dev/install | bash";
}

/**
 * Read `kiro-cli whoami`: signed in (with the method and account it names), signed out, or
 * unknown. Only the status result and known words are used; never forward the output itself.
 */
export function kiroLogin(run: Pick<RunResult, "code" | "stdout" | "stderr" | "timedOut">): {
  loggedIn: boolean | null;
  authMethod: string | null;
  account: string | null;
} {
  const text = `${run.stdout}\n${run.stderr}`;
  const signedOut = /not (logged|signed) in|please (log|sign) ?in|kiro-cli login/i.test(text);
  const loggedIn = run.timedOut
    ? null
    : signedOut
      ? false
      : run.code === 0
        ? true
        : run.code === 1
          ? false
          : null;
  if (loggedIn !== true) return { loggedIn, authMethod: null, account: null };
  const authMethod = /builder id/i.test(text)
    ? "builder_id"
    : /identity center/i.test(text)
      ? "identity_center"
      : /google|github|social/i.test(text)
        ? "social"
        : /api key/i.test(text)
          ? "api_key"
          : "kiro";
  const account = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0] ?? null;
  return { loggedIn, authMethod, account };
}

/** Whether a Kiro CLI version is one CodeDen supports. */
export function isSupportedKiroVersion(version: string | null | undefined): boolean {
  return !!version && compareVersions(version, KIRO_MIN_VERSION) >= 0;
}

export function kiroTooOldMessage(version: string | null | undefined): string {
  return `Kiro CLI ${version || "(unknown version)"} is too old (needs ${KIRO_MIN_VERSION}+)`;
}

export interface KiroDetectOptions extends DetectExeOptions {
  /** Start `kiro-cli acp` once to check it answers ACP. */
  probe?: (exe: ResolvedCommand, version: string | null) => Promise<KiroProbe>;
}

/** Find kiro-cli, check its version, read its login with `whoami`, then verify ACP. */
export async function detectKiro(opts: KiroDetectOptions = {}): Promise<ProviderStatus> {
  const status: ProviderStatus = {
    providerId: "kiro",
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
  const install = {
    kind: "install" as const,
    command: kiroInstallCommand(opts.locate?.platform ?? process.platform),
  };
  const upgrade = { kind: "upgrade" as const, command: KIRO_UPGRADE_COMMAND };
  const lookup = await lookupForDetect("kiro-cli", {
    ...opts,
    timeoutMs: opts.timeoutMs ?? 15_000,
    minVersion: KIRO_MIN_VERSION,
  });
  const broken = lookup.broken.length > 0 ? { broken: lookup.broken } : {};
  const exe = lookup.command;
  if (!exe) {
    // Found on disk but its check timed out: present, with the real failure (#123).
    if (lookup.unverified?.length) {
      issues.push({
        code: "detect_failed",
        message: unverifiedMessage("Kiro CLI", lookup.unverified),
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
            message: brokenInstallMessage("Kiro CLI", lookup.broken),
            fix: install,
          }
        : {
            code: "not_installed",
            message: "Kiro CLI is not installed (no `kiro-cli` on PATH).",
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
  if (!isSupportedKiroVersion(lookup.version)) {
    // Sessions refuse to open on it (`KiroAdapter.openSession`): `minVersion` makes it unavailable.
    issues.push({
      code: "version_unsupported",
      message: `${kiroTooOldMessage(lookup.version)}. Update it.`,
      fix: upgrade,
      minVersion: KIRO_MIN_VERSION,
    });
    return { ...found, issues };
  }
  const auth = kiroLogin(
    await runCommand(exe, ["whoami"], {
      env: agentEnv(),
      timeoutMs: opts.timeoutMs ?? 10_000,
    }),
  );
  let supported = true;
  const probe = await opts.probe?.(exe, lookup.version);
  if (probe && !probe.acp) {
    supported = false;
    issues.push({
      code: "version_unsupported",
      message: `Kiro CLI ${lookup.version} did not start its ACP server (\`kiro-cli acp\`). Update it.`,
      fix: upgrade,
    });
  }
  if (auth.loggedIn === false) {
    issues.push({
      code: "not_logged_in",
      message: "Kiro CLI is not signed in.",
      fix: { kind: "login", command: KIRO_LOGIN_COMMAND },
    });
  } else if (auth.loggedIn === null) {
    issues.push({
      code: "detect_failed",
      message: "Could not read `kiro-cli whoami`.",
      fix: { kind: "login", command: KIRO_LOGIN_COMMAND },
    });
  }
  return {
    ...found,
    supported,
    loggedIn: auth.loggedIn,
    authMethod: auth.authMethod,
    account: auth.account,
    issues,
  };
}
