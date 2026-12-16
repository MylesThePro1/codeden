import type { ProviderIssue, ProviderStatus } from "@codeden/contracts";
import {
  brokenInstallMessage,
  type DetectExeOptions,
  lookupForDetect,
  unverifiedMessage,
} from "../util/detect-exe";
import type { ResolvedCommand } from "../util/exec";
import { compareVersions } from "../util/version";
import { nativeBehindShim } from "./locate";
import { usableSubProviders } from "./models";
import type { OpenCodeProbe } from "./probe";

/**
 * Oldest OpenCode the adapter is tested against: the v2 HTTP API (`/api/...`), `serve --stdio`
 * and the `{ action, resource, effect }` permission rules. OpenCode 1.x is a different API.
 */
export const OPENCODE_MIN_VERSION = "2.2.0";

/** How to install OpenCode 2 (its npm package ships a native binary on every OS). */
export const OPENCODE_INSTALL_COMMAND = "npm install -g @opencode/cli";
export const OPENCODE_UPGRADE_COMMAND = "opencode upgrade";
export const OPENCODE_LOGIN_COMMAND = "opencode auth login";

/** OpenCode's own free models need no credentials; this provider id serves them. */
const FREE_TIER_PROVIDER = "opencode";

export interface OpenCodeDetectOptions extends DetectExeOptions {
  /** Reads providers and credentials from a short-lived server (`probeOpenCode`). */
  probe?: (exe: ResolvedCommand) => Promise<OpenCodeProbe>;
}

/**
 * Find a working `opencode` (PATH, then its installers' folders; each copy must answer
 * `--version`), then probe a private server for the providers it can use (§14). Never throws. "Signed in" means at least one provider has a saved credential, an API
 * key in the environment or a config entry; OpenCode's free models alone count as signed in
 * too (they work without an account), reported as `authMethod: "free"`.
 */
export async function detectOpenCode(opts: OpenCodeDetectOptions = {}): Promise<ProviderStatus> {
  const status: ProviderStatus = {
    providerId: "opencode",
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
  const install = { kind: "install", command: OPENCODE_INSTALL_COMMAND } as const;
  const lookup = await lookupForDetect("opencode", {
    ...opts,
    timeoutMs: opts.timeoutMs ?? 15_000,
    minVersion: OPENCODE_MIN_VERSION,
  });
  const broken = lookup.broken.length > 0 ? { broken: lookup.broken } : {};
  if (!lookup.command) {
    // Found on disk but its check timed out: present, with the real failure (#123).
    if (lookup.unverified?.length) {
      issues.push({
        code: "detect_failed",
        message: unverifiedMessage("OpenCode", lookup.unverified),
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
            message: brokenInstallMessage("OpenCode", lookup.broken),
            fix: install,
          }
        : {
            code: "not_installed",
            message: "OpenCode is not installed (no `opencode` on PATH or in its install folder).",
            fix: install,
          },
    );
    return { ...status, ...broken, issues };
  }
  const exe = nativeBehindShim(lookup.command);
  const executablePath = exe.kind === "node-script" ? exe.script : exe.path;
  const version = lookup.version;
  if (!version) {
    issues.push({ code: "detect_failed", message: "`opencode --version` printed no version." });
    return { ...status, ...broken, installed: true, executablePath, issues };
  }
  const supported = compareVersions(version, OPENCODE_MIN_VERSION) >= 0;
  if (!supported) {
    const major = Number.parseInt(version, 10);
    issues.push({
      code: "version_unsupported",
      message:
        major < 2
          ? `OpenCode ${version} is OpenCode 1, which CodeDen does not support. Install OpenCode 2.`
          : `OpenCode ${version} is older than the tested minimum ${OPENCODE_MIN_VERSION}.`,
      fix:
        major < 2
          ? { kind: "install", command: OPENCODE_INSTALL_COMMAND }
          : { kind: "upgrade", command: OPENCODE_UPGRADE_COMMAND },
    });
    return { ...status, ...broken, installed: true, version, executablePath, issues };
  }
  const auth = await readAuth(exe, opts);
  if (auth.loggedIn === false) {
    issues.push({
      code: "not_logged_in",
      message: "OpenCode has no model provider. Connect one with `opencode auth login`.",
      fix: { kind: "login", command: OPENCODE_LOGIN_COMMAND },
    });
  } else if (auth.loggedIn === null) {
    issues.push({
      code: "detect_failed",
      message: `Could not read OpenCode's providers: ${auth.error ?? "unknown error"}`,
    });
  }
  return {
    ...status,
    ...broken,
    installed: true,
    version,
    executablePath,
    supported,
    loggedIn: auth.loggedIn,
    authMethod: auth.authMethod,
    account: auth.account,
    connectedSubProviders: auth.connectedSubProviders,
    ...(auth.loginFingerprint ? { loginFingerprint: auth.loginFingerprint } : {}),
    issues,
  };
}

/**
 * Login state from a probe. `loggedIn` stays provider-level (any usable sub-provider
 * makes the provider signed in), while `connectedSubProviders` names the sub-providers
 * whose models can run (#61) so callers can tell anthropic-connected from
 * openai-connected instead of treating every listed model as ready.
 */
export function authFromProbe(
  probe: Pick<OpenCodeProbe, "providers" | "connected" | "loginFingerprint">,
): {
  loggedIn: boolean;
  authMethod: string | null;
  account: string | null;
  connectedSubProviders: string[];
  loginFingerprint?: string;
} {
  const connectedSubProviders = usableSubProviders(probe.providers, probe.connected);
  const fingerprint = probe.loginFingerprint ? { loginFingerprint: probe.loginFingerprint } : {};
  if (probe.connected.length) {
    return {
      loggedIn: true,
      authMethod: "credentials",
      account: probe.connected.join(", "),
      connectedSubProviders,
      ...fingerprint,
    };
  }
  const others = probe.providers.filter((p) => p.id !== FREE_TIER_PROVIDER);
  if (others.length) {
    return {
      loggedIn: true,
      authMethod: "environment",
      account: others.map((p) => p.id).join(", "),
      connectedSubProviders,
      ...fingerprint,
    };
  }
  if (probe.providers.length)
    return {
      loggedIn: true,
      authMethod: "free",
      account: null,
      connectedSubProviders,
      ...fingerprint,
    };
  return {
    loggedIn: false,
    authMethod: null,
    account: null,
    connectedSubProviders,
    ...fingerprint,
  };
}

async function readAuth(
  exe: ResolvedCommand,
  opts: OpenCodeDetectOptions,
): Promise<{
  loggedIn: boolean | null;
  authMethod: string | null;
  account: string | null;
  connectedSubProviders?: string[];
  loginFingerprint?: string;
  error?: string;
}> {
  if (!opts.probe) return { loggedIn: null, authMethod: null, account: null, error: "no probe" };
  try {
    return authFromProbe(await opts.probe(exe));
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    return { loggedIn: null, authMethod: null, account: null, error: reason };
  }
}
