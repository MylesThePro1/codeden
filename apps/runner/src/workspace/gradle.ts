import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseExpectedJava, parseJavaVersion } from "@codeden/contracts";

/** A bounded `java -version`: a hanging JDK never stalls a check. */
const JAVA_PROBE_TIMEOUT_MS = 5_000;
/** How long a detected java major is reused before it is read again. On demand, never polled. */
const JAVA_CACHE_MS = 5 * 60_000;

/** The wrapper invocation at the start of a check command (`./gradlew`, `gradlew.bat`, ...). */
const WRAPPER = /^(?:\.\/|\.\\|)?gradlew(?:\.bat)?(?=\s|$)/i;

const BUILD_FILES = ["build.gradle.kts", "build.gradle", "gradle.properties"];

/** What a `./gradlew` check resolves to before it runs. */
export interface GradleCheckPlan {
  /** The command to run: wrapper resolved for this platform, arguments as written. */
  command: string;
  /** The wrapper file the command starts. */
  wrapper: string;
  /** The Java major the build declares, if any. */
  expectedJava: number | null;
  /** The detected java major, or null when no java was found. */
  javaMajor: number | null;
  /** Why the check must not run, or null when it may. */
  blocked: string | null;
}

/** Whether a check command starts with a Gradle wrapper invocation. */
export function isGradleWrapperCommand(command: string): boolean {
  return WRAPPER.test(command.trim());
}

/**
 * Resolve the wrapper at the start of a command for this platform: `./gradlew` runs as
 * `.\gradlew.bat` on Windows (cmd and PowerShell both accept it) and stays `./gradlew`
 * elsewhere. Arguments are kept exactly as written; only the wrapper token changes, so a
 * path with spaces in the arguments is the shell's problem, not ours.
 */
export function gradleWrapperCommand(
  command: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = command.trim();
  const match = WRAPPER.exec(trimmed);
  if (!match) return command;
  const rest = trimmed.slice(match[0].length);
  return `${platform === "win32" ? ".\\gradlew.bat" : "./gradlew"}${rest}`;
}

/** The Java major a project's Gradle files declare, read from its folder. */
export function declaredJava(cwd: string): number | null {
  const files = BUILD_FILES.map((file) => {
    try {
      return readFileSync(join(cwd, file), "utf8");
    } catch {
      return null;
    }
  }).filter((text): text is string => text !== null);
  return parseExpectedJava(files);
}

let javaCache: { at: number; major: number | null } | undefined;

/** Forget the cached java major (a JDK was installed, or for tests). */
export function resetJavaProbeCache(): void {
  javaCache = undefined;
}

/**
 * The `java` on PATH's major version, probed once and reused for {@link JAVA_CACHE_MS}.
 * Bounded by {@link JAVA_PROBE_TIMEOUT_MS}; null when java is missing or unparseable.
 */
export function probeJavaMajor(now = Date.now()): Promise<number | null> {
  if (javaCache && now - javaCache.at < JAVA_CACHE_MS) return Promise.resolve(javaCache.major);
  return new Promise((resolve) => {
    execFile(
      "java",
      ["-version"],
      { timeout: JAVA_PROBE_TIMEOUT_MS, windowsHide: true, encoding: "utf8" },
      (error, stdout, stderr) => {
        const major =
          error && !stdout && !stderr
            ? null
            : (parseJavaVersion(`${stdout}\n${stderr}`)?.major ?? null);
        javaCache = { at: now, major };
        resolve(major);
      },
    );
  });
}

export interface PlanGradleCheckOptions {
  cwd: string;
  platform?: NodeJS.Platform;
  /** Injectable for tests: the detected java major, or null. Default: a cached bounded probe. */
  javaMajor?: () => number | null | Promise<number | null>;
}

/**
 * What a check command that starts with `./gradlew` resolves to: the platform wrapper, the
 * Java major the build declares, and whether the JDK on PATH can run it. Returns null for
 * checks that are not Gradle wrapper invocations, which run untouched. Never reads a server
 * jar, downloads anything or starts a server: just files and `java -version`.
 */
export async function planGradleCheck(
  command: string,
  opts: PlanGradleCheckOptions,
): Promise<GradleCheckPlan | null> {
  if (!isGradleWrapperCommand(command)) return null;
  const platform = opts.platform ?? process.platform;
  const resolved = gradleWrapperCommand(command, platform);
  const wrapper = platform === "win32" ? "gradlew.bat" : "gradlew";
  const expectedJava = declaredJava(opts.cwd);
  const javaMajor = await (opts.javaMajor ?? probeJavaMajor)();
  const label = command.trim().split(/\s/, 1)[0] ?? "gradlew";
  let blocked: string | null = null;
  if (!existsSync(join(opts.cwd, wrapper))) {
    blocked = `[codeden] ${label} was not started: no ${wrapper} in ${opts.cwd}. Create a Gradle wrapper (gradle wrapper) or run Gradle directly.\n`;
  } else if (javaMajor === null) {
    blocked = `[codeden] ${label} was not started: no java was found on PATH. Install a Java ${expectedJava ?? 25} JDK (Paper 26.1+ needs Java 25), then run the check again.\n`;
  } else if (expectedJava !== null && javaMajor < expectedJava) {
    blocked = `[codeden] ${label} was not started: java ${javaMajor} is older than the Java ${expectedJava} this build declares. Install a Java ${expectedJava} JDK or point JAVA_HOME at one, then run the check again.\n`;
  }
  return { command: resolved, wrapper, expectedJava, javaMajor, blocked };
}
