import { describe, expect, it } from "vitest";
import {
  AndroidToolchainReport,
  AndroidToolchainResponse,
  androidGradleCommand,
  expectedEmulatorAccel,
  parseAdbDevices,
  parseEmulatorAccel,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const report = {
  projectId: "p1",
  projectName: "Imperium Android",
  dir: "/work/imperium-android",
  androidBuild: "gradle-wrapper" as const,
  reasons: [{ code: "device-none" as const, detail: "adb lists no device" }],
  java: { major: 17, version: "17.0.11", vendor: "OpenJDK 64-Bit Server VM" },
  androidCli: { installed: false, version: null, path: null },
  sdkManager: { installed: true, version: "19.0" },
  avdManager: { installed: true, avds: ["Pixel_9_API_36"] },
  sdk: {
    root: "/home/me/Android/Sdk",
    source: "ANDROID_HOME" as const,
    platforms: ["android-36"],
    buildTools: ["36.0.0"],
    platformTools: true,
    cmdlineTools: true,
    emulator: true,
  },
  adb: { installed: true, version: "1.0.41", devices: [], responsive: true },
  emulator: { installed: true, accel: "kvm" as const, usable: true, detail: "KVM usable" },
  gradle: {
    wrapper: true,
    files: ["gradlew", "gradle/wrapper/gradle-wrapper.properties"],
    modules: ["app"],
    version: "9.9.3",
    flavors: ["free"],
    buildTypes: ["release"],
    agpVersion: "9.4.0",
    compileSdk: 36,
    targetSdk: 36,
  },
  project: {
    manifest: "app/src/main/AndroidManifest.xml",
    androidPlugin: "application" as const,
    compose: true,
    googleServices: false,
    localesConfig: false,
    billing: false,
    widget: false,
    wear: false,
    auto: false,
    tv: false,
  },
  signing: { configured: false, via: "none" as const, keystore: null, apksigner: false },
  security: { jadx: null, apktool: null, androguard: null },
  suggestedChecks: ["./gradlew :app:assembleDebug"],
  checkedAt: 1_000,
  cached: false,
};

describe("Android toolchain contracts", () => {
  it("round-trips a report and its response", () => {
    expect(roundTrip(AndroidToolchainReport, report)).toEqual(report);
    expect(roundTrip(AndroidToolchainResponse, { reports: [report] }).reports).toHaveLength(1);
    expect(
      AndroidToolchainReport.safeParse({ ...report, androidBuild: "sdkmanager" }).success,
    ).toBe(false);
    expect(
      AndroidToolchainReport.safeParse({ ...report, reasons: [{ code: "made-up", detail: "x" }] })
        .success,
    ).toBe(false);
  });

  it("maps hosts to their wrapper and expected hypervisor", () => {
    expect(androidGradleCommand("win32")).toBe("gradlew.bat");
    expect(androidGradleCommand("linux")).toBe("./gradlew");
    expect(androidGradleCommand("darwin")).toBe("./gradlew");
    expect(expectedEmulatorAccel("win32")).toBe("whpx");
    expect(expectedEmulatorAccel("linux")).toBe("kvm");
    expect(expectedEmulatorAccel("darwin")).toBe("hypervisor.framework");
  });

  it("parses device lists and acceleration output", () => {
    expect(parseAdbDevices("List of devices attached\nA\tdevice\nB\toffline\n")).toEqual(["A"]);
    expect(parseEmulatorAccel("accel:\n0\nWHPX(10.0) is installed and usable.")).toMatchObject({
      accel: "whpx",
      usable: true,
    });
    expect(parseEmulatorAccel("accel:\n0\nHypervisor.Framework OS X Version 13.2")).toMatchObject({
      accel: "hypervisor.framework",
      usable: true,
    });
  });
});
