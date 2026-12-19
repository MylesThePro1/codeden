import type { ProviderIssue, ProviderStatus } from "@codeden/contracts";
import {
  brokenInstallMessage,
  type DetectExeOptions,
  lookupForDetect,
  unverifiedMessage,
} from "../util/detect-exe";
import type { ResolvedCommand } from "../util/exec";
import type { FxProbe } from "./probe";

export const FX_LOGIN_COMMAND = "fx login";
export const FX_UPGRADE_COMMAND = "fx upgrade";

/** fx's installer puts the binary in `~/.local/bin`; it ships for macOS and Linux. */
export function fxInstallCommand(platform: NodeJS.Platform): string {
  return platform === "win32"
    ? "In WSL: curl -fsSL https://fx.sh/setup.sh | bash"
    : "curl -fsSL https://fx.sh/setup.sh | bash";
}

export interface FxDetectOptions extends DetectExeOptions {
  /** Probe ACP without opening an account session. */
  probe?: (exe: ResolvedCommand) => Promise<FxProbe>;
}

/**
 * Find fx and verify it speaks ACP. fx's login state has no documented, machine-readable
 * check, so it stays unknown here (a session that needs a login says so instead).
 */
export async function detectFx(opts: FxDetectOptions = {}): Promise<ProviderStatus> {
  const status: ProviderStatus = {
    providerId: "fx",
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
    command: fxInstallCommand(opts.locate?.platform ?? process.platform),
  };
  const upgrade = { kind: "upgrade" as const, command: FX_UPGRADE_COMMAND };
  const lookup = await lookupForDetect("fx", { ...opts, timeoutMs: opts.timeoutMs ?? 15_000 });
  const broken = lookup.broken.length > 0 ? { broken: lookup.broken } : {};
  const exe = lookup.command;
  if (!exe) {
    // Found on disk but its check timed out: present, with the real failure (#123).
    if (lookup.unverified?.length) {
      issues.push({
        code: "detect_failed",
        message: unverifiedMessage("fx", lookup.unverified),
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
            message: brokenInstallMessage("fx", lookup.broken),
            fix: install,
          }
        : {
            code: "not_installed",
            message: "fx is not installed (no `fx` on PATH).",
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
  let supported = true;
  const probe = await opts.probe?.(exe);
  if (probe && !probe.acp) {
    supported = false;
    issues.push({
      code: "version_unsupported",
      message: `fx ${lookup.version ?? "(unknown version)"} did not start its ACP server (\`fx acp\`). Update it.`,
      fix: upgrade,
    });
  }
  return { ...found, supported, issues };
}
