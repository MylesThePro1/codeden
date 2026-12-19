import { z } from "zod";
import { parseJavaVersion } from "./toolchain";

/**
 * The oldest JDK Android Gradle Plugin 9.x supports (JDK 17). A project on an older JDK
 * cannot build, so detection names it instead of pretending the wrapper is enough.
 */
export const ANDROID_MIN_JDK = 17;

/**
 * The combined verdict of an Android toolchain probe:
 * - `gradle-wrapper`: the project commits a Gradle wrapper (or Gradle build files); the
 *   wrapper pins the build, so it wins whenever it exists;
 * - `android-cli`: no project Gradle wrapper, but the Android CLI (`android`) is installed;
 * - `unavailable`: no Android project marker, no JDK, or neither build path.
 */
export const AndroidBuildState = z.enum(["android-cli", "gradle-wrapper", "unavailable"]);
export type AndroidBuildState = z.infer<typeof AndroidBuildState>;

/**
 * A named finding behind a report's verdict, with a human detail. Codes are stable so the
 * UI and tests can switch on them; details carry versions and paths.
 */
export const AndroidToolchainReasonCode = z.enum([
  "project-dir-missing",
  "android-project-missing",
  "jdk-not-found",
  "jdk-unparseable",
  "jdk-unresponsive",
  "jdk-older-than-required",
  "android-cli-not-found",
  "sdk-root-missing",
  "sdk-platform-missing",
  "sdk-build-tools-missing",
  "adb-not-found",
  "adb-unresponsive",
  "device-none",
  "emulator-not-found",
  "emulator-accel-unavailable",
  "gradle-wrapper-missing",
]);
export type AndroidToolchainReasonCode = z.infer<typeof AndroidToolchainReasonCode>;

export const AndroidToolchainReason = z.object({
  code: AndroidToolchainReasonCode,
  /** One line, e.g. `java 11 is older than the JDK 17 AGP 9.x requires`. */
  detail: z.string().min(1).max(500),
});
export type AndroidToolchainReason = z.infer<typeof AndroidToolchainReason>;

/** The JVM found for a project: PATH's `java` (or `JAVA_HOME`'s), as `java -version` printed it. */
export const AndroidJavaProbe = z.object({
  /** Major version (`17`), or null when the output could not be parsed. */
  major: z.int().nullable(),
  /** Full version (`17.0.11`), or null. */
  version: z.string().nullable(),
  /** Runtime line as printed (`OpenJDK 64-Bit Server VM ...`), or null. */
  vendor: z.string().nullable(),
});
export type AndroidJavaProbe = z.infer<typeof AndroidJavaProbe>;

/** The Android CLI (`android`), Google's agent-first entry point. */
export const AndroidCliProbe = z.object({
  installed: z.boolean(),
  /** `-V` output, normalized to one line, when it printed one. */
  version: z.string().nullable(),
  path: z.string().nullable(),
});
export type AndroidCliProbe = z.infer<typeof AndroidCliProbe>;

/** The deprecated `sdkmanager`, kept as a fallback when the Android CLI is absent. */
export const AndroidSdkManagerProbe = z.object({
  installed: z.boolean(),
  version: z.string().nullable(),
});
export type AndroidSdkManagerProbe = z.infer<typeof AndroidSdkManagerProbe>;

/** The legacy `avdmanager` and the AVDs it lists (only probed when SDK tools exist). */
export const AndroidAvdManagerProbe = z.object({
  installed: z.boolean(),
  avds: z.array(z.string()),
});
export type AndroidAvdManagerProbe = z.infer<typeof AndroidAvdManagerProbe>;

/** Where an SDK root came from, most explicit first. */
export const AndroidSdkSource = z.enum([
  "ANDROID_HOME",
  "ANDROID_SDK_ROOT",
  "local.properties",
  "android-cli",
  "none",
]);
export type AndroidSdkSource = z.infer<typeof AndroidSdkSource>;

/** The SDK tree found for the project (read-only directory listing, never a download). */
export const AndroidSdkProbe = z.object({
  root: z.string().nullable(),
  source: AndroidSdkSource,
  /** `platforms/android-*` names, e.g. `android-36`. */
  platforms: z.array(z.string()),
  /** `build-tools/*` version folder names. */
  buildTools: z.array(z.string()),
  /** `platform-tools/adb(.exe)` exists. */
  platformTools: z.boolean(),
  /** `cmdline-tools` exists (sdkmanager/avdmanager live under it). */
  cmdlineTools: z.boolean(),
  /** `emulator/emulator(.exe)` exists. */
  emulator: z.boolean(),
});
export type AndroidSdkProbe = z.infer<typeof AndroidSdkProbe>;

/** `adb` and the devices it listed in one bounded probe. */
export const AndroidAdbProbe = z.object({
  installed: z.boolean(),
  version: z.string().nullable(),
  /** Serial numbers from `adb devices`, `device` state only (offline/unauthorized excluded). */
  devices: z.array(z.string()),
  /** False when `adb devices` timed out (a stuck adb server); nothing is retried in a loop. */
  responsive: z.boolean(),
});
export type AndroidAdbProbe = z.infer<typeof AndroidAdbProbe>;

/** The hypervisor the emulator reports, or `none`/`unknown`. */
export const AndroidEmulatorAccel = z.enum([
  "whpx",
  "kvm",
  "hypervisor.framework",
  "other",
  "none",
  "unknown",
]);
export type AndroidEmulatorAccel = z.infer<typeof AndroidEmulatorAccel>;

/** `emulator -accel-check`, only run when an emulator binary exists. */
export const AndroidEmulatorProbe = z.object({
  installed: z.boolean(),
  accel: AndroidEmulatorAccel,
  /** Whether the reported hypervisor is usable (the tool's own exit verdict). */
  usable: z.boolean(),
  /** The first informative line, e.g. `WHPX(10.0.22631) is installed and usable.` */
  detail: z.string().nullable(),
});
export type AndroidEmulatorProbe = z.infer<typeof AndroidEmulatorProbe>;

/** The Gradle side of a project, read from its files (never by running the wrapper). */
export const AndroidGradleProbe = z.object({
  /** `gradlew` or `gradlew.bat` exists. */
  wrapper: z.boolean(),
  /** Wrapper/build files found, relative to the project folder. */
  files: z.array(z.string()),
  /** Included Gradle modules from `settings.gradle(.kts)`, as folder paths (`app`, `wear`). */
  modules: z.array(z.string()),
  /** The distribution pinned in `gradle-wrapper.properties`, when readable. */
  version: z.string().nullable(),
  /** `productFlavors` names read from Gradle files. */
  flavors: z.array(z.string()),
  /** `buildTypes` names read from Gradle files. */
  buildTypes: z.array(z.string()),
  /** `com.android.application`/`library`/`tools.build:gradle` version, when declared. */
  agpVersion: z.string().nullable(),
  /** `compileSdk`/`compileSdkVersion`, when declared. */
  compileSdk: z.int().nullable(),
  /** `targetSdk`/`targetSdkVersion`, when declared. */
  targetSdk: z.int().nullable(),
});
export type AndroidGradleProbe = z.infer<typeof AndroidGradleProbe>;

/** Android project markers read from files (the app-dependency guidance is presence only). */
export const AndroidProjectProbe = z.object({
  /** Manifest path relative to the project folder, or null. */
  manifest: z.string().nullable(),
  /** Which Android plugin a build file applies. */
  androidPlugin: z.enum(["application", "library", "none"]),
  /** Compose is configured (`androidx.compose` or the Compose plugin). */
  compose: z.boolean(),
  /** `google-services.json` exists (FCM / Firebase wiring). */
  googleServices: z.boolean(),
  /** `res/xml/locales_config.xml` exists (per-app language). */
  localesConfig: z.boolean(),
  /** A Play Billing dependency is declared. */
  billing: z.boolean(),
  /** An app widget (`appwidget-provider` / `APPWIDGET_UPDATE`) is declared. */
  widget: z.boolean(),
  /** A Wear OS module/plugin marker exists. */
  wear: z.boolean(),
  /** An androidx.car.app dependency exists. */
  auto: z.boolean(),
  /** A TV launcher (`LEANBACK_LAUNCHER`) intent filter exists. */
  tv: z.boolean(),
});
export type AndroidProjectProbe = z.infer<typeof AndroidProjectProbe>;

/**
 * Presence of the Apache-2.0 reverse-engineering tools (never downloaded or bundled):
 * each version line, or null when the tool is not installed.
 */
export const AndroidSecurityProbe = z.object({
  jadx: z.string().nullable(),
  apktool: z.string().nullable(),
  androguard: z.string().nullable(),
});
export type AndroidSecurityProbe = z.infer<typeof AndroidSecurityProbe>;

/**
 * What release signing the project declares: the reference only. CodeDen never reads a
 * password, generates a keystore or stores one; `keystore` is a path or the name of the
 * environment variable / Gradle property the build reads.
 */
export const AndroidSigningProbe = z.object({
  configured: z.boolean(),
  /** Where the reference comes from: an env var / Gradle property, or a literal file. */
  via: z.enum(["env", "gradle", "none"]),
  keystore: z.string().nullable(),
  /** `apksigner` exists in a detected build-tools release (verification is possible). */
  apksigner: z.boolean(),
});
export type AndroidSigningProbe = z.infer<typeof AndroidSigningProbe>;

/**
 * One project's Android toolchain report: the brief's structured capability
 * (`androidBuild` + `reasons`) plus what each bounded probe saw. Probes never download,
 * poll or launch anything, and the report is cached per project folder until refreshed.
 */
export const AndroidToolchainReport = z.object({
  projectId: z.string(),
  projectName: z.string(),
  /** The project folder that was probed. */
  dir: z.string(),
  androidBuild: AndroidBuildState,
  reasons: z.array(AndroidToolchainReason),
  java: AndroidJavaProbe.nullable(),
  androidCli: AndroidCliProbe,
  sdkManager: AndroidSdkManagerProbe,
  avdManager: AndroidAvdManagerProbe,
  sdk: AndroidSdkProbe,
  adb: AndroidAdbProbe,
  emulator: AndroidEmulatorProbe,
  gradle: AndroidGradleProbe,
  project: AndroidProjectProbe,
  signing: AndroidSigningProbe,
  security: AndroidSecurityProbe,
  /** Commands this project can run through the check rails, host-correct wrapper first. */
  suggestedChecks: z.array(z.string()),
  /** When the probes last ran (epoch ms). */
  checkedAt: z.int(),
  /** Whether this answer came from the cache rather than fresh probes. */
  cached: z.boolean(),
});
export type AndroidToolchainReport = z.infer<typeof AndroidToolchainReport>;

/** `GET /api/toolchain/android`: one report per project (or the one asked for). */
export const AndroidToolchainResponse = z.object({
  reports: z.array(AndroidToolchainReport),
});
export type AndroidToolchainResponse = z.infer<typeof AndroidToolchainResponse>;

/** The Gradle wrapper command for a host: `gradlew.bat` on Windows, `./gradlew` elsewhere. */
export function androidGradleCommand(platform: NodeJS.Platform): string {
  return platform === "win32" ? "gradlew.bat" : "./gradlew";
}

/** Parse `java -version` output into the Android probe shape (shared parser). */
export function parseAndroidJavaVersion(output: string): AndroidJavaProbe | null {
  return parseJavaVersion(output);
}

/** The first version-looking token of `android -V`, normalized to one line. */
export function parseAndroidCliVersion(output: string): string | null {
  const line = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return line ?? null;
}

/** `adb version`'s first line (`Android Debug Bridge version 1.0.41`), reduced to the version. */
export function parseAdbVersion(output: string): string | null {
  const match = /Android Debug Bridge version\s+([\w.-]+)/i.exec(output);
  return match?.[1] ?? output.split(/\r?\n/)[0]?.trim() ?? null;
}

/**
 * `adb devices` output into serial numbers that are actually usable (`device` state).
 * `unauthorized`, `offline` and `no permissions` entries are excluded: deploying to them
 * fails, so they are not devices.
 */
export function parseAdbDevices(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("List of devices") && !line.startsWith("* "))
    .map((line) => line.split(/\s+/))
    .filter((parts) => parts[1] === "device" && parts[0])
    .map((parts) => parts[0] as string);
}

/**
 * `emulator -accel-check` output into the hypervisor and whether it is usable. The tool
 * prints a block like `accel:\n0\nWHPX(10.0.22631) is installed and usable.`.
 */
export function parseEmulatorAccel(output: string): {
  accel: AndroidEmulatorAccel;
  usable: boolean;
  detail: string | null;
} {
  const text = output.toLowerCase();
  const detail =
    output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => /whpx|kvm|hypervisor|haxm|aehd|gvm|accel/i.test(l) && !/^accel:?$/i.test(l)) ??
    null;
  // The emulator prints `accel:` then a status code: 0 means acceleration is usable.
  const status = /accel:\s*\r?\n\s*(\d+)/i.exec(output)?.[1];
  const usable =
    status !== undefined
      ? status === "0"
      : /is installed and usable|acceleration is possible|kvm.*usable/i.test(output);
  const accel: AndroidEmulatorAccel = text.includes("whpx")
    ? "whpx"
    : text.includes("kvm")
      ? "kvm"
      : text.includes("hypervisor.framework") || text.includes("hypervisor framework")
        ? "hypervisor.framework"
        : /haxm|aehd|gvm/.test(text)
          ? "other"
          : /not.*(installed|supported|usable)|cannot/.test(text)
            ? "none"
            : "unknown";
  return { accel, usable, detail };
}

/** The hypervisor this host is expected to offer, for the report's guidance. */
export function expectedEmulatorAccel(platform: NodeJS.Platform): AndroidEmulatorAccel {
  if (platform === "win32") return "whpx";
  if (platform === "linux") return "kvm";
  if (platform === "darwin") return "hypervisor.framework";
  return "unknown";
}
