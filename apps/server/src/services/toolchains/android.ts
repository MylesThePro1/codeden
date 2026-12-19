import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ANDROID_MIN_JDK,
  type AndroidAdbProbe,
  type AndroidCliProbe,
  type AndroidEmulatorProbe,
  type AndroidGradleProbe,
  type AndroidJavaProbe,
  type AndroidProjectProbe,
  type AndroidSdkManagerProbe,
  type AndroidSdkProbe,
  type AndroidSdkSource,
  type AndroidSecurityProbe,
  type AndroidSigningProbe,
  type AndroidToolchainReason,
  type AndroidToolchainReport,
  androidGradleCommand,
  expectedEmulatorAccel,
  parseAdbDevices,
  parseAdbVersion,
  parseAndroidCliVersion,
  parseAndroidJavaVersion,
  parseEmulatorAccel,
  parseGradleDistribution,
} from "@codeden/contracts";
import type { Exec } from "../exec";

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

const GRADLE_FILES = [
  "gradlew",
  "gradlew.bat",
  "gradle/wrapper/gradle-wrapper.properties",
  "settings.gradle",
  "settings.gradle.kts",
  "build.gradle",
  "build.gradle.kts",
  "gradle/libs.versions.toml",
];

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function isDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** The body of a `name { ... }` block, by brace depth (best effort, guidance only). */
function gradleBlockBody(text: string, block: string): string | null {
  const start = new RegExp(`\\b${block}\\s*\\{`).exec(text);
  if (!start) return null;
  const bodyStart = start.index + start[0].length;
  let depth = 1;
  for (let i = bodyStart; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") depth -= 1;
    if (depth === 0) return text.slice(bodyStart, i);
  }
  return text.slice(bodyStart);
}

/** `name` blocks in a Gradle file's body, best effort (guidance only, never a build input). */
export function gradleBlockNames(text: string, block: string): string[] {
  const body = gradleBlockBody(text, block);
  if (body === null) return [];
  const names = [
    ...body.matchAll(
      /(?:create|register|getByName|maybeCreate)\(\s*["']([\w-]+)["']|^\s*["']?([\w-]+)["']?\s*\{/gm,
    ),
  ]
    .map((m) => m[1] ?? m[2])
    .filter((n): n is string => Boolean(n));
  return [...new Set(names)];
}

/** The first number set for `key` (`compileSdk = 36`), or null. */
function gradleNumber(text: string, key: string): number | null {
  const m = new RegExp(`\\b${key}(?:Version)?\\s*=?\\s*(\\d+)`).exec(text);
  return m?.[1] ? Number(m[1]) : null;
}

/** The AGP version a build declares, from build files or the version catalog. */
function agpVersion(texts: string[]): string | null {
  for (const text of texts) {
    const direct =
      /com\.android\.(?:application|library|tools\.build)[\w.-]*["']?\s*(?:version\s*)?["']([\d.]+)/.exec(
        text,
      );
    if (direct?.[1]) return direct[1];
    const catalog = /\bagp\s*=\s*["']([\d.]+)["']/.exec(text);
    if (catalog?.[1]) return catalog[1];
  }
  return null;
}

/** Module folders a settings file includes (`include(":app", ":wear")`), bounded. */
export function gradleModules(settings: string | null, max = 12): string[] {
  if (!settings) return [];
  const names: string[] = [];
  for (const line of settings.split(/\r?\n/)) {
    if (!/^\s*include\b/.test(line)) continue;
    for (const quoted of line.matchAll(/["']([^"']+)["']/g)) {
      const name = (quoted[1] ?? "").replace(/^:/, "").replace(/:/g, "/");
      if (name) names.push(name);
    }
  }
  return [...new Set(names)].slice(0, max);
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

    const gradle = dirExists ? this.probeGradle(dir) : this.emptyGradle();
    const androidProject = dirExists ? this.probeProject(dir, gradle) : this.emptyProject();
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
      signing: dirExists ? this.probeSigning(dir, gradle, sdk) : this.emptySigning(),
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

  private probeGradle(dir: string): AndroidGradleProbe {
    const files = GRADLE_FILES.filter((file) => isFile(join(dir, file)));
    const settingsFile = files.find((f) => f.startsWith("settings.gradle"));
    const settings = settingsFile ? readText(join(dir, settingsFile)) : null;
    const modules = gradleModules(settings);
    const moduleFiles = modules.flatMap((module) =>
      ["build.gradle.kts", "build.gradle"].map((f) => `${module}/${f}`),
    );
    const allFiles = [
      ...GRADLE_FILES.filter(
        (f) => f.endsWith(".gradle") || f.endsWith(".kts") || f.endsWith(".toml"),
      ),
      ...moduleFiles,
    ];
    const texts = allFiles
      .map((f) => readText(join(dir, f)))
      .filter((t): t is string => t !== null);
    const wrapperProperties = files.includes("gradle/wrapper/gradle-wrapper.properties")
      ? readText(join(dir, "gradle/wrapper/gradle-wrapper.properties"))
      : null;
    const joined = texts.join("\n");
    return {
      wrapper: files.some((file) => file.startsWith("gradlew")),
      files: [...files, ...moduleFiles.filter((f) => isFile(join(dir, f)))],
      modules,
      version: wrapperProperties ? parseGradleDistribution(wrapperProperties) : null,
      flavors: gradleBlockNames(joined, "productFlavors"),
      buildTypes: gradleBlockNames(joined, "buildTypes"),
      agpVersion: agpVersion(texts),
      compileSdk: gradleNumber(joined, "compileSdk"),
      targetSdk: gradleNumber(joined, "targetSdk"),
    };
  }

  private emptyGradle(): AndroidGradleProbe {
    return {
      wrapper: false,
      files: [],
      modules: [],
      version: null,
      flavors: [],
      buildTypes: [],
      agpVersion: null,
      compileSdk: null,
      targetSdk: null,
    };
  }

  private probeProject(dir: string, gradle: AndroidGradleProbe): AndroidProjectProbe {
    const roots = [".", ...gradle.modules];
    const manifests = roots
      .map((root) => `${root === "." ? "" : `${root}/`}src/main/AndroidManifest.xml`)
      .filter((path) => isFile(join(dir, path)));
    const manifest = manifests[0] ?? null;
    const texts = gradle.files
      .filter((f) => f.endsWith(".gradle") || f.endsWith(".kts") || f.endsWith(".toml"))
      .map((f) => readText(join(dir, f)))
      .filter((t): t is string => t !== null);
    const joined = texts.join("\n");
    const manifestText = manifest ? (readText(join(dir, manifest)) ?? "") : "";
    return {
      manifest,
      androidPlugin: joined.includes("com.android.application")
        ? "application"
        : joined.includes("com.android.library")
          ? "library"
          : "none",
      compose: /androidx\.compose|org\.jetbrains\.compose|plugin\.compose/.test(joined),
      googleServices: roots.some((root) => isFile(join(dir, root, "google-services.json"))),
      localesConfig: roots.some((root) =>
        isFile(join(dir, root, "src", "main", "res", "xml", "locales_config.xml")),
      ),
      billing: /com\.android\.billingclient|billing-ktx/.test(joined),
      widget: /android\.appwidget|APPWIDGET_UPDATE/.test(manifestText),
      wear: gradle.modules.some((m) => /wear/i.test(m)) || /androidx\.wear|wearApp/.test(joined),
      auto: /androidx\.car\.app/.test(joined),
      tv: /LEANBACK_LAUNCHER/.test(manifestText),
    };
  }

  private emptyProject(): AndroidProjectProbe {
    return {
      manifest: null,
      androidPlugin: "none",
      compose: false,
      googleServices: false,
      localesConfig: false,
      billing: false,
      widget: false,
      wear: false,
      auto: false,
      tv: false,
    };
  }

  /**
   * The signing reference only: an env var / Gradle property name or a literal keystore path
   * declared in the build files. Never a password, never the keystore's contents.
   */
  private probeSigning(
    dir: string,
    gradle: AndroidGradleProbe,
    sdk: AndroidSdkProbe,
  ): AndroidSigningProbe {
    const files = gradle.files.filter(
      (f) => f.endsWith(".gradle") || f.endsWith(".kts") || f.endsWith(".toml"),
    );
    const text = files
      .map((f) => readText(join(dir, f)))
      .filter((t): t is string => t !== null)
      .join("\n");
    const envRef =
      /System\.getenv\(\s*["']([\w.]+)["']\s*\)/.exec(text)?.[1] ??
      /findProperty\(\s*["']([\w.]+)["']\s*\)/.exec(text)?.[1] ??
      /providers\.environmentVariable\(\s*["']([\w.]+)["']\s*\)/.exec(text)?.[1];
    const storeFile =
      /storeFile\s*=?\s*(?:file\()?\s*["']([^"']+)["']/.exec(text)?.[1] ??
      /storeFile\s*=?\s*new File\(\s*["']([^"']+)["']/.exec(text)?.[1];
    const via = envRef ? "env" : storeFile ? "gradle" : "none";
    const apksigner = sdk.root
      ? sdk.buildTools.some((v) =>
          isFile(
            join(
              sdk.root as string,
              "build-tools",
              v,
              this.isWindows ? "apksigner.bat" : "apksigner",
            ),
          ),
        )
      : false;
    return {
      configured: via !== "none",
      via,
      keystore: envRef ?? storeFile ?? null,
      apksigner,
    };
  }

  private emptySigning(): AndroidSigningProbe {
    return { configured: false, via: "none", keystore: null, apksigner: false };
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
