import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProcessSupervisor } from "../src/process/supervisor";
import { CheckRunner } from "../src/workspace/checks";
import {
  declaredJava,
  gradleWrapperCommand,
  isGradleWrapperCommand,
  planGradleCheck,
} from "../src/workspace/gradle";

let dir = "";

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** A project folder with the given files (parent folders created). */
function fixture(files: Record<string, string>): string {
  dir = mkdtempSync(join(tmpdir(), "codeden-gradle-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

describe("Gradle wrapper resolution", () => {
  it("resolves the wrapper for the platform and keeps the arguments", () => {
    expect(gradleWrapperCommand("./gradlew build", "win32")).toBe(".\\gradlew.bat build");
    expect(gradleWrapperCommand("./gradlew build", "linux")).toBe("./gradlew build");
    expect(gradleWrapperCommand("gradlew test --tests 'A b'", "linux")).toBe(
      "./gradlew test --tests 'A b'",
    );
    expect(gradleWrapperCommand("./gradlew.bat clean", "win32")).toBe(".\\gradlew.bat clean");
    expect(gradleWrapperCommand("gradle build", "linux")).toBe("gradle build");
    expect(gradleWrapperCommand("echo ./gradlew", "linux")).toBe("echo ./gradlew");
  });

  it("recognises only wrapper invocations", () => {
    expect(isGradleWrapperCommand("./gradlew build")).toBe(true);
    expect(isGradleWrapperCommand("gradlew test")).toBe(true);
    expect(isGradleWrapperCommand("./gradlew.bat run")).toBe(true);
    expect(isGradleWrapperCommand("gradle build")).toBe(false);
    expect(isGradleWrapperCommand("pnpm gradlew")).toBe(false);
  });

  it("reads the declared Java from the project's Gradle files", () => {
    fixture({
      "build.gradle.kts": "java { toolchain.languageVersion.set(JavaLanguageVersion.of(25)) }",
    });
    expect(declaredJava(dir)).toBe(25);
    expect(declaredJava(join(dir, "nope"))).toBeNull();
  });
});

describe("Gradle check planning", () => {
  it("blocks a build whose declared Java is newer than the JDK", async () => {
    fixture({
      gradlew: "",
      "build.gradle.kts": "java { toolchain.languageVersion.set(JavaLanguageVersion.of(25)) }",
    });
    const plan = await planGradleCheck("./gradlew build", {
      cwd: dir,
      platform: "linux",
      javaMajor: () => 21,
    });
    expect(plan?.command).toBe("./gradlew build");
    expect(plan?.expectedJava).toBe(25);
    expect(plan?.javaMajor).toBe(21);
    expect(plan?.blocked).toContain("java 21 is older than the Java 25");
  });

  it("lets a matching JDK through", async () => {
    fixture({ gradlew: "" });
    const plan = await planGradleCheck("./gradlew test", {
      cwd: dir,
      platform: "linux",
      javaMajor: () => 25,
    });
    expect(plan).toMatchObject({ expectedJava: null, javaMajor: 25, blocked: null });
  });

  it("blocks a missing wrapper and a missing JDK with named reasons", async () => {
    fixture({});
    const noWrapper = await planGradleCheck("./gradlew build", {
      cwd: dir,
      platform: "linux",
      javaMajor: () => 25,
    });
    expect(noWrapper?.blocked).toContain("no gradlew");
    fixture({ gradlew: "" });
    const noJava = await planGradleCheck("./gradlew build", {
      cwd: dir,
      platform: "linux",
      javaMajor: () => null,
    });
    expect(noJava?.blocked).toContain("no java");
  });

  it("leaves a non-wrapper command alone", async () => {
    expect(await planGradleCheck("pnpm test", { cwd: ".", javaMajor: () => 25 })).toBeNull();
  });
});

describe("CheckRunner Gradle gate", () => {
  const cmd = (command: string, cwd: string) =>
    ({ name: "check.run", sessionId: "s1", cwd, command, timeoutMs: 1_000 }) as never;

  it("returns the JDK reason without spawning when the JDK is too old", async () => {
    const cwd = fixture({
      gradlew: "",
      "gradlew.bat": "",
      "build.gradle": "java { sourceCompatibility = JavaVersion.VERSION_25 }",
    });
    const runShell = vi.fn();
    const checks = new CheckRunner({ runShell } as unknown as ProcessSupervisor, {}, () => 21);
    const result = await checks.run(cmd("./gradlew build", cwd));
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("java 21");
    expect(result.output).toContain("Java 25");
    expect(runShell).not.toHaveBeenCalled();
  });

  it("runs the resolved wrapper when the JDK matches", async () => {
    const cwd = fixture({ gradlew: "", "gradlew.bat": "" });
    const runShell = vi.fn(async () => ({ exitCode: 0, timedOut: false }));
    const checks = new CheckRunner({ runShell } as unknown as ProcessSupervisor, {}, () => 25);
    const result = await checks.run(cmd("./gradlew build", cwd));
    expect(result.exitCode).toBe(0);
    expect(runShell).toHaveBeenCalledWith(
      process.platform === "win32" ? ".\\gradlew.bat build" : "./gradlew build",
      expect.objectContaining({ cwd, timeoutMs: 1_000 }),
    );
  });
});
