import { z } from "zod";

/**
 * The combined verdict of an iOS/macOS toolchain probe:
 * - `xcode`: xcodebuild works (a Mac with a full Xcode): build, test, Simulator, archive.
 * - `xtool`: xtool is installed (Linux, WSL or macOS): SwiftPM builds and signing,
 *   without Xcode's Simulator or archive path.
 * - `swift-only`: only the Swift toolchain is present: it compiles for the host, not iOS.
 * - `unavailable`: none of them was found.
 */
export const IosToolchainState = z.enum(["xcode", "xtool", "swift-only", "unavailable"]);
export type IosToolchainState = z.infer<typeof IosToolchainState>;

/** One stage of the iOS/macOS development loop, as the coverage matrix names them. */
export const IosStageId = z.enum([
  "toolchain",
  "project",
  "diagnostics",
  "build",
  "test",
  "simulator",
  "device",
  "signing",
  "debugging",
  "resources",
  "archive",
  "distribute",
  "ci",
  "profiling",
]);
export type IosStageId = z.infer<typeof IosStageId>;

/**
 * How one stage stands on this host:
 * - `ready`: every prerequisite this slice can check is present;
 * - `partial`: some are present, the rest is missing or unverified;
 * - `missing`: no prerequisite was found;
 * - `external`: the tool or service does the work; CodeDen only documents it;
 * - `planned`: CodeDen has no surface for it yet (the prerequisite state is in reasons);
 * - `unavailable`: blocked on this host; the reason names the exact blocker.
 */
export const IosStageState = z.enum([
  "ready",
  "partial",
  "missing",
  "external",
  "planned",
  "unavailable",
]);
export type IosStageState = z.infer<typeof IosStageState>;

/**
 * What `xcodebuild -version` said:
 * - `xcode`: a full Xcode is the active developer directory;
 * - `command-line-tools`: only the Command Line Tools are selected (no iOS SDK, no
 *   Simulator);
 * - `broken`: xcodebuild exists but fails for another reason (license, damaged install);
 * - `not-found`: no xcodebuild, which is every non-macOS host.
 */
export const IosXcodeState = z.enum(["xcode", "command-line-tools", "broken", "not-found"]);
export type IosXcodeState = z.infer<typeof IosXcodeState>;

/**
 * A named finding behind a stage or the verdict, with a human detail. Codes are stable so
 * the UI and tests can switch on them; details carry versions and paths.
 */
export const IosReasonCode = z.enum([
  "not-macos",
  "xcode-missing",
  "xcode-command-line-tools",
  "xcode-broken",
  "swift-missing",
  "xtool-missing",
  "sdk-missing",
  "sourcekit-lsp-missing",
  "lldb-missing",
  "simulator-missing",
  "usbmuxd-missing",
  "usbipd-missing",
  "signing-identity-missing",
  "xcode-resource-tools-missing",
  "instruments-missing",
  "wsl-missing",
  "wsl-no-distro",
  "tools-only-in-wsl",
  "project-markers-missing",
  "external-tool",
  "planned-surface",
  "unverified",
]);
export type IosReasonCode = z.infer<typeof IosReasonCode>;

export const IosReason = z.object({
  code: IosReasonCode,
  /** One line, e.g. `no xtool on PATH or in WSL; install it or use a Mac with Xcode`. */
  detail: z.string().min(1).max(500),
});
export type IosReason = z.infer<typeof IosReason>;

/** The `xcodebuild -version` probe: the state, the Xcode version, and why it failed. */
export const IosXcodeProbe = z.object({
  state: IosXcodeState,
  /** `27.1` as `Xcode 27.1` printed it, or null. */
  version: z.string().nullable(),
  /** The first line of the failure's output when the state is not `xcode`, or null. */
  detail: z.string().nullable(),
});
export type IosXcodeProbe = z.infer<typeof IosXcodeProbe>;

/** One CLI probe: found, its version line, and where (`native` PATH or inside WSL). */
export const IosToolProbe = z.object({
  found: z.boolean(),
  /** The parsed version, or null when the output had no version or the tool printed none. */
  version: z.string().nullable(),
  source: z.enum(["native", "wsl"]).nullable(),
});
export type IosToolProbe = z.infer<typeof IosToolProbe>;

/** WSL presence on Windows: the installed distributions and why listing them failed. */
export const IosWslProbe = z.object({
  found: z.boolean(),
  /** Installed distribution names (`wsl -l -q`), in its order. */
  distros: z.array(z.string()),
  /** The first line of wsl.exe's error when the listing failed (no distro, WSL not enabled). */
  detail: z.string().nullable(),
});
export type IosWslProbe = z.infer<typeof IosWslProbe>;

/**
 * Signing identities: the keychain's codesigning identities on macOS; elsewhere the
 * source is xtool's own identity store, which CodeDen never reads.
 */
export const IosSigningProbe = z.object({
  /** Identity names ("Apple Development: ..."), keychain only. */
  identities: z.array(z.string()),
  source: z.enum(["keychain", "xtool", "none"]),
});
export type IosSigningProbe = z.infer<typeof IosSigningProbe>;

/** Interface Builder tools from Xcode (`xcrun -f`), the Mac's external resource compilers. */
export const IosResourceProbe = z.object({
  ibtool: z.boolean(),
  actool: z.boolean(),
});
export type IosResourceProbe = z.infer<typeof IosResourceProbe>;

/** Every bounded probe in one object, so a stage can read what it needs. */
export const IosToolsProbe = z.object({
  xcode: IosXcodeProbe,
  swift: IosToolProbe,
  xtool: IosToolProbe,
  /** The darwin Swift SDK listed by `swift sdk list` (the Xcode SDK xtool extracted). */
  sdk: IosToolProbe,
  sourcekitLsp: IosToolProbe,
  lldb: IosToolProbe,
  /** A user-installed Simulator orchestrator: x86Sim or Simbox (external, never bundled). */
  simulator: IosToolProbe,
  usbmuxd: IosToolProbe,
  usbipd: IosToolProbe,
  /** Instruments' CLI (`xcrun -f xctrace`), macOS only. */
  instruments: IosToolProbe,
  signing: IosSigningProbe,
  resources: IosResourceProbe,
  wsl: IosWslProbe,
});
export type IosToolsProbe = z.infer<typeof IosToolsProbe>;

/** Marker files in one project folder: what kind of Apple project it looks like. */
export const IosProjectProbe = z.object({
  projectId: z.string(),
  projectName: z.string(),
  dir: z.string(),
  packageSwift: z.boolean(),
  /** `.xcodeproj` entries, relative to the project folder. */
  xcodeproj: z.array(z.string()),
  /** `.xcworkspace` entries, relative to the project folder. */
  xcworkspace: z.array(z.string()),
  infoPlist: z.array(z.string()),
  entitlements: z.array(z.string()),
});
export type IosProjectProbe = z.infer<typeof IosProjectProbe>;

/** One stage's state on this host, with every named reason behind it. */
export const IosStageReport = z.object({
  id: IosStageId,
  state: IosStageState,
  reasons: z.array(IosReason),
});
export type IosStageReport = z.infer<typeof IosStageReport>;

/**
 * This host's iOS/macOS toolchain report: the verdict (`iosBuild` + summary `reasons`),
 * every stage's state, what each bounded probe saw, and the project markers found.
 * Probes never download, install, sign in or launch anything; the host answer is cached
 * until refreshed, while project markers are cheap file reads done every time.
 */
export const IosToolchainReport = z.object({
  /** `process.platform` of the host that was probed. */
  platform: z.string(),
  iosBuild: IosToolchainState,
  /** The verdict's blocking gaps (stage reasons carry the rest). */
  reasons: z.array(IosReason),
  stages: z.array(IosStageReport),
  tools: IosToolsProbe,
  projects: z.array(IosProjectProbe),
  /** When the probes last ran (epoch ms). */
  checkedAt: z.int(),
  /** Whether the host probes came from the cache rather than fresh commands. */
  cached: z.boolean(),
});
export type IosToolchainReport = z.infer<typeof IosToolchainReport>;

/** `GET /api/toolchain/ios`: the host's one report. */
export const IosToolchainResponse = z.object({
  report: IosToolchainReport,
});
export type IosToolchainResponse = z.infer<typeof IosToolchainResponse>;

/** Xcode's version from `xcodebuild -version` (`Xcode 27.1\nBuild version ...`), or null. */
export function parseXcodeVersion(output: string): string | null {
  return /^\s*Xcode\s+(\S[^\r\n]*?)\s*$/m.exec(output)?.[1] ?? null;
}

/**
 * Swift's version from `swift --version`: swift.org's `Swift version 6.4.4 (...)` and
 * Apple's `Apple Swift version 6.4.4 (...)` both match. Null when no version is printed.
 */
export function parseSwiftVersion(output: string): string | null {
  return /Swift version\s+([\w.+-]+)/i.exec(output)?.[1] ?? null;
}

/**
 * Installed WSL distribution names from `wsl -l -q`. Windows prints UTF-16LE; decoded as
 * UTF-8 that is each character followed by a NUL, so the NULs are dropped. Plain UTF-8
 * output (tests, other builds) parses the same way. Blank lines are skipped.
 */
export function parseWslDistros(output: string): string[] {
  return output
    .replace(/^\uFEFF/, "")
    .replaceAll("\u0000", "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** The Swift SDK ids from `swift sdk list` (`darwin` after xtool's setup), in order. */
export function parseSwiftSdks(output: string): string[] {
  return parseWslDistros(output).filter((line) => !line.startsWith("#"));
}

/** Codesigning identity names from `security find-identity -v -p codesigning` output. */
export function parseSigningIdentities(output: string): string[] {
  const names: string[] = [];
  for (const match of output.matchAll(/"([^"]+)"/g)) {
    if (match[1]) names.push(match[1]);
  }
  return names;
}

/**
 * The first non-empty line of a tool's output, trimmed, for tools with no stable version
 * format (the line is kept as printed, never presented as a parsed number).
 */
export function firstOutputLine(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.replaceAll("\u0000", "").trim();
    if (trimmed) return trimmed;
  }
  return null;
}
