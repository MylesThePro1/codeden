import { join } from "node:path";
import {
  ANDROID_MIN_JDK,
  type AndroidAdbProbe,
  type AndroidCliProbe,
  type AndroidEmulatorProbe,
  type AndroidGradleProbe,
  type AndroidJavaProbe,
  type AndroidSdkManagerProbe,
  type AndroidSdkProbe,
  type AndroidSdkSource,
  type AndroidSecurityProbe,
  type AndroidToolchainReason,
  type AndroidToolchainReport,
  androidGradleCommand,
  expectedEmulatorAccel,
  parseAdbDevices,
  parseAdbVersion,
  parseAndroidCliVersion,
  parseAndroidJavaVersion,
  parseEmulatorAccel,
} from "@codeden/contracts";
import type { Exec } from "../exec";
import {
  emptyAndroidGradle,
  emptyAndroidProject,
  emptyAndroidSigning,
  isDir,
  isFile,
  listDirs,
  probeAndroidGradle,
  probeAndroidProject,
  probeAndroidSigning,
  readText,
} from "./android-project";

/**
 * Bounded probe ceilings. These are fixed local values because the load-aware budget
 * contract of #175 has not landed in this tree; when it does, these become its inputs.
 * They are ceilings, not waits: every probe returns as soon as its command does.
 */
export const ANDROID_PROBE_TIMEOUTS = {
  /** A cold JVM prints its version slowly on a saturated machine. */
  java: 10_000,
  /** `android -V`, `sdkmanager --version`, `avdmanager list avd`. */
  sdk: 5_000,
  /** `adb version`. */
  adb: 5_000,
  /** `adb devices`: a stuck adb server is cut off, never retried in a loop. */
  adbDevices: 5_000,
  /** `emulator -accel-check` loads the emulator binary. */
  emulator: 10_000,
} as const;
export type AndroidProbeTimeouts = typeof ANDROID_PROBE_TIMEOUTS;

/** The project fields detection needs (a `Project` satisfies it). */
export interface AndroidProjectRef {
  id: string;
  name: string;
  path: string;
}

export interface AndroidToolchainDeps {
  exec: Exec;
  now?: () => number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Test-only override of the probe ceilings (bounded-probe tests). */
  timeouts?: Partial<AndroidProbeTimeouts>;
}

/**
 * Bounded probes for the Android toolchain: JDK, Android CLI (or deprecated sdkmanager
 * and avdmanager), SDK tree, adb + devices, emulator acceleration, Gradle wrapper and
 * Android project markers. Nothing here downloads, polls or launches anything; a missing
 * tool is a reason in the report, never an error. Reports are cached per project folder
 * until a refresh is asked for.
 */
export class AndroidToolchain {
  private readonly cache = new Map<string, AndroidToolchainReport>();
  private readonly now: () => number;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeouts: AndroidProbeTimeouts;
  private readonly isWindows: boolean;

  constructor(private readonly deps: AndroidToolchainDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.platform = deps.platform ?? process.platform;
    this.env = deps.env ?? process.env;
    this.timeouts = { ...ANDROID_PROBE_TIMEOUTS, ...deps.timeouts };
    this.isWindows = this.platform === "win32";
  }

  async detect(
    project: AndroidProjectRef,
    opts: { refresh?: boolean } = {},
  ): Promise<AndroidToolchainReport> {
    const cached = this.cache.get(project.path);
    if (cached && !opts.refresh) return { ...cached, cached: true };
    const report = await this.probe(project);
    this.cache.set(project.path, report);
    return report;
  }

  /** Drop every cached report (a project moved, or the user changed their toolchain). */
  clear(): void {
    this.cache.clear();
  }

  private async probe(project: AndroidProjectRef): Promise<AndroidToolchainReport> {
    const dir = project.path;
    const reasons: AndroidToolchainReason[] = [];
    const dirExists = isDir(dir);
    if (!dirExists) reasons.push({ code: "project-dir-missing", detail: `no folder at ${dir}` });

    const javaProbe = await this.probeJava();
    const java = javaProbe.java;
    const javaMajor = java?.major ?? null;
    if (javaProbe.timedOut) {
      reasons.push({
        code: "jdk-unresponsive",
        detail: `java -version did not answer within ${this.timeouts.java} ms`,
      });
    } else if (!java) {
      reasons.push({ code: "jdk-not-found", detail: "no java on PATH or in JAVA_HOME" });
    } else if (javaMajor === null) {
      reasons.push({ code: "jdk-unparseable", detail: "java -version printed no version" });
    } else if (javaMajor < ANDROID_MIN_JDK) {
      reasons.push({
        code: "jdk-older-than-required",
        detail: `java ${javaMajor} is older than the JDK ${ANDROID_MIN_JDK} AGP 9.x requires`,
      });
    }
    const jdkOk = javaMajor !== null && javaMajor >= ANDROID_MIN_JDK;

    const androidCli = await this.probeAndroidCli();
    const sdkManager = androidCli.installed
      ? { installed: false, version: null }
      : await this.probeSdkManager();
    if (!androidCli.installed && !sdkManager.installed) {
      reasons.push({
        code: "android-cli-not-found",
        detail: "no `android` CLI and no sdkmanager fallback on PATH",
      });
    }
    const avdManager = await this.probeAvdManager(androidCli.installed || sdkManager.installed);

    const sdkRoot = dirExists ? this.resolveSdkRoot(dir) : { root: null, source: "none" as const };
    const sdk = this.probeSdk(sdkRoot.root, sdkRoot.source);
    if (!sdk.root) {
      reasons.push({
        code: "sdk-root-missing",
        detail: "ANDROID_HOME, ANDROID_SDK_ROOT and local.properties sdk.dir are all unset",
      });
    } else {
      if (sdk.platforms.length === 0) {
        reasons.push({ code: "sdk-platform-missing", detail: `no platforms/ under ${sdk.root}` });
      }
      if (sdk.buildTools.length === 0) {
        reasons.push({
          code: "sdk-build-tools-missing",
          detail: `no build-tools/ under ${sdk.root}`,
        });
      }
    }

    const adb = await this.probeAdb(sdk);
    if (!adb.installed)
      reasons.push({ code: "adb-not-found", detail: "no adb on PATH or in the SDK" });
    else if (!adb.responsive) {
      reasons.push({
        code: "adb-unresponsive",
        detail: `adb devices did not answer within ${this.timeouts.adbDevices} ms`,
      });
    } else if (adb.devices.length === 0) {
      reasons.push({
        code: "device-none",
        detail: "adb is running but lists no device or emulator",
      });
    }

    const emulator = await this.probeEmulator(sdk);
    if (!emulator.installed) {
      reasons.push({ code: "emulator-not-found", detail: "no emulator on PATH or in the SDK" });
    } else if (!emulator.usable) {
      const expected = expectedEmulatorAccel(this.platform);
      reasons.push({
        code: "emulator-accel-unavailable",
        detail: `no usable ${expected} acceleration${emulator.detail ? ` (${emulator.detail})` : ""}`,
      });
    }

    const security = await this.probeSecurity();

    const gradle = dirExists ? probeAndroidGradle(dir) : emptyAndroidGradle();
    const androidProject = dirExists ? probeAndroidProject(dir, gradle) : emptyAndroidProject();
    const hasAndroidMarker =
      androidProject.manifest !== null ||
      androidProject.androidPlugin !== "none" ||
      gradle.agpVersion !== null ||
      gradle.compileSdk !== null;
    if (dirExists && !hasAndroidMarker) {
      reasons.push({
        code: "android-project-missing",
        detail: "no AndroidManifest.xml and no com.android plugin in the Gradle files",
      });
    }
    if (!gradle.wrapper && !androidCli.installed) {
      reasons.push({
        code: "gradle-wrapper-missing",
        detail: "no gradlew/gradlew.bat, and no Android CLI to drive the build",
      });
    }

    const androidBuild =
      !dirExists || !hasAndroidMarker || !jdkOk
        ? "unavailable"
        : gradle.wrapper || gradle.files.length > 0
          ? "gradle-wrapper"
          : androidCli.installed
            ? "android-cli"
            : "unavailable";

    return {
      projectId: project.id,
      projectName: project.name,
      dir,
      androidBuild,
      reasons,
      java,
      androidCli,
      sdkManager,
      avdManager,
      sdk,
      adb,
      emulator,
      gradle,
      project: androidProject,
      signing: dirExists
        ? probeAndroidSigning(dir, gradle, sdk, this.isWindows)
        : emptyAndroidSigning(),
      security,
      suggestedChecks: this.suggestedChecks({ androidBuild, gradle, adb, dir }),
      checkedAt: this.now(),
      cached: false,
    };
  }

  private async probeJava(): Promise<{ java: AndroidJavaProbe | null; timedOut: boolean }> {
    const result = await this.deps.exec("java", ["-version"], { timeoutMs: this.timeouts.java });
    if (result.notFound) return { java: null, timedOut: false };
    return {
      java: parseAndroidJavaVersion(`${result.stdout}\n${result.stderr}`),
      timedOut: result.timedOut,
    };
  }

  private async probeAndroidCli(): Promise<AndroidCliProbe> {
    const result = await this.deps.exec("android", ["-V"], { timeoutMs: this.timeouts.sdk });
    if (result.notFound) return { installed: false, version: null, path: null };
    return {
      installed: true,
      version: parseAndroidCliVersion(`${result.stdout}\n${result.stderr}`),
      path: result.path,
    };
  }

  private async probeSdkManager(): Promise<AndroidSdkManagerProbe> {
    const result = await this.deps.exec("sdkmanager", ["--version"], {
      timeoutMs: this.timeouts.sdk,
    });
    if (result.notFound) return { installed: false, version: null };
    return { installed: true, version: result.stdout.trim().split(/\r?\n/)[0] || null };
  }

  /** AVD names, read only when an SDK manager exists (otherwise avdmanager cannot work). */
  private async probeAvdManager(
    sdkTools: boolean,
  ): Promise<{ installed: boolean; avds: string[] }> {
    if (!sdkTools) return { installed: false, avds: [] };
    const result = await this.deps.exec("avdmanager", ["list", "avd"], {
      timeoutMs: this.timeouts.sdk,
    });
    if (result.notFound) return { installed: false, avds: [] };
    const avds = [...result.stdout.matchAll(/^\s*Name:\s*(.+)$/gm)].map((m) => (m[1] ?? "").trim());
    return { installed: true, avds };
  }

  private resolveSdkRoot(dir: string): { root: string | null; source: AndroidSdkSource } {
    if (this.env.ANDROID_HOME) return { root: this.env.ANDROID_HOME, source: "ANDROID_HOME" };
    if (this.env.ANDROID_SDK_ROOT) {
      return { root: this.env.ANDROID_SDK_ROOT, source: "ANDROID_SDK_ROOT" };
    }
    const local = readText(join(dir, "local.properties"));
    const match = local ? /^\s*sdk\.dir\s*=\s*(.+)$/m.exec(local) : null;
    if (match?.[1]) {
      const root = match[1].trim().replace(/\\(.)/g, "$1");
      return { root, source: "local.properties" };
    }
    return { root: null, source: "none" };
  }

  private probeSdk(root: string | null, source: AndroidSdkSource): AndroidSdkProbe {
    if (!root) {
      return {
        root: null,
        source,
        platforms: [],
        buildTools: [],
        platformTools: false,
        cmdlineTools: false,
        emulator: false,
      };
    }
    const adb = join("platform-tools", this.isWindows ? "adb.exe" : "adb");
    return {
      root,
      source,
      platforms: listDirs(join(root, "platforms")),
      buildTools: listDirs(join(root, "build-tools")),
      platformTools: isFile(join(root, adb)),
      cmdlineTools: isDir(join(root, "cmdline-tools")),
      emulator: isFile(join(root, "emulator", this.isWindows ? "emulator.exe" : "emulator")),
    };
  }

  private async probeAdb(sdk: AndroidSdkProbe): Promise<AndroidAdbProbe> {
    let command = "adb";
    let version = await this.deps.exec(command, ["version"], { timeoutMs: this.timeouts.adb });
    if (version.notFound && sdk.root && sdk.platformTools) {
      command = join(sdk.root, "platform-tools", this.isWindows ? "adb.exe" : "adb");
      version = await this.deps.exec(command, ["version"], { timeoutMs: this.timeouts.adb });
    }
    if (version.notFound) {
      return { installed: false, version: null, devices: [], responsive: true };
    }
    const devices = await this.deps.exec(command, ["devices"], {
      timeoutMs: this.timeouts.adbDevices,
    });
    const responsive = !devices.timedOut;
    return {
      installed: true,
      version: parseAdbVersion(`${version.stdout}\n${version.stderr}`),
      devices: responsive ? parseAdbDevices(devices.stdout) : [],
      responsive,
    };
  }

  private async probeEmulator(sdk: AndroidSdkProbe): Promise<AndroidEmulatorProbe> {
    let command = "emulator";
    let check = await this.deps.exec(command, ["-accel-check"], {
      timeoutMs: this.timeouts.emulator,
    });
    if (check.notFound && sdk.root && sdk.emulator) {
      command = join(sdk.root, "emulator", this.isWindows ? "emulator.exe" : "emulator");
      check = await this.deps.exec(command, ["-accel-check"], {
        timeoutMs: this.timeouts.emulator,
      });
    }
    if (check.notFound) {
      return { installed: false, accel: "unknown", usable: false, detail: null };
    }
    const parsed = parseEmulatorAccel(`${check.stdout}\n${check.stderr}`);
    return {
      installed: true,
      accel: parsed.accel,
      usable: parsed.usable,
      detail: parsed.detail,
    };
  }

  /** The Apache-2.0 analysis tools, presence only: never downloaded, never bundled. */
  private async probeSecurity(): Promise<AndroidSecurityProbe> {
    const [jadx, apktool, androguard] = await Promise.all([
      this.toolVersion("jadx", ["--version"]),
      this.toolVersion("apktool", ["--version"]),
      this.toolVersion("androguard", ["--version"]),
    ]);
    return { jadx, apktool, androguard };
  }

  /** A tool's first output line, or null when it is not installed or printed nothing. */
  private async toolVersion(command: string, args: string[]): Promise<string | null> {
    const result = await this.deps.exec(command, args, { timeoutMs: this.timeouts.sdk });
    if (result.notFound) return null;
    return (
      `${result.stdout}\n${result.stderr}`
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) ?? null
    );
  }

  /** Commands the project can run through the check rails, host-correct wrapper first. */
  private suggestedChecks(input: {
    androidBuild: AndroidToolchainReport["androidBuild"];
    gradle: AndroidGradleProbe;
    adb: AndroidAdbProbe;
    dir: string;
  }): string[] {
    const checks: string[] = [];
    const wrapper = androidGradleCommand(this.platform);
    const module = isDir(join(input.dir, "app")) ? ":app" : "";
    if (input.androidBuild !== "unavailable") {
      for (const task of ["assembleDebug", "lintDebug", "testDebugUnitTest"]) {
        checks.push(`${wrapper} ${module}:${task}`.replace(/\s+:/, " :"));
      }
      const agpMajor = Number(input.gradle.agpVersion?.split(".")[0] ?? 0);
      const agpMinor = Number(input.gradle.agpVersion?.split(".")[1] ?? 0);
      if (agpMajor > 9 || (agpMajor === 9 && agpMinor >= 3)) {
        checks.push(`${wrapper} ${module}:analyzeReleaseR8Config`.replace(/\s+:/, " :"));
      }
    }
    if (input.adb.installed) {
      checks.push("adb devices", "adb logcat -d -t 500");
    }
    return checks;
  }
}
