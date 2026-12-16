import path from "node:path";
import type { BrokenExecutable } from "@codeden/contracts";
import type { ResolvedCommand } from "./exec";
import { type ExecutableLookup, findExecutable, type LocateOptions, runsVersion } from "./locate";

export interface DetectExeOptions {
  /** Use this copy instead of looking (tests, explicit configuration). */
  executable?: ResolvedCommand;
  /** An already finished look-up (the adapter keeps its result for spawning). */
  lookup?: ExecutableLookup;
  /** Options for `findExecutable` (tests). */
  locate?: LocateOptions;
  timeoutMs?: number;
  /** The provider's oldest supported version: an older copy is used only as a last resort. */
  minVersion?: string;
}

/** Find `name` for detection: a given copy is checked like any other. Never throws. */
export async function lookupForDetect(
  name: string,
  opts: DetectExeOptions,
): Promise<ExecutableLookup> {
  if (opts.lookup) return opts.lookup;
  if (opts.executable) {
    const result = await runsVersion(opts.executable, opts.timeoutMs);
    if (result.ok) return { command: opts.executable, version: result.version, broken: [] };
    const entry = { path: opts.executable.path, reason: result.reason };
    // A check that timed out leaves the given copy present but unverified (#123).
    return result.retry
      ? { version: null, broken: [], unverified: [entry] }
      : { version: null, broken: [entry] };
  }
  return findExecutable(name, {
    timeoutMs: opts.timeoutMs,
    ...(opts.minVersion ? { minVersion: opts.minVersion } : {}),
    ...opts.locate,
  });
}

/**
 * "Claude Code 2.0.8 (`/usr/local/bin/claude`) is older than the tested minimum 2.1.250."
 * Names the file, so a leftover old copy is easy to find and remove.
 */
export function outdatedVersionMessage(
  label: string,
  version: string | null,
  file: string,
  minVersion: string,
): string {
  return `${label} ${version ?? "(unknown version)"} (\`${file}\`) is older than the tested minimum ${minVersion}.`;
}

const SHIM = /\.(cmd|bat|ps1)$/i;

/**
 * "OpenCode was found at `C:\...\opencode.exe` but could not be verified (did not answer
 * `--version` within 15s). It may be busy; check again." The copy is on disk, so detection
 * reports its real failure instead of an absence (#123): no install fix is offered, and the
 * provider stays runnable so a person's Retry surfaces the underlying error itself.
 */
export function unverifiedMessage(label: string, unverified: readonly BrokenExecutable[]): string {
  const [first, ...rest] = unverified;
  if (!first) return `${label} could not be verified.`;
  const more = rest.length > 0 ? ` (and ${rest.length} more)` : "";
  return `${label} was found at \`${first.path}\` but could not be verified (${first.reason})${more}. It may be busy or wedged; check again.`;
}

/**
 * "Claude Code is installed but broken: `C:\...\npm\claude.cmd` points at a missing package.
 * Reinstall it, or remove the leftover shim." Names the first broken copy; the rest are in
 * the status's `broken` list.
 */
export function brokenInstallMessage(label: string, broken: readonly BrokenExecutable[]): string {
  const [first, ...rest] = broken;
  if (!first) return `${label} is installed but broken.`;
  const more = rest.length > 0 ? ` (and ${rest.length} more)` : "";
  const leftover =
    SHIM.test(path.win32.basename(first.path)) || first.reason === "points at a missing file";
  return `${label} is installed but broken: \`${first.path}\` ${first.reason}${more}. ${
    leftover ? "Reinstall it, or remove the leftover shim." : "Reinstall it."
  }`;
}
