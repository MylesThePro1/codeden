import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Exec, ExecResult } from "../src/services/exec";
import {
  knownPluginNames,
  type MinecraftProjectRef,
  MinecraftToolchain,
} from "../src/services/toolchains/minecraft";

const FIXTURES = join(import.meta.dirname, "fixtures", "minecraft-toolchain");

const JAVA_25 =
  'openjdk version "25.0.3" 2026-04-21 LTS\r\nOpenJDK Runtime Environment Temurin-25.0.3+9 (build 25.0.3+9-LTS)\r\nOpenJDK 64-Bit Server VM Temurin-25.0.3+9 (build 25.0.3+9-LTS, mixed mode, sharing)';
const JAVA_21 =
  'openjdk version "21.0.2" 2024-01-16 LTS\nOpenJDK Runtime Environment (build 21.0.2+13)\nOpenJDK 64-Bit Server VM (build 21.0.2+13, mixed mode)';

/** Fake CLIs: a map from "command args" to a result (commands match by file name). */
function fakeExec(table: Record<string, Partial<ExecResult>>, calls: string[] = []): Exec {
  return async (command, args) => {
    const key = [basename(command), ...args].join(" ");
    calls.push(key);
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

function project(folder: string): MinecraftProjectRef {
  return { id: "p1", name: folder, path: join(FIXTURES, folder) };
}

function tool(table: Record<string, Partial<ExecResult>>, calls: string[] = []) {
  return new MinecraftToolchain({ exec: fakeExec(table, calls), now: () => 1_000 });
}

const DOCKER = { "docker --version": { stdout: "Docker version 27.0.0, build x" } };

describe("Minecraft toolchain detection", () => {
  it("reads a full plugin + server tree as gradle-jdk25", async () => {
    const report = await tool({ "java -version": { stderr: JAVA_25 }, ...DOCKER }).detect(
      project("full-plugin"),
    );
    expect(report.minecraftBuild).toBe("gradle-jdk25");
    expect(report.expectedJava).toBe(25);
    expect(report.java).toMatchObject({ major: 25, version: "25.0.3" });
    expect(report.gradle).toEqual({
      wrapper: true,
      files: ["gradlew", "gradlew.bat", "gradle/wrapper/gradle-wrapper.properties"],
      version: "9.5.1",
    });
    expect(report.pluginYml).toEqual({
      path: "src/main/resources/plugin.yml",
      apiVersion: "26.3",
    });
    expect(report.serverDir?.markers).toEqual(
      expect.arrayContaining(["server.properties", "purpur.yml", "config/paper-global.yml"]),
    );
    expect(report.serverDir?.plugins).toEqual([
      "LuckPerms",
      "ViaVersion",
      "WorldEdit",
      "PayNow",
      "PayNow GUI",
    ]);
    expect(report.docker).toEqual({ installed: true, version: "Docker version 27.0.0, build x" });
    expect(report.reasons).toEqual([]);
    expect(report.cached).toBe(false);
    expect(report.checkedAt).toBe(1_000);
  });

  it("names every gap for a Java 21 project without a wrapper or server dir", async () => {
    const report = await tool({ "java -version": { stderr: JAVA_21 } }).detect(
      project("old-jdk-plugin"),
    );
    expect(report.minecraftBuild).toBe("gradle-other-jdk");
    expect(report.expectedJava).toBe(21);
    expect(report.pluginYml).toEqual({ path: "src/main/resources/plugin.yml", apiVersion: null });
    expect(report.reasons.map((r) => r.code)).toEqual([
      "gradle-wrapper-missing",
      "server-dir-missing",
      "docker-not-found",
      "jdk-older-than-expected",
    ]);
    expect(report.reasons.at(-1)?.detail).toContain("Java 25");
  });

  it("is unavailable without java, and says why", async () => {
    const report = await tool({}).detect(project("full-plugin"));
    expect(report.minecraftBuild).toBe("unavailable");
    expect(report.java).toBeNull();
    expect(report.reasons.map((r) => r.code)).toContain("jdk-not-found");
  });

  it("reports a missing project folder without throwing", async () => {
    const report = await tool({ "java -version": { stderr: JAVA_25 } }).detect(
      project("does-not-exist"),
    );
    expect(report.minecraftBuild).toBe("unavailable");
    expect(report.reasons.map((r) => r.code)).toContain("project-dir-missing");
    expect(report.pluginYml).toBeNull();
    expect(report.serverDir).toBeNull();
  });

  it("finds a server-only folder with known plugin jars", async () => {
    const report = await tool({ ...DOCKER }).detect(project("server-only"));
    expect(report.serverDir).toEqual({
      markers: ["purpur.yml"],
      plugins: ["Geyser", "Floodgate"],
    });
    expect(report.minecraftBuild).toBe("unavailable");
  });

  it("labels PayNow's store components from their jar names", () => {
    expect(
      knownPluginNames([
        "LuckPerms-Bukkit-5.5.jar",
        "PayNow-2.0.0.jar",
        "PayNowGUI-1.0.0.jar",
        "PayNow-Velocity-2.0.0.jar",
      ]),
    ).toEqual(["LuckPerms", "PayNow", "PayNow GUI", "PayNow (Velocity)"]);
    expect(knownPluginNames(["not-a-plugin.txt"])).toEqual([]);
  });

  it("caches per project folder until a refresh is asked for", async () => {
    const calls: string[] = [];
    const detection = tool({ "java -version": { stderr: JAVA_25 }, ...DOCKER }, calls);
    const first = await detection.detect(project("full-plugin"));
    const second = await detection.detect(project("full-plugin"));
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(calls.filter((c) => c === "java -version")).toHaveLength(1);
    const refreshed = await detection.detect(project("full-plugin"), { refresh: true });
    expect(refreshed.cached).toBe(false);
    expect(calls.filter((c) => c === "java -version")).toHaveLength(2);
  });
});
