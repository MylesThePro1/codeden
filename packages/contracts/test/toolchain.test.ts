import { describe, expect, it } from "vitest";
import {
  MinecraftToolchainReport,
  MinecraftToolchainResponse,
  parseExpectedJava,
  parseGradleDistribution,
  parseJavaVersion,
  parsePluginApiVersion,
} from "../src";

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

describe("Minecraft toolchain contracts", () => {
  it("parses java -version output across JDK lines", () => {
    expect(
      parseJavaVersion(
        'openjdk version "25.0.3" 2026-04-21 LTS\nOpenJDK 64-Bit Server VM (build 25.0.3+9)',
      ),
    ).toEqual({
      major: 25,
      version: "25.0.3",
      vendor: "OpenJDK 64-Bit Server VM (build 25.0.3+9)",
    });
    expect(parseJavaVersion('java version "1.8.0_402"')?.major).toBe(8);
    expect(parseJavaVersion('openjdk version "21.0.2" 2024-01-16')?.major).toBe(21);
    expect(parseJavaVersion("no version here")).toBeNull();
  });

  it("reads the Java major a build declares", () => {
    expect(
      parseExpectedJava(["java { toolchain.languageVersion.set(JavaLanguageVersion.of(25)) }"]),
    ).toBe(25);
    expect(parseExpectedJava(["java { sourceCompatibility = JavaVersion.VERSION_21 }"])).toBe(21);
    expect(parseExpectedJava(["java { targetCompatibility = '17' }"])).toBe(17);
    expect(parseExpectedJava(["kotlin { jvmToolchain(21) }"])).toBe(21);
    expect(parseExpectedJava(["plugins { java }"])).toBeNull();
    expect(parseExpectedJava([])).toBeNull();
  });

  it("reads api-version and the wrapper distribution", () => {
    expect(parsePluginApiVersion("name: X\napi-version: '26.3'\n")).toBe("26.3");
    expect(parsePluginApiVersion('api-version: "1.21"\n')).toBe("1.21");
    expect(parsePluginApiVersion("name: Legacy\n")).toBeNull();
    expect(
      parseGradleDistribution(
        "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.5.1-bin.zip",
      ),
    ).toBe("9.5.1");
    expect(parseGradleDistribution("distributionUrl=nope")).toBeNull();
  });

  it("round-trips a report and its response", () => {
    const report = {
      projectId: "p1",
      projectName: "Imperium",
      dir: "/work/imperium",
      minecraftBuild: "gradle-jdk25",
      reasons: [{ code: "docker-not-found", detail: "docker is not installed" }],
      java: { major: 25, version: "25.0.3", vendor: "OpenJDK 64-Bit Server VM" },
      expectedJava: 25,
      gradle: { wrapper: true, files: ["gradlew"], version: "9.5.1" },
      pluginYml: { path: "src/main/resources/plugin.yml", apiVersion: "26.3" },
      serverDir: { markers: ["server.properties"], plugins: ["LuckPerms"] },
      docker: { installed: false, version: null },
      checkedAt: 1_000,
      cached: false,
    };
    expect(roundTrip(MinecraftToolchainReport, report)).toEqual(report);
    expect(roundTrip(MinecraftToolchainResponse, { reports: [report] }).reports).toHaveLength(1);
    expect(MinecraftToolchainReport.safeParse({ ...report, minecraftBuild: "jdk25" }).success).toBe(
      false,
    );
    expect(
      MinecraftToolchainReport.safeParse({
        ...report,
        reasons: [{ code: "made-up", detail: "x" }],
      }).success,
    ).toBe(false);
  });
});
