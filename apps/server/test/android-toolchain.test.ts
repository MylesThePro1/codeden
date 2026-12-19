import { chmodSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import {
  AndroidToolchainReport,
  expectedEmulatorAccel,
  parseAdbDevices,
  parseAdbVersion,
  parseAndroidCliVersion,
  parseEmulatorAccel,
} from "@codeden/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Exec, ExecResult } from "../src/services/exec";
import { runTool } from "../src/services/exec";
import {
  ANDROID_PROBE_TIMEOUTS,
  type AndroidProjectRef,
  AndroidToolchain,
} from "../src/services/toolchains/android";
import { gradleBlockNames, gradleModules } from "../src/services/toolchains/android-project";

const FIXTURES = join(import.meta.dirname, "fixtures", "android-toolchain");
const SDK = join(FIXTURES, "sdk");
const BIN = join(FIXTURES, "bin");
const BIN_SLOW = join(FIXTURES, "bin-slow");

const JAVA_17 =
  'openjdk version "17.0.11" 2024-04-16\nOpenJDK Runtime Environment Temurin-17.0.11+9 (build 17.0.11+9)\nOpenJDK 64-Bit Server VM Temurin-17.0.11+9 (build 17.0.11+9, mixed mode)';
const JAVA_25 =
  'openjdk version "25.0.3" 2026-04-21 LTS\nOpenJDK 64-Bit Server VM Temurin-25.0.3+9 (build 25.0.3+9-LTS, mixed mode)';
const JAVA_11 = 'openjdk version "11.0.22" 2024-01-16\nOpenJDK 64-Bit Server VM (build 11.0.22+7)';

const ACCEL_OUTPUT =
  process.platform === "win32"
    ? "accel:\n0\nWHPX(10.0.22631) is installed and usable.\naccel"
    : process.platform === "darwin"
      ? "accel:\n0\nHypervisor.Framework OS X Version 13.2\naccel"
      : "accel:\n0\nKVM (version 12) is installed and usable.\naccel";

/** A recorded probe: what ran and with which timeout. */
interface Call {
  key: string;
  timeoutMs: number | undefined;
}

/** Fake CLIs: a map from "command args" to a result (commands match by file name). */
function fakeExec(table: Record<string, Partial<ExecResult>>, calls: Call[] = []): Exec {
  return async (command, args, opts) => {
    const key = [basename(command), ...args].join(" ");
    calls.push({ key, timeoutMs: opts?.timeoutMs });
    const hit = table[key];
    if (!hit)
      return { code: null, stdout: "", stderr: "", notFound: true, timedOut: false, path: null };
    return {
      code: 0,
      stdout: "",
      stderr: "",
      notFound: false,
      timedOut: false,
      path: `/bin/${command}`,
      ...hit,
    };
  };
}

function project(folder: string): AndroidProjectRef {
  return { id: "p1", name: folder, path: join(FIXTURES, folder) };
}

const TOOLS = {
  "java -version": { stderr: JAVA_17 },
  "android -V": { stdout: "Android CLI version 1.2.3" },
  "adb version": { stdout: "Android Debug Bridge version 1.0.41" },
  "adb devices": { stdout: "List of devices attached\nemulator-5554\tdevice\n" },
  "emulator -accel-check": { stdout: ACCEL_OUTPUT },
  "jadx --version": { stdout: "1.5.1" },
  "apktool --version": { stdout: "2.12.0" },
  "androguard --version": { stdout: "4.1.3" },
};

function tool(
  table: Record<string, Partial<ExecResult>>,
  extra: { calls?: Call[]; env?: NodeJS.ProcessEnv; timeouts?: Record<string, number> } = {},
) {
  return new AndroidToolchain({
    exec: fakeExec(table, extra.calls),
    now: () => 1_000,
    env: extra.env ?? {},
    ...(extra.timeouts ? { timeouts: extra.timeouts } : {}),
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Android toolchain detection", () => {
  it("reads a full app tree as gradle-wrapper with every marker", async () => {
    const report = await tool(TOOLS, { env: { ANDROID_HOME: SDK } }).detect(project("full-app"));
    expect(report.androidBuild).toBe("gradle-wrapper");
    expect(report.java).toMatchObject({ major: 17, version: "17.0.11" });
    expect(report.androidCli).toEqual({
      installed: true,
      version: "Android CLI version 1.2.3",
      path: "/bin/android",
    });
    expect(report.sdk).toMatchObject({
      root: SDK,
      source: "ANDROID_HOME",
      platforms: ["android-36"],
      buildTools: ["36.0.0"],
      platformTools: true,
      cmdlineTools: true,
      emulator: true,
    });
    expect(report.adb).toMatchObject({
      installed: true,
      version: "1.0.41",
      devices: ["emulator-5554"],
      responsive: true,
    });
    expect(report.emulator).toMatchObject({
      installed: true,
      accel: expectedEmulatorAccel(process.platform),
      usable: true,
    });
    expect(report.gradle).toMatchObject({
      wrapper: true,
      version: "9.9.3",
      modules: ["app", "wear"],
      flavors: ["free", "pro"],
      agpVersion: "9.4.0",
      compileSdk: 36,
      targetSdk: 36,
    });
    expect(report.gradle.buildTypes).toEqual(expect.arrayContaining(["release", "staging"]));
    expect(report.project).toMatchObject({
      manifest: "app/src/main/AndroidManifest.xml",
      androidPlugin: "application",
      compose: true,
      googleServices: true,
      localesConfig: true,
      billing: true,
      widget: true,
      wear: true,
      auto: true,
      tv: true,
    });
    expect(report.signing).toEqual({
      configured: true,
      via: "env",
      keystore: "ANDROID_KEYSTORE_PATH",
      apksigner: true,
    });
    expect(report.security).toEqual({ jadx: "1.5.1", apktool: "2.12.0", androguard: "4.1.3" });
    expect(report.reasons).toEqual([]);
    expect(report.cached).toBe(false);
    expect(report.checkedAt).toBe(1_000);
    expect(() => AndroidToolchainReport.parse(report)).not.toThrow();
  });

  it("suggests the host wrapper, the app module and the R8 analyzer for AGP 9.3+", async () => {
    const report = await tool(TOOLS, { env: { ANDROID_HOME: SDK } }).detect(project("full-app"));
    const wrapper = process.platform === "win32" ? "gradlew.bat" : "./gradlew";
    expect(report.suggestedChecks).toEqual([
      `${wrapper} :app:assembleDebug`,
      `${wrapper} :app:lintDebug`,
      `${wrapper} :app:testDebugUnitTest`,
      `${wrapper} :app:analyzeReleaseR8Config`,
      "adb devices",
      "adb logcat -d -t 500",
    ]);
  });

  it("names every gap for a Gradle project without a wrapper or CLI", async () => {
    const report = await tool({ "java -version": { stderr: JAVA_17 } }).detect(
      project("no-wrapper"),
    );
    expect(report.androidBuild).toBe("gradle-wrapper");
    expect(report.gradle.wrapper).toBe(false);
    expect(report.reasons.map((r) => r.code)).toEqual([
      "android-cli-not-found",
      "sdk-root-missing",
      "adb-not-found",
      "emulator-not-found",
      "gradle-wrapper-missing",
    ]);
  });

  it("is unavailable on an old JDK, and says which one is needed", async () => {
    const report = await tool({ ...TOOLS, "java -version": { stderr: JAVA_11 } }).detect(
      project("full-app"),
    );
    expect(report.androidBuild).toBe("unavailable");
    expect(report.reasons.map((r) => r.code)).toContain("jdk-older-than-required");
    expect(report.reasons.find((r) => r.code === "jdk-older-than-required")?.detail).toContain(
      "JDK 17",
    );
  });

  it("reports a non-Android folder instead of guessing", async () => {
    const report = await tool({ "java -version": { stderr: JAVA_25 } }).detect(
      project("not-android"),
    );
    expect(report.androidBuild).toBe("unavailable");
    expect(report.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining([
        "android-project-missing",
        "android-cli-not-found",
        "gradle-wrapper-missing",
      ]),
    );
  });

  it("reports a missing project folder without throwing", async () => {
    const report = await tool({ "java -version": { stderr: JAVA_17 } }).detect(
      project("does-not-exist"),
    );
    expect(report.androidBuild).toBe("unavailable");
    expect(report.reasons.map((r) => r.code)).toContain("project-dir-missing");
    expect(report.project.manifest).toBeNull();
  });

  it("treats a stuck adb as unresponsive, with no retry loop", async () => {
    const calls: Call[] = [];
    const report = await tool(
      {
        ...TOOLS,
        "adb devices": { timedOut: true, code: null },
      },
      { calls, env: { ANDROID_HOME: SDK } },
    ).detect(project("full-app"));
    expect(report.adb).toMatchObject({ installed: true, responsive: false, devices: [] });
    expect(report.reasons.map((r) => r.code)).toContain("adb-unresponsive");
    expect(calls.filter((c) => c.key === "adb devices")).toHaveLength(1);
    expect(calls.find((c) => c.key === "adb devices")?.timeoutMs).toBe(
      ANDROID_PROBE_TIMEOUTS.adbDevices,
    );
  });

  it("passes every probe a bounded timeout", async () => {
    const calls: Call[] = [];
    await tool(TOOLS, { calls, env: { ANDROID_HOME: SDK } }).detect(project("full-app"));
    const byKey = new Map(calls.map((c) => [c.key, c.timeoutMs]));
    expect(byKey.get("java -version")).toBe(ANDROID_PROBE_TIMEOUTS.java);
    expect(byKey.get("android -V")).toBe(ANDROID_PROBE_TIMEOUTS.sdk);
    expect(byKey.get("adb version")).toBe(ANDROID_PROBE_TIMEOUTS.adb);
    expect(byKey.get("emulator -accel-check")).toBe(ANDROID_PROBE_TIMEOUTS.emulator);
    expect(calls.every((c) => typeof c.timeoutMs === "number")).toBe(true);
  });

  it("caches per project folder until a refresh is asked for", async () => {
    const calls: Call[] = [];
    const detection = tool(TOOLS, { calls, env: { ANDROID_HOME: SDK } });
    const first = await detection.detect(project("full-app"));
    const second = await detection.detect(project("full-app"));
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(calls.filter((c) => c.key === "java -version")).toHaveLength(1);
    const refreshed = await detection.detect(project("full-app"), { refresh: true });
    expect(refreshed.cached).toBe(false);
    expect(calls.filter((c) => c.key === "java -version")).toHaveLength(2);
  });

  it("resolves real fixture executables through PATH", async () => {
    const report = await toolWithRealPath(BIN).detect(project("full-app"));
    expect(report.java).toMatchObject({ major: 17, version: "17.0.11" });
    expect(report.androidCli.installed).toBe(true);
    expect(report.adb).toMatchObject({ installed: true, devices: ["emulator-5554"] });
  });

  it("cuts a hanging executable off at the probe timeout", async () => {
    const started = Date.now();
    const report = await toolWithRealPath(BIN_SLOW, { java: 300 }).detect(project("full-app"));
    expect(report.reasons.map((r) => r.code)).toContain("jdk-unresponsive");
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

/** Detection over the real `runTool`, with a fixture bin folder first on PATH. */
function toolWithRealPath(bin: string, timeouts: Record<string, number> = {}) {
  if (process.platform !== "win32") {
    for (const name of ["java", "android", "adb"]) {
      try {
        chmodSync(join(bin, name), 0o755);
      } catch {
        // fixture not present for this host
      }
    }
  }
  const env = {
    PATH: [bin, process.env.PATH ?? ""].join(delimiter),
    PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
  };
  const exec: Exec = (command, args, opts) => runTool(command, args, { ...opts, env });
  return new AndroidToolchain({
    exec,
    env,
    platform: process.platform,
    timeouts: timeouts as never,
  });
}

describe("Android toolchain parsers", () => {
  it("reads adb devices, keeping only usable devices", () => {
    expect(
      parseAdbDevices(
        "List of devices attached\nemulator-5554\tdevice\nR58M123\toffline\nabc\tunauthorized\n",
      ),
    ).toEqual(["emulator-5554"]);
    expect(parseAdbDevices("List of devices attached\n\n")).toEqual([]);
  });

  it("reads versions from the CLIs", () => {
    expect(parseAdbVersion("Android Debug Bridge version 1.0.41\nVersion 34.0.1-...")).toBe(
      "1.0.41",
    );
    expect(parseAndroidCliVersion("Android CLI version 1.2.3\n")).toBe("Android CLI version 1.2.3");
    expect(parseAndroidCliVersion("")).toBeNull();
  });

  it("reads emulator acceleration per host", () => {
    expect(
      parseEmulatorAccel("accel:\n0\nWHPX(10.0.22631) is installed and usable."),
    ).toMatchObject({ accel: "whpx", usable: true });
    expect(
      parseEmulatorAccel("accel:\n0\nKVM (version 12) is installed and usable."),
    ).toMatchObject({ accel: "kvm", usable: true });
    expect(parseEmulatorAccel("accel:\n0\nHypervisor.Framework OS X Version 13.2")).toMatchObject({
      accel: "hypervisor.framework",
      usable: true,
    });
    expect(parseEmulatorAccel("accel:\n1\nKVM is not installed")).toMatchObject({
      accel: "kvm",
      usable: false,
    });
  });

  it("reads Gradle blocks and included modules", () => {
    const text = [
      "android {",
      '  flavorDimensions += "tier"',
      "  productFlavors {",
      '    create("free") { dimension = "tier" }',
      '    create("pro") { }',
      "  }",
      "  buildTypes {",
      "    release { }",
      '    create("staging") { }',
      "  }",
      "}",
    ].join("\n");
    expect(gradleBlockNames(text, "productFlavors")).toEqual(["free", "pro"]);
    expect(gradleBlockNames(text, "buildTypes")).toEqual(["release", "staging"]);
    expect(gradleBlockNames(text, "missingBlock")).toEqual([]);
    expect(gradleModules('include(":app")\ninclude(":wear", ":core")')).toEqual([
      "app",
      "wear",
      "core",
    ]);
    expect(gradleModules(null)).toEqual([]);
  });
});
